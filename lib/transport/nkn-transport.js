// lib/transport/nkn-transport.js

const { _, Events, Crypto } = require('../utils')
const codec = require('../wire/codec')
const BaseTransport = require('./base-transport')
const NknClient = require('../nkn/client')
const NknConnector = require('../nkn/connector')
const NknMessage = require('../nkn/message')
const NknDedupeCache = require('../nkn/dedupe-cache')
const NknRetryPolicy = require('../nkn/retry-policy')
const NknDiagnostics = require('../nkn/diagnostics')
const replyProof = require('../nkn/reply-proof')
const { isBytes, toBytes, utf8ToBytes } = require('../bytes')
const {
  lifecycleError, stoppedError, onAbort, delay,
} = require('../nkn/lifecycle')

function bounded(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    utf8ToBytes(value).byteLength <= 128
}

class NknTransport extends BaseTransport {
  constructor(opts = {}) {
    super(opts)
    this.client = opts.client || null
    this.connector = opts.connector || null
    this.profile = null
    this.mode = null
    this._bound = false
    this.stopped = false
    this.generation = 0
    this.stopTask = null
    this.connection = null
    this.outgoing = new Set()
    this.inboundCount = 0
    this.pendingInbound = new Map()
    this.clock = opts.clock || { now: () => Date.now() }
    this.policy = new NknRetryPolicy(opts)
    this.dedupe = opts.dedupe || new NknDedupeCache({
      ttlMs: opts.dedupeTtlMs || 60000,
      maxEntries: opts.dedupeMaxEntries || 2000,
      maxBytes: opts.dedupeMaxBytes,
      clock: this.clock,
    })
    this.sendFailureStreak = 0
    this.metrics = {
      retries: 0,
      duplicateMessages: 0,
      conflictingMessages: 0,
      replyReplays: 0,
      sendFailures: 0,
    }
    this.diagnostics = opts.diagnostics ||
      new NknDiagnostics({
        events: this.events,
        logger: opts.logger,
        debug: opts.debug,
      })
  }
  extendOpts(opts = {}, extra = {}) {
    return {
      ...this.opts,
      ...opts,
      events: this.events,
      identity: this.identity,
      store: this.store,
      clock: this.clock,
      transportOwnsDedupe: true,
      ...extra,
    }
  }
  diagnose(name, data = {}) {
    return this.diagnostics.emit(name, data)
  }
  noteMetric(name, amount = 1) {
    this.metrics[name] = (this.metrics[name] || 0) + amount

    if (this.connector &&
        this.connector.state &&
        _.isFunction(
          this.connector.state.incrementMetric,
        )) {
      this.connector.state.incrementMetric(
        name,
        amount,
      )
    }

    return this.metrics[name]
  }
  async initPart(part, Type, opts = {}, extra = {}) {
    const xopts = this.extendOpts(opts, extra)
    let value = this[part]
    if (value instanceof Type) {
      await value.init(xopts)
      return value
    }
    if (value && _.isFunction(value.init)) {
      await value.init(xopts)
      return value
    }
    value = new Type(xopts)
    await value.init(xopts)
    this[part] = value
    return value
  }
  async init(opts = {}) {
    await super.init(opts)
    if (opts.client) this.client = opts.client
    if (opts.connector) this.connector = opts.connector
    if (opts.clock) this.clock = opts.clock
    this.policy = new NknRetryPolicy({ ...this.opts, ...opts })
    this.diagnostics = opts.diagnostics ||
      new NknDiagnostics({
        events: this.events,
        logger: this.opts.logger,
        debug: this.opts.debug,
      })
    await this.initClient(opts)
    await this.initConnector(opts)
    this.bind()
    return this
  }
  async initClient(opts = {}) {
    // Give the NKN client its own event bus so the connector can forward client
    // events onto the transport/app bus without feeding back into itself.
    if (!this.clientEvents) this.clientEvents = new Events(this.opts)
    const client = await this.initPart('client', NknClient, opts, {
      events: this.clientEvents,
    })
    // Route inbound frames through dedupe + router and hand the reply back to
    // the SDK so request/reply works over the real network.
    client.onRequest = msg => this.inbound(msg)
    return client
  }
  async initConnector(opts = {}) {
    return this.initPart('connector', NknConnector, opts, {
      client: this.client,
    })
  }
  adoptConnectorClient(
    client = this.connector &&
      this.connector.client,
  ) {
    if (!client) {
      throw new Error(
        'NknTransport connector client not ready',
      )
    }
    this.client = client
    this.client.onRequest =
      msg => this.inbound(msg)
    return client
  }
  bind() {
    if (this._bound || !this.events || !_.isFunction(this.events.on))
      return this
    // Inbound frames are routed through client.onRequest -> inbound() so the
    // reply can be returned to the SDK. We deliberately do NOT subscribe to the
    // shared bus 'message' here: the facade shares one Events instance with the
    // router, whose handleMessage also emits 'message', which would re-enter
    // onMessage and recurse.
    this.events.on(
      'connected',
      this.onConnectorConnected.bind(this),
    )
    this.events.on('disconnect', this.onDisconnect.bind(this))
    this.events.on(
      'nkn:connector:stop',
      this.onStop.bind(this),
    )
    this._bound = true
    return this
  }
  onMessage(msg) {
    if (!msg || msg._newkHandled)
      return
    this.inbound(msg).catch(err => this.emitError(err))
  }
  // Inbound request path (returns the reply). Used by NknClient.onRequest so
  // the SDK can ship the reply back. Dedupe-guarded request retries replay
  // the completed cached reply without rerunning the remote handler.
  makeErrorReply(err) {
    return {
      __newkError: {
        message: err.message,
        code: err.code || null,
      },
    }
  }
  async runInbound(msg) {
    try {
      const reply = await this.handleClientMessage(msg)
      if (msg.noReply || reply === undefined)
        return undefined
      const bytes = codec.encode(reply)
      if (bytes.byteLength > this.maxFrameBytes())
        return this.makeErrorReply(this.frameTooLarge())
      return codec.decode(bytes)
    } catch (err) {
      this.emitError(err)
      return this.makeErrorReply(err)
    }
  }
  rejectInbound(msg, code, reason) {
    return msg.noReply ? undefined
      : this.makeErrorReply({ code, message: reason })
  }
  async authorized(msg) {
    if (!this.opts.authorizeInbound)
      return true
    try {
      return await this.opts.authorizeInbound({
        src: msg.src, action: msg.payload && msg.payload.action, noReply: !!msg.noReply,
      }) === true
    } catch (err) {
      this.emitError(err)
      return false
    }
  }
  async inbound(msg) {
    if (!msg || this.stopped || typeof msg.src !== 'string' || !msg.src)
      return undefined
    // Keep the encrypted reply capability out of route and observer contexts.
    const token = msg.replyProof
    delete msg.replyProof
    const msgId = msg.meta && msg.meta.msgId
    if (token != null && (msg.noReply || !replyProof.valid(token)))
      return undefined
    if (this.opts.authenticatedReplies && !msg.noReply && !token)
      return undefined
    if (!validId(msgId))
      return this.rejectInbound(msg, 'nkn_invalid_id', 'Invalid NKN message ID')
    const confirm = value => {
      if (!token) return value
      const wrapped = replyProof.wrap(value, token, msgId)
      if (codec.encode(wrapped).byteLength <= this.maxFrameBytes())
        return wrapped
      return replyProof.wrap(this.makeErrorReply(this.frameTooLarge()),
        token, msgId)
    }
    msg._newkHandled = true
    // Admission runs for every delivery before any handler or cache lookup.
    if (this.inboundCount >= bounded(this.opts.maxPendingInbound, 128)) {
      return confirm(this.rejectInbound(msg, 'nkn_busy', 'NKN receive limit reached'))
    }
    const generation = this.generation
    this.inboundCount += 1
    try {
      if (this.opts.authorizeInbound && !await this.authorized(msg)) {
        return confirm(this.rejectInbound(msg, 'nkn_forbidden',
          'NKN sender not admitted'))
      }
      const dst = this.getSelfAddr()
      if (msg.dst && dst && msg.dst !== dst) {
        return confirm(this.rejectInbound(msg, 'nkn_bad_destination',
          'NKN frame addressed to a different endpoint'))
      }
      if (this.generation !== generation)
        return undefined
      const value = await this.dispatchInbound(msg, generation)
      return this.generation === generation ? confirm(value) : undefined
    } finally {
      this.inboundCount -= 1
    }
  }
  maxFrameBytes() {
    return bounded(this.opts.maxFrameBytes, 1000000)
  }
  frameTooLarge() {
    return lifecycleError('nkn_too_large', 'NKN frame size limit exceeded')
  }
  async dispatchInbound(msg, generation) {
    const meta = msg.meta || {}
    const { msgId, attempt, sentAt, ...logicalMeta } = meta
    const key = JSON.stringify([msg.src, msgId])
    const fingerprint = Crypto.hash(codec.encode([
      msg.dst || this.getSelfAddr(), !!msg.noReply, logicalMeta, msg.payload,
    ]))
    const running = this.pendingInbound.get(key)
    const cached = running || this.dedupe.get(key)
    if (cached && cached.fingerprint !== fingerprint) {
      this.noteMetric('conflictingMessages')
      this.diagnose('receive:conflict', { msgId })
      return this.rejectInbound(msg, 'nkn_id_conflict',
        'Conflicting NKN message')
    }
    if (cached) {
      this.noteMetric('duplicateMessages')
      this.events.emit('duplicate', msg, this)
      this.diagnose('receive:duplicate', { msgId })
      if (msg.noReply)
        return undefined
      if (!running) {
        if (cached.unavailable) {
          return this.rejectInbound(msg, 'nkn_reply_unavailable',
            'Original NKN reply is no longer retained')
        }
        this.noteMetric('replyReplays')
        this.events.emit('replyReplay', { msgId }, this)
        this.diagnose('reply:replay', { msgId })
        return codec.decode(cached.bytes)
      }
    }

    // Pending executions are not evicted by the completed-reply TTL or LRU.
    const execute = async () => {
      try {
        if (this.generation !== generation)
          return undefined
        const reply = await this.runInbound(msg)
        const bytes = reply === undefined ? undefined : codec.encode(reply)
        this.dedupe.set(key, { fingerprint, bytes })
        return reply
      } finally {
        this.pendingInbound.delete(key)
      }
    }
    const pending = running ? running.pending : Promise.resolve().then(execute)
    if (!running)
      this.pendingInbound.set(key, { fingerprint, pending })
    const reply = await pending
    if (this.generation !== generation || msg.noReply)
      return undefined
    if (this.opts.authorizeInbound && !await this.authorized(msg))
      return this.rejectInbound(msg, 'nkn_forbidden', 'NKN sender not admitted')
    return this.generation === generation ? reply : undefined
  }
  emitError(err) {
    if (this.events && _.isFunction(this.events.listenerCount) &&
        this.events.listenerCount('error') > 0)
      this.events.emit('error', err, this)
  }
  onConnectorConnected(status, connector) {
    if (this.stopped || connector !== this.connector)
      return
    this.markConnected(connector.client)
  }
  markConnected(client) {
    this.adoptConnectorClient(client)
    this.connected = true
    this.addr = this.getSelfAddr()
    this.profile = this.getProfile()
    this.setMode('connected')
  }
  onDisconnect(data, connector) {
    if (connector !== this.connector || this.stopped)
      return
    this.connected = false
    this.setMode('reconnecting')
  }
  onStop(connector) {
    if (connector === this.connector)
      this.connected = false
  }
  getSelfAddr() {
    if (this.client && _.isFunction(this.client.getAddr)) return this.client.getAddr()
    if (this.identity && _.isFunction(this.identity.getAddr)) return this.identity.getAddr()
    return this.addr || null
  }
  getNodes() {
    if (!this.connector || !_.isFunction(this.connector.getNodes)) return []
    return this.connector.getNodes()
  }
  getProfile() {
    return this.connector ? this.connector.profile || null : null
  }
  getStatus() {
    const status = this.connector &&
      _.isFunction(this.connector.status)
      ? this.connector.status()
      : {
          connected: this.connected,
        }
    return {
      ...status,
      ...(this.stopped ? { connected: false, sendable: false } : {}),
      pendingSends: this.outgoing.size,
      pendingInbound: this.inboundCount,
      metrics: {
        ...(status.metrics || {}),
        ...this.metrics,
      },
    }
  }
  isReady() {
    if (this.stopped || !this.connector || !_.isFunction(this.connector.status))
      return false
    const status = this.connector.status()
    return !!status.sendable
  }
  setMode(mode) {
    if (this.mode === mode) return this
    this.mode = mode
    this.events.emit('mode', mode, this)
    return this
  }
  start() {
    if (this.stopTask)
      return this.stopTask.then(() => this.start())
    this.stopped = false
    if (this.connection)
      return this.connection.promise
    if (this.isReady())
      return Promise.resolve(this)
    return this.connect().promise
  }
  stop() {
    if (this.stopTask)
      return this.stopTask
    this.stopped = true
    this.generation += 1
    this.connected = false
    this.stopTask = Promise.resolve().then(async () => {
      if (this.connector && _.isFunction(this.connector.stop))
        await this.connector.stop()
      this.setMode('stopped')
      this.events.emit('transport:stop', this)
      return this
    }).finally(() => { this.stopTask = null })
    // Invalidate adoption synchronously, before provider close can emit events.
    const connection = this.connection
    if (connection)
      this.finishConnection(connection, stoppedError())
    for (const control of this.outgoing)
      control.abort(stoppedError())
    return this.stopTask
  }
  reconnect(reason = 'reconnect') {
    if (this.stopped)
      return Promise.reject(stoppedError())
    return this.connect(reason).promise
  }
  connect(reason) {
    if (this.connection)
      return this.connection
    const connection = { waiters: new Set() }
    connection.promise = new Promise((resolve, reject) => {
      connection.settle = err => err ? reject(err) : resolve(this)
    })
    // Sends may wait through the removable waiter set, not the public Promise.
    connection.promise.catch(() => {})
    this.connection = connection
    Promise.resolve().then(async () => {
      if (!this.connector)
        await this.initConnector(this.opts)
      if (this.connection !== connection)
        throw stoppedError()
      if (reason || this.mode !== 'reconnecting')
        this.setMode(reason ? 'reconnecting' : 'connecting')
      const client = reason ? await this.connector.reconnect(reason)
        : await this.connector.start()
      if (this.connection !== connection)
        throw stoppedError()
      this.markConnected(client)
      if (this.connection !== connection)
        throw stoppedError()
      if (!reason)
        this.events.emit('transport:start', this)
    }).then(
      () => this.finishConnection(connection),
      err => this.finishConnection(connection, err),
    )
    return connection
  }
  finishConnection(connection, err) {
    if (this.connection === connection)
      this.connection = null
    for (const settle of connection.waiters)
      settle(err)
    connection.settle(err)
  }
  waitUntilReady(signal) {
    if (signal.aborted)
      return Promise.reject(signal.reason || stoppedError())
    if (!this.connection && this.isReady())
      return Promise.resolve()
    const { waiters } = this.connect()
    return new Promise((resolve, reject) => {
      const settle = err => {
        dispose()
        waiters.delete(settle)
        if (err) reject(err)
        else resolve()
      }
      const dispose = onAbort(signal, settle)
      waiters.add(settle)
    })
  }
  send(to, payload, opts = {}) {
    if (this.stopped)
      return Promise.reject(stoppedError())
    const signal = opts.signal
    if (signal && signal.aborted)
      return Promise.reject(signal.reason || stoppedError())
    if (this.outgoing.size >= bounded(this.opts.maxPendingSends, 64)) {
      return Promise.reject(lifecycleError('nkn_busy',
        'NKN send limit reached'))
    }
    const control = new AbortController()
    this.outgoing.add(control)
    const requestTimeout = bounded(opts.requestTimeoutMs,
      bounded(this.opts.requestTimeoutMs, 20000))
    const timer = setTimeout(() => control.abort(lifecycleError(
      'nkn_timeout', 'NKN request deadline exceeded',
    )), requestTimeout)
    const detach = signal && onAbort(signal, err => control.abort(err))
    const work = this.runSend(to, payload, opts, control.signal)
    return new Promise((resolve, reject) => {
      const dispose = onAbort(control.signal, err => {
        clearTimeout(timer)
        if (detach) detach()
        reject(err)
      })
      const release = () => {
        this.outgoing.delete(control)
        clearTimeout(timer)
        if (detach) detach()
        dispose()
      }
      // A cancelled caller leaves immediately. An SDK attempt that cannot
      // itself be cancelled still holds its slot until the provider settles.
      work.then(value => {
        release()
        resolve(value)
      }, err => {
        release()
        reject(err)
      })
    })
  }
  async runSend(to, payload, opts, signal) {
    const addr = this.getAddr(to)
    const src = this.getSelfAddr()
    const message = NknMessage.fromTransport(addr, payload, opts, {
      src, sentAt: this.clock.now(),
    })
    if (!validId(message.msgId))
      throw lifecycleError('nkn_invalid_id', 'Invalid NKN message ID')
    const token = this.opts.authenticatedReplies && !message.noReply
      ? replyProof.create() : null
    try {
      const wire = codec.encode({
        src, dst: addr, payload, meta: message.toMeta(), noReply: message.noReply,
        ...(token ? { replyProof: token } : {}),
      })
      if (wire.byteLength > this.maxFrameBytes())
        throw this.frameTooLarge()
      const {
        messageId, signal: callerSignal, requestTimeoutMs, ...sendOpts
      } = opts
      sendOpts.noReply = message.noReply
      sendOpts.encrypt = true
      sendOpts.responseTimeout = bounded(opts.responseTimeout,
        bounded(this.policy.sendTimeoutMs, 5000))
      return await this.sendAttempts(message, wire, sendOpts, token, signal)
    } finally {
      if (token) token.fill(0)
    }
  }
  async sendAttempts(message, wire, sendOpts, token, signal) {
    let lastErr = null
    const maxAttempts = this.policy.sendRetryCount + 1
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.waitUntilReady(signal)
      if (signal.aborted)
        throw signal.reason || stoppedError()
      const current = message.withAttempt(attempt)
      try {
        // The provider creates a new packet ID for each attempt; the logical
        // frame (including its Newk message ID) remains byte-identical.
        const result = await this.client.send(message.dst, wire, sendOpts)
        if (signal.aborted)
          throw signal.reason || stoppedError()
        if (isBytes(result) && toBytes(result).byteLength > this.maxFrameBytes())
          throw this.frameTooLarge()
        const decoded = codec.decode(result)
        const reply = token ? replyProof.unwrap(decoded, token, message.msgId)
          : decoded
        if (reply && reply.__newkError) {
          const remote = new Error(reply.__newkError.message ||
            'remote handler error')
          if (reply.__newkError.code) remote.code = reply.__newkError.code
          remote.__newkRemote = true
          throw remote
        }
        this.sendFailureStreak = 0
        this.events.emit('send', current, reply, this)
        return {
          ok: true,
          data: reply,
          meta: current.toMeta(),
        }
      } catch (err) {
        if (signal.aborted || (err && err.__newkRemote)) throw err
        lastErr = err
        const retry = {
          error: err,
          attempt,
          msgId: current.msgId,
        }
        this.events.emit('retry', retry, this)
        if (attempt >= maxAttempts)
          break
        this.noteMetric('retries')
        this.diagnose('send:retry', retry)
        await delay(this.policy.sendRetryDelayMs, signal)
      }
    }
    this.noteMetric('sendFailures')
    this.sendFailureStreak += 1
    this.diagnose('send:failed', {
      error: lastErr,
      msgId: message.msgId,
      streak: this.sendFailureStreak,
    })

    const threshold =
      this.policy.reconnectAfterSendFailures
    if (threshold > 0 &&
        this.sendFailureStreak >= threshold) {
      this.sendFailureStreak = 0
      this.diagnose('reconnect:scheduled', {
        reason: 'send_failed',
        threshold,
      })
      this.reconnect('send_failed').catch(() => {})
    }
    return {
      ok: false,
      error: lastErr,
      code: 'send_failed',
      meta: message.toMeta(),
    }
  }
  async cast(to, payload, opts = {}) {
    return this.send(to, payload, { ...opts, noReply: true })
  }
  async handleClientMessage(msg = {}) {
    if (!this.router || !_.isFunction(this.router.handleMessage))
      throw new Error('NknTransport requires router.handleMessage()')
    const ctx = {
      transport: this,
      src: msg.src,
      dst: msg.dst || this.getSelfAddr(),
      meta: msg.meta || {},
    }
    return this.router.handleMessage(msg, ctx)
  }
}

module.exports = NknTransport
