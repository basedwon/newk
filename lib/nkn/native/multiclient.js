// lib/nkn/native/multiclient.js

const codec = require('../../wire/codec')
const {
  Crypto,
} = require('../../utils')
const {
  bytesToHex,
  toBytes,
} = require('../../bytes')
const NknNativeEvents = require('./events')
const NknNativePacketClient = require('./packet-client')
const {
  MESSAGE_ID_SIZE,
} = require('./protocol/constants')
const {
  NknNativeSessionRuntime,
  SESSION_MARKER,
} = require('./session-runtime')

const MULTICLIENT_IDENTIFIER_RE = /^__\d+__$/
const DEFAULT_MSG_CACHE_MS = 300000

function addIdentifierPrefix(base, prefix) {
  if (!base)
    return String(prefix || '')
  if (!prefix)
    return String(base)
  return `${prefix}.${base}`
}

function clientIDFor(index) {
  return `__${index}__`
}

function addIdentifier(base, index) {
  return addIdentifierPrefix(
    base,
    clientIDFor(index),
  )
}

function removeIdentifier(addr) {
  const parts = String(addr || '').split('.')
  if (parts.length > 1 &&
      MULTICLIENT_IDENTIFIER_RE.test(parts[0])) {
    return {
      addr: parts.slice(1).join('.'),
      clientID: parts[0],
    }
  }
  return {
    addr: String(addr || ''),
    clientID: '',
  }
}

function asErrorList(error) {
  if (!error)
    return []
  if (Array.isArray(error.errors))
    return error.errors
  return [error]
}

