// lib/services/webrtc-service.js
// WebRTC peer service. The peer implementation is injected by the runtime
// boundary. Browser callers may inject createPeer/Peer or preload SimplePeer;
// NodeNewk injects the optional simple-peer implementation from its Node entry.
const { _, Events } = require('../utils')
const { request } = require('./request-result')

function globalPeerType() {
  if (typeof globalThis !== 'undefined' &&
      globalThis.SimplePeer) {
    return globalThis.SimplePeer
  }
  if (typeof window !== 'undefined' &&
      window.SimplePeer) {
    return window.SimplePeer
  }
  return null
}

class WebrtcService {
  constructor(opts = {}) {
    this.opts = {
      trickle: false,
      allowHalfOpen: false,
      peers: [],
      ...opts,
    }
    this.events = opts.events || new Events(opts)
    this.newk = opts.newk || null
    this.peers = new Map()
    this.routesBound = false
    this.routes = []
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.newk) this.newk = opts.newk
    if (this.newk) this.bindRoutes()
    return this
  }
  attach(newk, opts = {}) {
    if (newk) this.newk = newk
    const self = this
    const rtc = async function(peer, xopts = {}) {
      return self.connect(peer, xopts)
    }
    rtc.connect = this.connect.bind(this)
    rtc.send = this.send.bind(this)
    rtc.close = this.close.bind(this)
    rtc.has = this.has.bind(this)
    rtc.get = this.get.bind(this)
    rtc.list = this.list.bind(this)
    rtc.signal = this.signal.bind(this)
    rtc.state = this.state.bind(this)
    rtc.destroy = this.close.bind(this)
    newk.rtc = rtc
    return this
  }
  bindRoutes() {
    if (!this.newk || this.routesBound) return this
    const signal = this.newk.route('rtc/signal', async data => {
      return this.signal(data && data.peer, data && data.signal, data || {})
    }, {
      peer: 'string',
      signal: value => {
        if (value == null) return 'Missing required field: signal'
        return true
      },
      initiator: 'boolean?',
      meta: value => value == null || _.isObject(value),
    })
    const close = this.newk.route('rtc/close', async data => {
      return this.close(data && data.peer, data || {})
    }, {
      peer: 'string',
    })
    this.routes = [signal, close].filter(_.isFunction)
    this.routesBound = true
    return this
  }
  start() {
    return this.bindRoutes()
  }
  async stop() {
    for (const dispose of this.routes.splice(0))
      dispose()
    this.routesBound = false
    const results = await Promise.allSettled(
      [...this.peers.keys()].map(peer => this.close(peer)),
    )
    const failure = results.find(result => result.status === 'rejected')
    if (failure)
      throw failure.reason
    return this
  }
  getPeerOpts(peer, opts = {}) {
    return {
      initiator: !!opts.initiator,
      trickle: opts.trickle != null
        ? opts.trickle
        : this.opts.trickle,
      allowHalfOpen: opts.allowHalfOpen != null
        ? opts.allowHalfOpen
        : this.opts.allowHalfOpen,
      config: opts.config || this.opts.config,
      channelConfig: opts.channelConfig || this.opts.channelConfig,
      stream: opts.stream || this.opts.stream,
      streams: opts.streams || this.opts.streams,
      offerOptions: opts.offerOptions || this.opts.offerOptions,
      answerOptions: opts.answerOptions || this.opts.answerOptions,
      sdpTransform: opts.sdpTransform || this.opts.sdpTransform,
      wrtc: opts.wrtc || this.opts.wrtc,
      objectMode: opts.objectMode || this.opts.objectMode,
    }
  }
  createRecord(peer, opts = {}) {
    const record = {
      peer,
      initiator: !!opts.initiator,
      instance: null,
      connected: false,
      destroyed: false,
      lastSignalAt: 0,
      lastDataAt: 0,
      meta: _.isObject(opts.meta) ? { ...opts.meta } : {},
    }
    record.instance = this.createInstance(record, opts)
    this.peers.set(peer, record)
    return record
  }
  createPeer(peerOpts) {
    if (_.isFunction(this.opts.createPeer))
      return this.opts.createPeer(peerOpts)
    if (this.opts.Peer)
      return new this.opts.Peer(peerOpts)

    const Peer = globalPeerType()
    if (Peer)
      return new Peer(peerOpts)

    throw new Error(
      'WebRTC requires an injected peer implementation',
    )
  }
  createInstance(record, opts = {}) {
    const instance = this.createPeer(this.getPeerOpts(record.peer, {
      ...opts,
      initiator: record.initiator,
    }))
    instance.on('signal', signal => {
      record.lastSignalAt = Date.now()
      this.onSignal(record, signal).catch(err => {
        this.events.emit('rtc:error', record.peer, err, this)
      })
    })
    instance.on('connect', () => {
      record.connected = true
      record.destroyed = false
      this.events.emit('rtc:connect', record.peer, record, this)
    })
    instance.on('data', data => {
      record.lastDataAt = Date.now()
      this.events.emit('rtc:data', record.peer, data, record, this)
    })
    instance.on('close', () => {
      record.connected = false
      record.destroyed = true
      this.events.emit('rtc:close', record.peer, record, this)
    })
    instance.on('error', err => {
      this.events.emit('rtc:error', record.peer, err, record, this)
    })
    return instance
  }
  async onSignal(record, signal) {
    if (!this.newk) throw new Error('WebrtcService requires newk')
    await request(
      this.newk,
      record.peer,
      'rtc/signal',
      {
        peer: this.getSelfAddr(),
        signal,
        initiator: record.initiator,
        meta: record.meta || {},
      },
    )
    this.events.emit('rtc:signal', record.peer, signal, record, this)
    return true
  }
  getSelfAddr() {
    if (this.newk && this.newk.transport &&
      _.isFunction(this.newk.transport.getSelfAddr))
      return this.newk.transport.getSelfAddr()
    if (this.newk && this.newk.identity &&
      _.isFunction(this.newk.identity.getAddr))
      return this.newk.identity.getAddr()
    return null
  }
  has(peer) {
    return this.peers.has(peer)
  }
  get(peer) {
    return this.peers.get(peer) || null
  }
  list() {
    return Array.from(this.peers.values()).map(record => this.state(record.peer))
  }
  state(peer) {
    const record = this.get(peer)
    if (!record) return null
    return {
      peer: record.peer,
      initiator: record.initiator,
      connected: !!record.connected,
      destroyed: !!record.destroyed,
      lastSignalAt: record.lastSignalAt,
      lastDataAt: record.lastDataAt,
      meta: { ...(record.meta || {}) },
    }
  }
  ensure(peer, opts = {}) {
    let record = this.get(peer)
    if (record && record.instance && !record.instance.destroyed)
      return record
    record = this.createRecord(peer, opts)
    return record
  }
  async connect(peer, opts = {}) {
    if (!peer) throw new Error('WebrtcService.connect() requires peer')
    const record = this.ensure(peer, {
      ...opts,
      initiator: opts.initiator !== false,
    })
    this.events.emit('rtc:start', peer, record, this)
    return this.state(peer)
  }
  async signal(peer, signal, opts = {}) {
    if (!peer) throw new Error('WebrtcService.signal() requires peer')
    if (!signal) throw new Error('WebrtcService.signal() requires signal')
    const record = this.ensure(peer, {
      ...opts,
      initiator: false,
      meta: _.isObject(opts.meta) ? opts.meta : {},
    })
    record.lastSignalAt = Date.now()
    record.instance.signal(signal)
    this.events.emit('rtc:signal:in', peer, signal, record, this)
    return {
      ok: true,
      peer,
      connected: !!record.connected,
    }
  }
  async send(peer, data, opts = {}) {
    const record = this.get(peer)
    if (!record || !record.instance)
      throw new Error(`No WebRTC peer: ${peer}`)
    if (!record.connected)
      throw new Error(`WebRTC peer not connected: ${peer}`)
    record.instance.send(data)
    this.events.emit('rtc:send', peer, data, record, this)
    return true
  }
  async close(peer, opts = {}) {
    const record = this.get(peer)
    if (!record) return true
    if (opts.signalClose && this.newk) {
      try {
        await request(
          this.newk,
          peer,
          'rtc/close',
          {
            peer: this.getSelfAddr(),
          },
        )
      } catch (err) {}
    }
    this.peers.delete(peer)
    if (record.instance && !record.instance.destroyed)
      record.instance.destroy()
    this.events.emit('rtc:destroy', peer, this)
    return true
  }
}

module.exports = WebrtcService
