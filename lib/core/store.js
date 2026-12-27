// lib/core/store.js
const { _, Events } = require('../utils')
const MemStorage = require('../storage/mem-storage')

class Store {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.adapter = opts.adapter || null
    this.name = opts.name || null
    this.started = false
    this.scoped = false
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    this.name = this.opts.name || this.name || null
    this.adapter = await this.createAdapter(this.opts)
    if (this.opts.autoStart !== false)
      await this.start()
    return this
  }
  async createAdapter(opts = {}) {
    let { adapter } = opts
    if (!adapter) adapter = MemStorage
    if (_.isFunction(adapter)) adapter = new adapter(opts)
    if (!adapter) throw new Error('Store adapter required')
    return adapter
  }
  async start() {
    if (!this.adapter) this.adapter = await this.createAdapter(this.opts)
    if (this.started) return this
    if (!this.scoped && _.isFunction(this.adapter.init)) {
      await this.adapter.init({
        ...this.opts,
        autoStart: false,
      })
    }
    if (_.isFunction(this.adapter.start))
      await this.adapter.start()
    this.started = true
    this.events.emit('store:start', this)
    return this
  }
  async stop() {
    if (!this.adapter || !this.started) return this
    if (_.isFunction(this.adapter.stop)) await this.adapter.stop()
    this.started = false
    this.events.emit('store:stop', this)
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
  async get(key) {
    await this.start()
    const value = await this.adapter.get(key)
    this.events.emit('get', key, value, this)
    return value
  }
  async put(key, value) {
    await this.start()
    const out = await this.adapter.put(key, value)
    this.events.emit('put', key, value, this)
    this.events.emit('change', 'put', key, value, this)
    return out
  }
  async del(key) {
    await this.start()
    const out = await this.adapter.del(key)
    this.events.emit('del', key, this)
    this.events.emit('change', 'del', key, null, this)
    return out
  }
  sub(name, opts = {}) {
    if (!this.adapter) throw new Error('Store not initialized')
    if (!_.isFunction(this.adapter.sub))
      throw new Error('Store adapter does not support sub()')
    const child = new this.constructor({
      ...this.opts,
      ...opts,
      name,
      events: opts.events || this.events,
      adapter: this.adapter.sub(name, opts),
    })
    // sub() already returned a fully scoped adapter. Re-initializing it
    // with the facade options can reset its path or caller-owned DB.
    child.scoped = true
    return child
  }
  async list(opts = {}) {
    await this.start()
    if (!_.isFunction(this.adapter.list)) return []
    const out = await this.adapter.list(opts)
    this.events.emit('list', opts, out, this)
    return out
  }
  async load(key, fallback = null) {
    const value = await this.get(key)
    return value == null ? fallback : value
  }
  async save(key, value) {
    await this.put(key, value)
    return value
  }
}

module.exports = Store
