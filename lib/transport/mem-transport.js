// lib/transport/mem-transport.js
const { _ } = require('../utils')
const BaseTransport = require('./base-transport')

class MemTransport extends BaseTransport {
  constructor(opts = {}) {
    super(opts)
    this.registry = opts.registry || this.constructor.getRegistry(opts)
  }
  static getRegistry(opts = {}) {
    const key = opts.registryKey || 'default'
    if (!this.registries) this.registries = {}
    if (!this.registries[key]) this.registries[key] = new Map()
    return this.registries[key]
  }
  async init(opts = {}) {
    await super.init(opts)
    if (opts.registry) this.registry = opts.registry
    if (!this.registry) this.registry = this.constructor.getRegistry(this.opts)
    if (this.opts.autoStart !== false)
      await this.start()
    return this
  }
  getSelfAddr() {
    if (this.addr) return this.addr
    if (this.identity && _.isFunction(this.identity.getAddr))
      return this.identity.getAddr()
    return null
  }
  hasPeer(addr) {
    return this.registry.has(this.getAddr(addr))
  }
  getPeer(addr) {
    return this.registry.get(this.getAddr(addr)) || null
  }
  async start() {
    if (this.connected) return this
    this.addr = this.getSelfAddr()
    if (!this.addr) throw new Error('MemTransport requires addr or identity')
    this.registry.set(this.addr, this)
    this.connected = true
    this.events.emit('transport:start', this)
    this.events.emit('connect', this.addr, this)
    return this
  }
  async stop() {
    if (!this.connected) return this
    this.registry.delete(this.addr)
    this.connected = false
    this.events.emit('transport:stop', this)
    this.events.emit('disconnect', this.addr, this)
    return this
  }
  async cast(to, payload, opts = {}) {
    await this.start()
    const peer = this.getPeer(to)
    if (!peer) throw new Error(`Peer not found: ${this.getAddr(to)}`)
    this.events.emit('send', this.getAddr(to), payload, opts, this)
    await peer.receive({
      src: this.addr,
      dst: peer.addr,
      payload,
      noReply: true,
      meta: _.isObject(opts.meta) ? opts.meta : {},
    })
    return true
  }
  async send(to, payload, opts = {}) {
    await this.start()
    const peer = this.getPeer(to)
    if (!peer) throw new Error(`Peer not found: ${this.getAddr(to)}`)
    this.events.emit('send', this.getAddr(to), payload, opts, this)
    return peer.receive({
      src: this.addr,
      dst: peer.addr,
      payload,
      meta: _.isObject(opts.meta) ? opts.meta : {},
    })
  }
  async receive(msg = {}) {
    this.events.emit('message', msg, this)
    if (!this.router || !_.isFunction(this.router.handleMessage))
      throw new Error('MemTransport requires router.handleMessage()')
    const ctx = {
      transport: this,
      src: msg.src,
      dst: msg.dst || this.addr,
      meta: msg.meta || {},
    }
    const result = await this.router.handleMessage(msg, ctx)
    this.events.emit('receive', msg, result, this)
    return result
  }
}

module.exports = MemTransport
