// lib/storage/mem-storage.js
const { _ } = require('../utils')
const BaseStorage = require('./base-storage')

class MemStorage extends BaseStorage {
  constructor(opts = {}) {
    super(opts)
    this.data = opts.data || new Map()
  }
  async get(key) {
    key = this.keyOf(key)
    const value = this.data.has(key) ? this.data.get(key) : null
    this.events.emit('get', key, value, this)
    return value
  }
  async put(key, value) {
    key = this.keyOf(key)
    this.data.set(key, value)
    this.events.emit('put', key, value, this)
    this.events.emit('change', 'put', key, value, this)
    return value
  }
  async del(key) {
    key = this.keyOf(key)
    const existed = this.data.has(key)
    this.data.delete(key)
    this.events.emit('del', key, existed, this)
    this.events.emit('change', 'del', key, null, this)
    return existed
  }
  sub(name, opts = {}) {
    return new this.constructor({
      ...this.opts,
      ...opts,
      name: this.name ? `${this.name}:${name}` : name,
      root: this.root || this,
      data: this.data,
      events: opts.events || this.events,
    })
  }
  async list(opts = {}) {
    const prefix = this.name ? `${this.name}:` : ''
    const entries = []
    for (const [key, value] of this.data.entries()) {
      if (prefix && !key.startsWith(prefix)) continue
      const shortKey = prefix ? key.slice(prefix.length) : key
      if (!opts.deep && shortKey.includes(':')) continue
      entries.push({ key: shortKey, value })
    }
    this.events.emit('list', opts, entries, this)
    if (opts.values === false) return entries.map(entry => entry.key)
    return entries
  }
}

module.exports = MemStorage