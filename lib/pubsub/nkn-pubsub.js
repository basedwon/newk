// lib/pubsub/nkn-pubsub.js
const { _, Events } = require('../utils')
const BasePubsub = require('./base-pubsub')
const NknPubsubRuntime = require('../nkn/pubsub')

class NknPubsub extends BasePubsub {
  constructor(opts = {}) {
    super(opts)
    this.runtime = opts.runtime || null
    this.wallet = opts.wallet || null
  }
  extendOpts(opts = {}, extra = {}) {
    return {
      ...this.opts,
      ...opts,
      events: this.events,
      identity: this.identity,
      store: this.store,
      transport: this.transport,
      wallet: this.wallet,
      ...extra,
    }
  }
  async initRuntime(opts = {}) {
    const xopts = this.extendOpts(opts)
    let runtime = this.runtime

    if (runtime instanceof NknPubsubRuntime) {
      await runtime.init(xopts)
      this.wallet = runtime.wallet || this.wallet
      return runtime
    }
    if (runtime && _.isFunction(runtime.init)) {
      await runtime.init(xopts)
      this.wallet = runtime.wallet || this.wallet
      return runtime
    }

    runtime = new NknPubsubRuntime(xopts)
    await runtime.init(xopts)
    this.runtime = runtime
    this.wallet = runtime.wallet || this.wallet
    return runtime
  }
  async init(opts = {}) {
    await super.init(opts)
    if (opts.runtime) this.runtime = opts.runtime
    if (opts.wallet) this.wallet = opts.wallet
    await this.initRuntime(opts)
    return this
  }
  async start() {
    await super.start()
    if (!this.runtime)
      await this.initRuntime(this.opts)
    await this.runtime.start()
    this.wallet = this.runtime.wallet || this.wallet
    return this
  }
  async stop() {
    if (this.runtime && _.isFunction(this.runtime.stop))
      await this.runtime.stop()
    await super.stop()
    return this
  }
  async subscribe(topic, meta = {}, opts = {}) {
    await this.start()
    const result = await this.runtime.subscribe(topic, meta, opts)
    this.wallet = this.runtime.wallet || this.wallet
    return result
  }
  async unsubscribe(topic, opts = {}) {
    await this.start()
    return this.runtime.unsubscribe(topic, opts)
  }
  async getSubscribers(topic, opts = {}) {
    await this.start()
    return this.runtime.getSubscribers(topic, opts)
  }
  async waitForSubscribers(topic, opts = {}) {
    await this.start()
    return this.runtime.waitForSubscribers(topic, opts)
  }
  async getSubscription(topic, addr, opts = {}) {
    await this.start()
    return this.runtime.getSubscription(topic, addr, opts)
  }
  async getSubscriptionExpiry(topic, addr, opts = {}) {
    await this.start()
    return this.runtime.getSubscriptionExpiry(topic, addr, opts)
  }
  async publish(topic, payload, opts = {}) {
    await this.start()
    if (!this.transport || !_.isFunction(this.transport.send))
      throw new Error('NknPubsub requires transport')

    const subs = await this.getSubscribers(topic, {
      ...opts,
      withMeta: true,
    })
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

module.exports = NknPubsub