class NknNativeMultiClient {
  constructor(opts = {}) {
    this.opts = {
      numSubClients: 4,
      originalClient: false,
      msgCacheExpiration: DEFAULT_MSG_CACHE_MS,
      routePolicy: 'race',
      ...opts,
    }
    this.events = opts.events || new NknNativeEvents()
    this.identity = opts.identity || null
    this.ClientType = opts.ClientType || NknNativePacketClient
    this.onRequest = opts.onRequest || null
    this.rpcServerAddr = opts.rpcServerAddr || null
    this.numSubClients = Number(
      opts.numSubClients ||
      this.opts.numSubClients,
    )
    this.minReady = Math.max(
      1,
      Number(opts.minReady) || 1,
    )
    this.clients = {}
    this.defaultClient = null
    this.nodes = {}
    this.routeState = {}
    this.routeStats = {}
    this.msgCache = new Map()
    this.createTasks = []
    this.generation = 0
    this.connected = false
    this.isReadyState = false
    this.isFailed = false
    this.isClosed = false
    this.metrics = {
      sends: 0,
      routeAttempts: 0,
      routeWins: 0,
      routeFailures: 0,
      duplicateMessages: 0,
      sessionFrames: 0,
    }
    this.sessions = new NknNativeSessionRuntime({
      owner: this,
      events:
        opts.sessionEvents ||
        new NknNativeEvents(),
      frameCacheMs: opts.sessionFrameCacheMs,
    })

    // Preserve the existing SyncService session-client seam. The native
    // MultiClient itself implements dial/listen/onSession.
    this.client = this
  }
  async init(opts = {}) {
    this.opts = {
      ...this.opts,
      ...opts,
    }
    if (opts.events)
      this.events = opts.events
    if (opts.identity)
      this.identity = opts.identity
    if (opts.ClientType)
      this.ClientType = opts.ClientType
    if (opts.onRequest)
      this.onRequest = opts.onRequest
    if (opts.rpcServerAddr !== undefined)
      this.rpcServerAddr = opts.rpcServerAddr
    if (opts.numSubClients != null)
      this.numSubClients = Number(opts.numSubClients)
    if (opts.minReady != null) {
      this.minReady = Math.max(
        1,
        Number(opts.minReady) || 1,
      )
    }
    this.sessions.setOwner(this)
    this.client = this
    return this
  }
  on(name, fn) {
    this.events.on(name, fn)
    return this
  }
  off(name, fn) {
    this.events.off(name, fn)
    return this
  }
  diagnose(name, data = {}) {
    const record = {
      scope: 'nkn',
      owner: 'native-multiclient',
      name,
      at: Date.now(),
      ...data,
    }
    this.events.emit('diagnostic', record, this)
    return record
  }
  getSeed() {
    return this.opts.seed ||
      this.identity && this.identity.seed ||
      null
  }
  getIdentifier() {
    return this.opts.identifier ||
      this.identity && this.identity.id ||
      ''
  }
  getPublicKey() {
    if (this.defaultClient &&
        typeof this.defaultClient.getPublicKey === 'function') {
      return this.defaultClient.getPublicKey()
    }
    if (this.identity &&
        typeof this.identity.getPublicHex === 'function') {
      return this.identity.getPublicHex()
    }
    return this.identity && this.identity.pubk || null
  }
  getAddr() {
    const publicKey = this.getPublicKey()
    if (!publicKey && this.identity &&
        typeof this.identity.getAddr === 'function') {
      return this.identity.getAddr()
    }
    if (!publicKey)
      return null
    const identifier = this.getIdentifier()
    return identifier
      ? `${identifier}.${publicKey}`
      : publicKey
  }
  getNodes() {
    return Object.values(this.nodes)
  }
  readyClientIDs() {
    return Object.keys(this.clients)
      .filter(clientID => {
        const client = this.clients[clientID]
        return client &&
          typeof client.getReadyCount === 'function' &&
          client.getReadyCount() > 0
      })
      .sort()
  }
  getReadyCount() {
    return this.readyClientIDs().length
  }
  isReady() {
    return this.getReadyCount() >= this.minReady
  }
  randomBytes(length) {
    const ids = this.readyClientIDs()
    const client = ids.length
      ? this.clients[ids[0]]
      : this.defaultClient
    if (!client ||
        typeof client.randomBytes !== 'function') {
      throw new Error(
        'Native NKN MultiClient requires packet entropy',
      )
    }
    return client.randomBytes(length)
  }
  makeSubIdentity(clientID) {
    const baseIdentifier = this.getIdentifier()
    const publicKey = this.identity &&
      typeof this.identity.getPublicHex === 'function'
      ? this.identity.getPublicHex()
      : this.identity && this.identity.pubk
    const seed = this.getSeed()
    const subIdentifier = clientID
      ? addIdentifierPrefix(baseIdentifier, clientID)
      : baseIdentifier

    return {
      id: subIdentifier,
      seed,
      getAddr() {
        if (!publicKey)
          return null
        return subIdentifier
          ? `${subIdentifier}.${publicKey}`
          : publicKey
      },
      getPublicHex() {
        return publicKey
      },
    }
  }
  clientIDs(numSubClients = this.numSubClients) {
    const ids = []
    if (this.opts.originalClient)
      ids.push('')
    for (let i = 0; i < numSubClients; i++)
      ids.push(clientIDFor(i))
    return ids
  }
  newClient(clientID, generation = this.generation) {
    const events = new NknNativeEvents()
    const identity = this.makeSubIdentity(clientID)
    const client = new this.ClientType({
      ...this.opts,
      events,
      identity,
      identifier: identity.id,
      seed: identity.seed,
      onRequest:
        msg => this.handleInbound(clientID, msg, generation),
      numSubClients: 1,
    })
    this.bindClient(clientID, client, generation)
    return client
  }
  bindClient(clientID, client, generation = this.generation) {
    const active = () => {
      return generation === this.generation && !this.isClosed
    }
    client.events.on('connect', data => {
      if (!active())
        return
      const wasReady = this.isReadyState
      this.routeState[clientID] = 'ready'
      this.connected = this.getReadyCount() > 0
      this.isReadyState = this.isReady()
      this.events.emit(
        'subConnect',
        clientID,
        data,
        this,
      )
      if (!wasReady && this.isReadyState) {
        this.events.emit(
          'connect',
          {
            ...(data || {}),
            clientID,
          },
          this,
        )
      }
    })
    client.events.on('connectFailed', err => {
      if (!active())
        return
      this.routeState[clientID] = 'failed'
      this.events.emit(
        'subConnectFailed',
        clientID,
        err,
        this,
      )
    })
    client.events.on('wsError', err => {
      if (!active())
        return
      this.events.emit(
        'subWsError',
        clientID,
        err,
        this,
      )
    })
    client.events.on('disconnect', data => {
      if (!active())
        return
      const wasReady = this.isReadyState
      this.routeState[clientID] = 'closed'
      this.events.emit(
        'subDisconnect',
        clientID,
        data,
        this,
      )
      this.connected = this.getReadyCount() > 0
      this.isReadyState = this.isReady()
      if (wasReady && !this.isReadyState) {
        this.events.emit(
          'disconnect',
          data,
          this,
        )
      }
    })
    client.events.on('node', node => {
      if (!active() || !node)
        return
      const item = {
        ...node,
        clientID,
      }
      const key = `${clientID}:${
        node.rpcAddr || node.addr || ''
      }`
      this.nodes[key] = item
      this.events.emit('node', item, this)
    })
    client.events.on('diagnostic', record => {
      if (!active())
        return
      this.events.emit(
        'diagnostic',
        {
          ...record,
          clientID,
        },
        this,
      )
    })
    client.events.on('packetError', err => {
      if (!active())
        return
      this.events.emit(
        'packetError',
        err,
        clientID,
        this,
      )
    })
    return client
  }
  async openClient(clientID, rpcServerAddr, generation) {
    const client = this.newClient(clientID, generation)
    const identity = this.makeSubIdentity(clientID)
    this.clients[clientID] = client
    if (!this.defaultClient)
      this.defaultClient = client
    this.routeState[clientID] = 'connecting'

    if (typeof client.init === 'function') {
      await client.init({
        ...this.opts,
        events: client.events,
        identity,
        identifier: identity.id,
        seed: identity.seed,
        onRequest:
          msg => this.handleInbound(clientID, msg, generation),
        rpcServerAddr,
        numSubClients: 1,
      })
    }
    const value = await client.create(
      rpcServerAddr,
      1,
    )
    if (generation !== this.generation) {
      await client.close()
      throw new Error(
        'Stale native NKN MultiClient generation',
      )
    }
    return value
  }
  async create(
    rpcServerAddr = this.rpcServerAddr,
    numSubClients = this.numSubClients,
  ) {
    const count = Number(numSubClients)
    if (!Number.isInteger(count) || count < 1) {
      throw new RangeError(
        'Native NKN MultiClient requires at least one subclient',
      )
    }

    await this.close({ preserveListen: true })
    this.generation += 1
    const generation = this.generation
    this.rpcServerAddr = rpcServerAddr || null
    this.numSubClients = count
    this.clients = {}
    this.defaultClient = null
    this.nodes = {}
    this.routeState = {}
    this.routeStats = {}
    this.msgCache.clear()
    this.connected = false
    this.isReadyState = false
    this.isFailed = false
    this.isClosed = false

    const tasks = this.clientIDs(count)
      .map(clientID => {
        return this.openClient(
          clientID,
          this.rpcServerAddr,
          generation,
        )
      })
    this.createTasks = tasks

    try {
      await Promise.any(tasks)
    } catch (err) {
      this.isFailed = true
      const errors = asErrorList(err)
      this.events.emit(
        'connectFailed',
        errors,
        this,
      )
      const out = new Error(
        'Native NKN MultiClient failed to connect any route',
      )
      out.errors = errors
      throw out
    }

    Promise.allSettled(tasks).then(results => {
      if (generation !== this.generation)
        return
      const failed = results.every(
        result => result.status === 'rejected',
      )
      this.isFailed = failed
      if (failed) {
        this.events.emit(
          'connectFailed',
          results.map(result => result.reason),
          this,
        )
      }
    })

    return this
  }
  cleanupMessages(now = Date.now()) {
    for (const [key, entry] of this.msgCache) {
      if (entry.expiresAt <= now)
        this.msgCache.delete(key)
    }
  }
  async handleInbound(
    clientID,
    msg = {},
    generation = this.generation,
  ) {
    const active = () => {
      return generation === this.generation && !this.isClosed
    }
    if (!active())
      return false
    const source = removeIdentifier(msg.src)
    const normalized = {
      ...msg,
      src: source.addr,
    }

    if (normalized[SESSION_MARKER]) {
      this.metrics.sessionFrames += 1
      await this.sessions.receive(
        normalized.src,
        normalized,
      )
      return active() ? undefined : false
    }

    if (typeof this.onRequest !== 'function') {
      this.events.emit(
        'message',
        normalized,
        clientID,
        this,
      )
      return undefined
    }

    // A routed transport authorizes every attempt before replay. Do not
    // serve a cached application result ahead of that policy check.
    const messageId = !this.opts.transportOwnsDedupe &&
      normalized.meta && normalized.meta.msgId
    if (!messageId) {
      const reply = await this.onRequest(normalized)
      if (!active())
        return false
      this.events.emit(
        'message',
        normalized,
        clientID,
        this,
      )
      return reply
    }

    const key = JSON.stringify([
      normalized.src,
      messageId,
    ])
    const fingerprint = Crypto.hash(codec.encode([
      !!normalized.noReply,
      normalized.payload,
    ]))
    const now = Date.now()
    this.cleanupMessages(now)
    const cached = this.msgCache.get(key)
    if (cached) {
      if (cached.fingerprint !== fingerprint) {
        this.diagnose('message:conflicting-id', {
          clientID,
          source: normalized.src,
          messageId,
        })
        return false
      }
      this.metrics.duplicateMessages += 1
      if (cached.pending)
        return cached.pending
      return cached.reply
    }

    const pending = Promise.resolve()
      .then(() => this.onRequest(normalized))
    const ttl = Number(
      this.opts.msgCacheExpiration ||
      DEFAULT_MSG_CACHE_MS,
    )
    this.msgCache.set(key, {
      fingerprint,
      pending,
      expiresAt: now + ttl,
    })

    try {
      const reply = await pending
      if (!active())
        return false
      this.msgCache.set(key, {
        fingerprint,
        reply,
        expiresAt: Date.now() + ttl,
      })
      this.events.emit(
        'message',
        normalized,
        clientID,
        this,
      )
      return reply
    } catch (err) {
      this.msgCache.delete(key)
      throw err
    }
  }
  destinationFor(addr, clientID) {
    return addIdentifierPrefix(addr, clientID)
  }
  noteRoute(clientID, field, elapsedMs = null) {
    const stats = this.routeStats[clientID] || {
      sends: 0,
      successes: 0,
      wins: 0,
      failures: 0,
      totalMs: 0,
      lastMs: null,
      averageMs: null,
    }
    stats[field] = (stats[field] || 0) + 1
    if (elapsedMs != null) {
      stats.totalMs += elapsedMs
      stats.lastMs = elapsedMs
      stats.averageMs = stats.sends
        ? stats.totalMs / stats.sends
        : elapsedMs
    }
    this.routeStats[clientID] = stats
    return stats
  }
  async sendWithClient(
    clientID,
    dest,
    data,
    opts = {},
  ) {
    const client = this.clients[clientID]
    if (!client || client.getReadyCount() < 1) {
      const err = new Error(
        `Native NKN route not ready: ${clientID}`,
      )
      err.code = 'client_not_ready'
      throw err
    }

    const started = Date.now()
    this.metrics.routeAttempts += 1
    this.noteRoute(clientID, 'sends')
    try {
      const value = await client.send(
        this.destinationFor(dest, clientID),
        toBytes(data),
        opts,
      )
      this.noteRoute(
        clientID,
        'successes',
        Date.now() - started,
      )
      return {
        clientID,
        value,
      }
    } catch (err) {
      this.metrics.routeFailures += 1
      this.noteRoute(
        clientID,
        'failures',
        Date.now() - started,
      )
      this.diagnose(
        'route:failure',
        {
          clientID,
          message: err.message,
        },
      )
      throw err
    }
  }
  async send(dest, data, opts = {}) {
    if (Array.isArray(dest)) {
      throw new Error(
        'Native NKN MultiClient multicast is not implemented',
      )
    }
    const ready = this.readyClientIDs()
    if (!ready.length)
      throw new Error('Native NKN MultiClient is not ready')

    const messageId = opts.messageId ||
      this.randomBytes(MESSAGE_ID_SIZE)
    const sendOpts = {
      ...opts,
      messageId,
    }
    const policy =
      opts.routePolicy ||
      this.opts.routePolicy ||
      'race'
    this.metrics.sends += 1

    if (policy === 'first') {
      const result = await this.sendWithClient(
        ready[0],
        dest,
        data,
        sendOpts,
      )
      this.metrics.routeWins += 1
      this.noteRoute(result.clientID, 'wins')
      return result.value
    }
    if (policy !== 'race') {
      throw new Error(
        `Unknown native NKN route policy: ${policy}`,
      )
    }

    const routes = ready.map(clientID => {
      return this.sendWithClient(
        clientID,
        dest,
        data,
        sendOpts,
      )
    })

    try {
      const result = await Promise.any(routes)
      this.metrics.routeWins += 1
      this.noteRoute(result.clientID, 'wins')
      const win = {
        clientID: result.clientID,
        messageId: bytesToHex(messageId),
        routeCount: ready.length,
      }
      this.events.emit(
        'routeWin',
        win,
        this,
      )
      this.diagnose('route:win', win)
      return result.value
    } catch (err) {
      const out = new Error(
        'Native NKN MultiClient failed to send with any route',
      )
      out.errors = asErrorList(err)
      throw out
    }
  }
  async sendSessionFrame(dest, frame) {
    return this.send(
      dest,
      codec.encode(frame),
      {
        encrypt: true,
        responseTimeout:
          this.opts.sessionResponseTimeout ||
          this.opts.responseTimeout,
      },
    )
  }
  async listen(accept = [/.*/]) {
    await this.sessions.listen(accept)
    return this
  }
  onSession(handler) {
    this.sessions.onSession(handler)
    return this
  }
  async dial(addr, opts = {}) {
    if (!this.getReadyCount())
      throw new Error('Native NKN MultiClient is not ready')
    return this.sessions.dial(addr, opts)
  }
  status() {
    return {
      kind: 'native-multiclient',
      address: this.getAddr(),
      connected: this.connected,
      ready: this.getReadyCount(),
      numSubClients: this.numSubClients,
      routePolicy: this.opts.routePolicy,
      routes: Object.keys(this.clients)
        .sort()
        .map(clientID => ({
          clientID,
          ready:
            this.clients[clientID]
              .getReadyCount() > 0,
          state: this.routeState[clientID] || null,
          stats: {
            ...(this.routeStats[clientID] || {}),
          },
        })),
      metrics: {
        ...this.metrics,
      },
      sessions: this.sessions.status(),
      closed: this.isClosed,
    }
  }
  async close(opts = {}) {
    this.generation += 1
    const clients = Object.values(this.clients)
    this.connected = false
    this.isReadyState = false
    this.isClosed = true
    this.createTasks = []

    await Promise.allSettled(
      clients.map(client => {
        return client &&
          typeof client.close === 'function'
          ? client.close()
          : Promise.resolve()
      }),
    )
    await this.sessions.close({
      preserveListen:
        opts.preserveListen !== false,
    })
    this.events.emit('close', this)
    return this
  }
}

module.exports = NknNativeMultiClient
module.exports.NknNativeMultiClient = NknNativeMultiClient
module.exports.MULTICLIENT_IDENTIFIER_RE = MULTICLIENT_IDENTIFIER_RE
module.exports.addIdentifier = addIdentifier
module.exports.addIdentifierPrefix = addIdentifierPrefix
module.exports.clientIDFor = clientIDFor
module.exports.removeIdentifier = removeIdentifier
