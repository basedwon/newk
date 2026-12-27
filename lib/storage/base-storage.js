// lib/storage/base-storage.js
const { _, Events } = require('../utils')

class BaseStorage {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.name = opts.name || null
    this.root = opts.root || null
    this.started = false
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    this.name = this.opts.name || this.name || null
    this.root = this.opts.root || this.root || this
    if (this.opts.autoStart !== false)
      await this.start()
    return this
  }
  async start() {
    if (this.started) return this
    this.started = true
    this.events.emit('storage:start', this)
    return this
  }
  async stop() {
    if (!this.started) return this
    this.started = false
    this.events.emit('storage:stop', this)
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
  keyOf(key) {
    key = String(key)
    return this.name ? `${this.name}:${key}` : key
  }
  sub(name, opts = {}) {
    return new this.constructor({
      ...this.opts,
      ...opts,
      name: this.name ? `${this.name}:${name}` : name,
      root: this.root || this,
      events: opts.events || this.events,
    })
  }
}

module.exports = BaseStorage