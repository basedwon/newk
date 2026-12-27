// lib/pubsub/base-pubsub.js
const { _, Events, sleep } = require('../utils')

class BasePubsub {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.identity = opts.identity || null
    this.store = opts.store || null
    this.transport = opts.transport || null
    this.started = false
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.identity) this.identity = opts.identity
    if (opts.store) this.store = opts.store
    if (opts.transport) this.transport = opts.transport
    if (this.opts.autoStart !== false)
      await this.start()
    return this
  }
  async start() {
    if (this.started) return this
    this.started = true
    this.events.emit('pubsub:start', this)
    return this
  }
  async stop() {
    if (!this.started) return this
    this.started = false
    this.events.emit('pubsub:stop', this)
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
  getAddr() {
    if (this.transport && _.isFunction(this.transport.getSelfAddr))
      return this.transport.getSelfAddr()
    if (this.transport && this.transport.addr)
      return this.transport.addr
    if (this.identity && _.isFunction(this.identity.getAddr))
      return this.identity.getAddr()
    return null
  }
  async subscribe(topic, meta = {}, opts = {}) {
    throw new Error('subscribe() not implemented')
  }
  async unsubscribe(topic, opts = {}) {
    throw new Error('unsubscribe() not implemented')
  }
  async getSubscribers(topic, opts = {}) {
    throw new Error('getSubscribers() not implemented')
  }
  async publish(topic, payload, opts = {}) {
    throw new Error('publish() not implemented')
  }
  // Rendezvous: poll getSubscribers until at least `min` peers appear. Adapters
  // with a native implementation (NknPubsub) override this; the default works
  // for any adapter that implements getSubscribers.
  async waitForSubscribers(topic, opts = {}) {
    const min = opts.min || 1
    const interval = opts.interval || 1000
    const timeout = opts.timeout || 0
    const startedAt = Date.now()
    for (;;) {
      const subs = await this.getSubscribers(topic, opts)
      const list = _.isArray(subs) ? subs : []
      if (list.length >= min) {
        this.events.emit('rendezvous', topic, list, this)
        return list
      }
      if (timeout && Date.now() - startedAt >= timeout)
        throw new Error(`rendezvous timeout for ${topic}`)
      await (_.isFunction(opts.sleep) ? opts.sleep(interval) : sleep(interval))
    }
  }
}

module.exports = BasePubsub