// lib/nkn/connector.js

const { _, Events, toEnvKey, isBrowserHttps, uniq } = require('../utils')
const { stoppedError, delay } = require('./lifecycle')
const NknClient = require('./client')
const NknRuntimeState = require('./runtime-state')
const NknRetryPolicy = require('./retry-policy')
const NknConnectProfile = require('./connect-profile')
const NknNodeMemory = require('./node-memory')
const NknDiagnostics = require('./diagnostics')

class NknConnector {
  constructor(opts = {}) {
    this.opts = {
      rpcServers: [],
      numSubClients: null,
      subClientStep: 3,
      maxSubClients: 24,
      minReady: 1,
      connectTimeout: 12000,
      maxConnectRounds: 0,
      forever: true,
      retryDelay: 1000,
      retryDelayMax: 15000,
      ...opts,
    }
    this.events = opts.events || new Events(opts)
    this.identity = opts.identity || null
    this.store = opts.store || null
    this.client = opts.client || null
    this.bootstrap = []
    this.nodes = {}
    this.profile = null
    this.round = 0
    this.numSubClients = this.opts.numSubClients || null
    this.connected = false
    this.running = false
    this.stopped = false
    this.flight = null
    this.reconnectTask = null
    this.stopTask = null
    this.stopGeneration = 0
    this.clock = opts.clock || { now: () => Date.now() }
    this.policy = new NknRetryPolicy(this.opts)
    this.state = new NknRuntimeState({
      events: this.events,
      identity: this.identity && _.isFunction(this.identity.getAddr)
        ? this.identity.getAddr()
        : null,
      numSubClients: this.getDefaultNumSubClients(),
      minReady: this.policy.minReady,
    })
    this.diagnostics = opts.diagnostics ||
      new NknDiagnostics({
        events: this.events,
        logger: opts.logger,
        debug: opts.debug,
      })
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.identity) this.identity = opts.identity
    if (opts.store) this.store = opts.store
    if (opts.client) this.client = opts.client
    if (opts.numSubClients != null) this.numSubClients = opts.numSubClients
    if (opts.clock) this.clock = opts.clock
    this.policy = new NknRetryPolicy(this.opts)
    this.diagnostics = opts.diagnostics ||
      new NknDiagnostics({
        events: this.events,
        logger: this.opts.logger,
        debug: this.opts.debug,
      })
    return this
  }
  on(name, fn) {
    this.events.on(name, fn)
    return this
  }
  diagnose(name, data = {}) {
    return this.diagnostics.emit(name, data)
  }
  off(name, fn) {
    this.events.off(name, fn)
    return this
  }
  getEnvKey() {
    return toEnvKey(this.opts)
  }
  getNknStore() {
    if (!this.store || !_.isFunction(this.store.sub)) return null
    return this.store.sub('nkn')
  }
  getConnectStore() {
    const store = this.getNknStore()
    return store ? store.sub('connect') : null
  }
  getNodeStore() {
    const store = this.getConnectStore()
    return store ? store.sub('nodes') : null
  }
  getProfileStore() {
    const store = this.getConnectStore()
    return store ? store.sub('profile') : null
  }
  getDefaultNumSubClients() {
    if (this.numSubClients != null) return this.numSubClients
    if (this.profile && this.profile.numSubClients != null) return this.profile.numSubClients
    if (this.opts.numSubClients != null) return this.opts.numSubClients
    if (this.policy.initialNumSubClients) return this.policy.initialNumSubClients
    return isBrowserHttps() ? 6 : 3
  }
  getNeedReady(numSubClients = this.numSubClients) {
    return Math.max(1, this.policy.minReady || 1)
  }
  getNextNumSubClients(numSubClients = this.numSubClients) {
    return this.policy.nextNumSubClients(numSubClients || 1)
  }
  getRetryDelay(round = this.round) {
    return this.policy.connectDelay(round || 1)
  }
  getBootstrap() {
    const remembered = NknNodeMemory.merge(Object.values(this.nodes)).map(node => node.rpcAddr)
    const list = [
      this.profile && this.profile.rpcServerAddr,
      ...remembered,
      ...this.bootstrap,
      ...(this.opts.rpcServers || []),
    ].filter(Boolean)
    const bootstrap = uniq(list)
    return bootstrap.length
      ? bootstrap
      : [null]
  }
  async loadBootstrap(signal) {
    const nodeStore = this.getNodeStore()
    const profileStore = this.getProfileStore()
    const envKey = this.getEnvKey()
    const nodes = {}
    let profile = null
    if (profileStore && _.isFunction(profileStore.get)) {
      profile = NknConnectProfile.from(await profileStore.get(envKey), {
        environmentKey: envKey,
      })
    }
    if (signal && signal.aborted) throw signal.reason
    if (nodeStore && _.isFunction(nodeStore.list)) {
      const entries = await nodeStore.list({ deep: true })
      for (const entry of entries) {
        const node = NknNodeMemory.from(entry && entry.value)
        if (!node) continue
        nodes[node.rpcAddr] = node.toJSON()
      }
    }
    if (signal && signal.aborted) throw signal.reason
    this.nodes = nodes
    this.profile = profile
    this.bootstrap = Object.keys(nodes)
    if (this.profile && this.profile.numSubClients != null)
      this.numSubClients = this.profile.numSubClients
    this.state.noteProfile(this.profile ? this.profile.toJSON() : null)
    this.state.noteRememberedNodes(this.getNodes())
    return this.bootstrap
  }
  async saveConnectProfile(profile = {}, signal) {
    const profileStore = this.getProfileStore()
    const envKey = this.getEnvKey()
    const next = new NknConnectProfile({
      ...(this.profile ? this.profile.toJSON() : {}),
      ...profile,
      environmentKey: envKey,
      updatedAt: this.clock.now(),
    })
    if (profileStore && _.isFunction(profileStore.put))
      await profileStore.put(envKey, next.toJSON())
    if (signal && signal.aborted) throw signal.reason
    this.profile = next
    this.state.noteProfile(this.profile.toJSON())
    this.events.emit('profileSaved', this.profile.toJSON(), this)
    return this.profile
  }
  async rememberNode(node) {
    const memory = NknNodeMemory.from({ ...node, updatedAt: this.clock.now() })
    if (!memory) return null
    this.nodes[memory.rpcAddr] = memory.toJSON()
    if (!this.bootstrap.includes(memory.rpcAddr)) this.bootstrap.unshift(memory.rpcAddr)
    const nodeStore = this.getNodeStore()
    if (nodeStore && _.isFunction(nodeStore.put)) await nodeStore.put(memory.rpcAddr, memory.toJSON())
    this.state.noteRememberedNodes(this.getNodes())
    this.events.emit('rememberNode', memory.toJSON(), this)
    return memory.toJSON()
  }
  getNodes() {
    return NknNodeMemory.merge(Object.values(this.nodes)).map(node => node.toJSON())
  }
  isClientContract(client) {
    return !!client &&
      _.isFunction(client.init) &&
      _.isFunction(client.create) &&
      _.isFunction(client.close) &&
      _.isFunction(client.getReadyCount) &&
      client.events &&
      _.isFunction(client.events.on)
  }
  bindClient(client = this.client) {
    if (!client || !client.events || !_.isFunction(client.events.on)) return this
    // The client must own a bus distinct from the connector/app bus, otherwise
    // forwarding client events back onto this.events would feed back into the
    // client listeners and recurse. Guard against a shared bus and rebinding.
    if (client.events === this.events)
      throw new Error('NknClient must not share the connector event bus')
    if (client._connectorBound === this) return this
    client._connectorBound = this
    const active = fn => (...args) => {
      if (!this.stopped && this.client === client)
        fn(...args)
    }
    for (const [name, count] of [
      ['message', 1], ['connect', 1], ['connectFailed', 1], ['wsError', 1],
      ['diagnostic', 1], ['subConnect', 2], ['subConnectFailed', 2],
      ['subWsError', 2],
    ]) {
      client.events.on(name, active((...args) => {
        this.events.emit(name, ...args.slice(0, count), this)
      }))
    }
    client.events.on('disconnect', active(data => {
      this.handleClientDisconnect(data)
    }))
    client.events.on('node', active(node => {
      this.rememberNode(node).catch(err => this.state.noteError(err))
    }))
    return this
  }
  handleClientDisconnect(data) {
    const wasReady = this.state.value.sendable
    this.connected = false
    if (!wasReady)
      return
    this.scheduleReconnect('disconnect')
    this.state.transition('degraded', {
      connected: false,
      ready: false,
      sendable: false,
    })
    this.events.emit('disconnect', data, this)
  }
  scheduleReconnect(reason) {
    if (this.stopped || this.reconnectTask)
      return this.reconnectTask
    const task = this.reconnect(reason).catch(err => {
      if (!this.stopped) {
        this.state.noteError(err)
        this.events.emit('reconnectFailure', err, this)
      }
      return null
    }).finally(() => {
      if (this.reconnectTask === task)
        this.reconnectTask = null
    })
    this.reconnectTask = task
    return task
  }
  async closeClient(client) {
    if (!client || !_.isFunction(client.close))
      return
    try {
      await client.close()
    } catch (err) {
      this.events.emit('closeError', err, this)
    }
  }
  async createClient(rpcServerAddr, numSubClients, signal) {
    let client = this.client
    if (!this.isClientContract(client)) {
      client = new NknClient({
        ...this.opts,
        events: new Events(this.opts),
        identity: this.identity,
      })
    }
    // Never let the client adopt the connector/app bus on (re)init — keep its
    // own bus so connector forwarding stays one-way.
    if (client.events === this.events) client.events = new Events(this.opts)
    this.client = client
    try {
      await client.init({
        ...this.opts,
        events: client.events,
        identity: this.identity,
        rpcServerAddr,
        numSubClients,
      })
      // Bind before create. Native packet clients emit healthy-node,
      // diagnostic, and connect evidence during create/authentication.
      if (signal.aborted)
        throw signal.reason
      this.bindClient(client)
      await client.create(rpcServerAddr, numSubClients)
      return client
    } catch (err) {
      await this.closeClient(client)
      throw err
    }
  }
  async waitForReady(client, numSubClients, signal) {
    const need = this.getNeedReady(numSubClients)
    const timeout = this.policy.connectTimeoutMs
    const startedAt = this.clock.now()
    while (!signal.aborted) {
      const ready = client && _.isFunction(client.getReadyCount) ? client.getReadyCount() : 0
      this.state.setReady(ready, need)
      this.events.emit('readyCheck', {
        ready,
        need,
        numSubClients,
        startedAt,
      }, this)
      if (ready >= need) return true
      if (this.clock.now() - startedAt >= timeout)
        throw new Error(`NKN connect timeout after ${timeout}ms`)
      await this.sleep(25, signal)
    }
    throw signal.reason
  }
  async connectOnce(rpcServerAddr, numSubClients, signal) {
    this.state.transition('connecting', {
      currentRpc: rpcServerAddr,
      numSubClients,
      round: this.round,
      sendable: false,
    })
    let client = null
    try {
      client = await this.createClient(rpcServerAddr, numSubClients, signal)
      await this.waitForReady(client, numSubClients, signal)
      if (signal.aborted)
        throw signal.reason
      await this.saveConnectProfile({ rpcServerAddr, numSubClients }, signal)
      if (signal.aborted)
        throw signal.reason
      if (client.getReadyCount() < this.getNeedReady(numSubClients))
        throw new Error('NKN link lost before readiness committed')
      this.connected = true
      this.numSubClients = numSubClients
      this.state.transition('connected', {
        currentRpc: rpcServerAddr,
        numSubClients,
        connected: true,
        ready: true,
        sendable: true,
        round: this.round,
      })
      if (signal.aborted)
        throw signal.reason
      const status = this.state.snapshot()
      this.events.emit('connected', status, this)
      this.diagnose('connect:ready', status)
      return client
    } catch (err) {
      await this.closeClient(client)
      throw err
    }
  }
  async connect(signal) {
    if (signal.aborted)
      throw signal.reason
    this.round = 0
    this.state.transition('starting', {
      address: this.identity && _.isFunction(this.identity.getAddr) ? this.identity.getAddr() : null,
      numSubClients: this.getDefaultNumSubClients(),
      minReady: this.policy.minReady,
      stopped: false,
    })
    let numSubClients = this.getDefaultNumSubClients()
    let lastErr = null
    while (!signal.aborted) {
      const bootstrap = this.getBootstrap()
      this.state.transition('connecting', {
        round: this.round,
        numSubClients,
      })
      for (const rpcServerAddr of bootstrap) {
        try {
          const attempt = {
            rpcServerAddr,
            numSubClients,
            round: this.round,
          }
          this.events.emit(
            'connectAttempt',
            attempt,
            this,
          )
          this.diagnose('connect:attempt', attempt)
          if (signal.aborted)
            throw signal.reason
          return await this.connectOnce(rpcServerAddr, numSubClients, signal)
        } catch (err) {
          if (signal.aborted)
            throw signal.reason
          lastErr = err
          this.connected = false
          this.state.noteError(err)
          const failure = {
            rpcServerAddr,
            numSubClients,
            round: this.round,
            err,
          }
          this.events.emit(
            'connectFailure',
            failure,
            this,
          )
          this.diagnose('connect:failure', failure)
        }
      }
      if (signal.aborted)
        throw signal.reason
      this.round += 1
      const hitMaxRounds = !this.opts.forever && this.opts.maxConnectRounds && this.round >= this.opts.maxConnectRounds
      if (hitMaxRounds) {
        this.state.transition('failed', { lastError: lastErr })
        throw lastErr || new Error('Failed to connect to NKN')
      }
      numSubClients = this.getNextNumSubClients(numSubClients)
      this.state.transition('degraded', {
        round: this.round,
        numSubClients,
        lastError: lastErr,
      })
      await this.sleep(this.getRetryDelay(this.round), signal)
    }
    throw signal.reason
  }
  start() {
    // An explicit restart must not reuse an aborted create or race its close.
    if (this.stopTask || (this.stopped && this.flight)) {
      const generation = this.stopGeneration
      const previous = this.flight && this.flight.promise
      return Promise.allSettled([this.stopTask, previous]).then(() => {
        if (generation !== this.stopGeneration)
          throw stoppedError()
        return this.start()
      })
    }
    if (this.flight)
      return this.flight.promise
    if (this.state.value.sendable)
      return Promise.resolve(this.client)
    this.stopped = false
    return this.beginConnection()
  }
  stop() {
    if (this.stopTask)
      return this.stopTask
    this.stopGeneration += 1
    this.stopped = true
    this.connected = false
    const task = Promise.resolve().then(async () => {
      this.state.transition('stopping')
      await this.closeClient(this.client)
      this.state.transition('stopped')
      this.events.emit('nkn:connector:stop', this)
      return this
    }).finally(() => { this.stopTask = null })
    this.stopTask = task
    if (this.flight)
      this.flight.control.abort(stoppedError())
    return task
  }
  reconnect(reason = 'reconnect') {
    if (this.stopped)
      return Promise.reject(stoppedError())
    return this.flight ? this.flight.promise : this.beginConnection(reason)
  }
  beginConnection(reason) {
    const control = new AbortController()
    const { signal } = control
    const flight = { control }
    flight.promise = Promise.resolve().then(async () => {
      if (signal.aborted)
        throw signal.reason
      if (reason) {
        this.connected = false
        this.state.transition('reconnecting', { lastError: reason })
        this.events.emit('reconnecting', { reason }, this)
        this.diagnose('reconnect', { reason })
        await this.closeClient(this.client)
      }
      if (signal.aborted)
        throw signal.reason
      await this.loadBootstrap(signal)
      return this.connect(signal)
    }).finally(() => {
      this.flight = null
      this.running = false
    })
    this.flight = flight
    this.running = true
    return flight.promise
  }
  status() {
    return this.state.snapshot()
  }
  sleep(ms, signal) {
    return delay(ms, signal)
  }
}

module.exports = NknConnector
