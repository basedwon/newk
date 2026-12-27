// lib/transport/channel-transport.js
// A transport base for any byte-oriented channel (TCP, UDP, WebSocket,
// BroadcastChannel, IPC ports). The channel only has to move opaque bytes
// between addressed peers; this base adds the Newk wire contract on top:
// MessagePack framing, request/reply correlation, fire-and-forget casts,
// receiver dedupe, and error replies — the same semantics the NKN transport
// gets from nkn-sdk natively.
const { _, Events } = require('../utils')
const codec = require('../wire/codec')
const BaseTransport = require('./base-transport')
const NknDedupeCache = require('../nkn/dedupe-cache')

let COUNTER = 0
function genId(addr) {
  COUNTER = (COUNTER + 1) % 1e9
  return `${addr || 'anon'}:${Date.now().toString(36)}:${COUNTER.toString(36)}:${Math.random().toString(36).slice(2, 8)}`
}

class ChannelTransport extends BaseTransport {
  constructor(opts = {}) {
    super(opts)
    this.channel = opts.channel || null
    this.pending = new Map()
    this.replyTimeout = opts.replyTimeout || 15000
    this.sendRetries = opts.sendRetries || 0
    this.clock = opts.clock || { now: () => Date.now() }
    this.dedupe = opts.dedupe || new NknDedupeCache({
      ttlMs: opts.dedupeTtlMs || 60000,
      maxEntries: opts.dedupeMaxEntries || 2000,
      clock: this.clock,
    })
  }
  // Subclasses override to build their channel from opts; or pass opts.channel.
  createChannel(opts = {}) {
    if (this.channel) return this.channel
    throw new Error('ChannelTransport requires a channel (override createChannel)')
  }
  async init(opts = {}) {
    await super.init(opts)
    if (opts.channel) this.channel = opts.channel
    if (opts.replyTimeout) this.replyTimeout = opts.replyTimeout
    if (this.opts.autoStart) await this.start()
    return this
  }
  getSelfAddr() {
    if (this.channel && _.isFunction(this.channel.getSelfAddr)) {
      const addr = this.channel.getSelfAddr()
      if (addr) return addr
    }
    if (this.addr) return this.addr
    if (this.identity && _.isFunction(this.identity.getAddr)) return this.identity.getAddr()
    return null
  }
  async start() {
    if (this.connected) return this
    if (!this.channel) this.channel = this.createChannel(this.opts)
    this.channel.onFrame = (bytes, from) => this.onFrame(bytes, from)
    await this.channel.start()
    this.addr = this.getSelfAddr()
    this.connected = true
    this.events.emit('transport:start', this)
    this.events.emit('connect', this.addr, this)
    return this
  }
  async stop() {
    if (!this.connected) return this
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('transport stopped')) }
    this.pending.clear()
    if (this.channel && _.isFunction(this.channel.stop)) await this.channel.stop()
    this.connected = false
    this.events.emit('transport:stop', this)
    this.events.emit('disconnect', this.addr, this)
    return this
  }
  emitError(err) {
    if (this.events && _.isFunction(this.events.listenerCount) && this.events.listenerCount('error') > 0)
      this.events.emit('error', err, this)
  }
  async send(to, payload, opts = {}) {
    await this.start()
    const dst = this.getAddr(to)
    const id = opts.messageId || genId(this.getSelfAddr())
    const noReply = opts.noReply === true
    const frame = { id, kind: noReply ? 'cast' : 'req', src: this.getSelfAddr(), dst, payload, meta: _.isObject(opts.meta) ? opts.meta : {} }
    const bytes = codec.encode(frame)
    this.events.emit('send', frame, null, this)
    if (noReply) {
      await this.channel.deliver(dst, bytes)
      return true
    }
    // The id is stable across retries so the receiver dedupes a re-sent request
    // and just re-replies — making request/reply resilient to dropped frames.
    const retries = opts.sendRetries != null ? opts.sendRetries : this.sendRetries
    let lastErr = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this._request(id, dst, bytes, opts)
      } catch (err) {
        if (err && err.__newkRemote) throw err
        lastErr = err
        this.events.emit('retry', { id, dst, attempt, error: err }, this)
      }
    }
    throw lastErr
  }
  async _request(id, dst, bytes, opts = {}) {
    const reply = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`reply timeout for ${dst}`))
      }, opts.replyTimeout || this.replyTimeout)
      if (_.isFunction(timer.unref)) timer.unref()
      this.pending.set(id, { resolve, reject, timer })
    })
    await this.channel.deliver(dst, bytes)
    const result = await reply
    if (result && result.__newkError) {
      const err = new Error(result.__newkError.message || 'remote handler error')
      if (result.__newkError.code) err.code = result.__newkError.code
      err.__newkRemote = true
      throw err
    }
    return result
  }
  async cast(to, payload, opts = {}) {
    return this.send(to, payload, { ...opts, noReply: true })
  }
  async onFrame(bytes, from) {
    const frame = codec.decode(bytes)
    if (!_.isObject(frame)) return
    if (frame.kind === 'reply') {
      const p = this.pending.get(frame.id)
      if (p) { clearTimeout(p.timer); this.pending.delete(frame.id); p.resolve(frame.payload) }
      return
    }
    if (frame.id && this.dedupe.has(frame.id)) {
      this.events.emit('duplicate', frame, this)
      // a re-sent request (dropped reply) gets the cached reply replayed
      const cached = this.dedupe.get(frame.id)
      if (frame.kind === 'req' && cached && cached.reply !== undefined)
        await this.channel.deliver(frame.src, codec.encode({ id: frame.id, kind: 'reply', src: this.getSelfAddr(), dst: frame.src, payload: cached.reply }))
      return
    }
    if (frame.id) this.dedupe.set(frame.id, { frame })
    this.events.emit('message', frame, this)
    if (!this.router || !_.isFunction(this.router.handleMessage)) {
      this.emitError(new Error('ChannelTransport requires router.handleMessage()'))
      return
    }
    const ctx = { transport: this, src: frame.src, dst: frame.dst || this.getSelfAddr(), meta: frame.meta || {} }
    let payload
    try {
      payload = await this.router.handleMessage(frame, ctx)
    } catch (err) {
      this.emitError(err)
      payload = { __newkError: { message: err.message, code: err.code || null } }
    }
    this.events.emit('receive', frame, payload, this)
    if (frame.kind === 'req') {
      if (frame.id) this.dedupe.set(frame.id, { frame, reply: payload })
      const reply = { id: frame.id, kind: 'reply', src: this.getSelfAddr(), dst: frame.src, payload }
      await this.channel.deliver(frame.src, codec.encode(reply))
    }
  }
}

module.exports = ChannelTransport
module.exports.genId = genId
