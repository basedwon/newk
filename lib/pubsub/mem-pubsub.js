// lib/pubsub/mem-pubsub.js
const { _ } = require('../utils')
const BasePubsub = require('./base-pubsub')

class MemPubsub extends BasePubsub {
  constructor(opts = {}) {
    super(opts)
    this.topics = opts.topics || this.constructor.getTopics(opts)
  }
  static getTopics(opts = {}) {
    const key = opts.registryKey || 'default'
    if (!this.registries) this.registries = {}
    if (!this.registries[key]) this.registries[key] = {}
    return this.registries[key]
  }
  async init(opts = {}) {
    await super.init(opts)
    if (opts.topics) this.topics = opts.topics
    if (!this.topics) this.topics = this.constructor.getTopics(this.opts)
    return this
  }
  getTopic(topic) {
    topic = String(topic)
    if (!this.topics[topic]) this.topics[topic] = {}
    return this.topics[topic]
  }
  async subscribe(topic, meta = {}, opts = {}) {
    const addr = this.getAddr()
    if (!addr) throw new Error('MemPubsub requires addr or identity')
    topic = String(topic)
    meta = _.isObject(meta) ? { ...meta } : {}
    this.getTopic(topic)[addr] = meta
    this.events.emit('subscribe', topic, addr, meta, opts, this)
    this.events.emit('change', 'subscribe', topic, addr, meta, this)
    return { topic, addr, meta }
  }
  async unsubscribe(topic, opts = {}) {
    const addr = this.getAddr()
    if (!addr) throw new Error('MemPubsub requires addr or identity')
    topic = String(topic)
    const subs = this.getTopic(topic)
    const existed = !!subs[addr]
    delete subs[addr]
    if (!_.size(subs)) delete this.topics[topic]
    this.events.emit('unsubscribe', topic, addr, existed, opts, this)
    this.events.emit('change', 'unsubscribe', topic, addr, null, this)
    return existed
  }
  async getSubscribers(topic, opts = {}) {
    topic = String(topic)
    const subs = this.getTopic(topic)
    const entries = Object.keys(subs).map(addr => ({
      addr,
      meta: _.isObject(subs[addr]) ? { ...subs[addr] } : {},
    }))
    this.events.emit('subscribers', topic, entries, opts, this)
    if (opts.withMeta === false) return entries.map(entry => entry.addr)
    return entries
  }
  async publish(topic, payload, opts = {}) {
    if (!this.transport) throw new Error('MemPubsub requires transport')
    const subs = await this.getSubscribers(topic, { withMeta: true })
    const from = this.getAddr()
    const out = []
    for (const sub of subs) {
      if (!opts.includeSelf && sub.addr === from) continue
      if (opts.awaitReply) {
        const result = await this.transport.send(sub.addr, payload, opts)
        out.push({ addr: sub.addr, meta: sub.meta, result })
        continue
      }
      await this.transport.cast(sub.addr, payload, opts)
      out.push({ addr: sub.addr, meta: sub.meta, result: true })
    }
    this.events.emit('publish', topic, out, opts, this)
    return out
  }
}

module.exports = MemPubsub
