// lib/transport/base-transport.js
const { _, Events, getAddr } = require('../utils')

class BaseTransport {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.identity = opts.identity || null
    this.store = opts.store || null
    this.router = opts.router || null
    this.connected = false
    this.addr = opts.addr || null
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.identity) this.identity = opts.identity
    if (opts.store) this.store = opts.store
    if (opts.router) this.router = opts.router
    if (opts.addr) this.addr = opts.addr
    if (!this.addr && this.identity && _.isFunction(this.identity.getAddr))
      this.addr = this.identity.getAddr()
    return this
  }
  async start() {
    return this
  }
  async stop() {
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
  isReady() {
    return !!this.connected
  }
  getAddr(addr) {
    return getAddr(addr)
  }
  async reconnect() {
    await this.stop()
    return this.start()
  }
  async send(to, payload, opts = {}) {
    throw new Error('send() not implemented')
  }
  async cast(to, payload, opts = {}) {
    throw new Error('cast() not implemented')
  }
}

module.exports = BaseTransport
