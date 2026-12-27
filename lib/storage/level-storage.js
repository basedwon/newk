// lib/storage/level-storage.js

const { _ } = require('../utils')
const BaseStorage = require('./base-storage')

class LevelStorage extends BaseStorage {
  constructor(opts = {}) {
    super(opts)
    this.db = opts.db || null
    this.rootDb = opts.rootDb || null
    this.dbName = opts.dbName || '.newk'
    this.prefix = opts.prefix || ''
    this.ownsRootDb = false
  }
  async init(opts = {}) {
    const autoStart = opts.autoStart !== false
    await super.init({
      ...opts,
      autoStart: false,
    })
    if (opts.db) this.db = opts.db
    if (opts.rootDb) this.rootDb = opts.rootDb
    if (opts.dbName) this.dbName = opts.dbName
    if (opts.prefix != null) this.prefix = opts.prefix
    if (autoStart)
      await this.start()
    return this
  }
  async start() {
    if (this.root && this.root !== this) {
      await this.root.start()
      const rootDb = this.root.rootDb || this.root.db
      if (rootDb !== this.rootDb) {
        this.rootDb = rootDb
        this.db = null
        this.started = false
      }
    }
    if (this.started) return this
    if (!this.rootDb && !this.db) {
      const LevelDB = require('./level-db')
      if (typeof LevelDB !== 'function')
        throw new Error('Supply a caller-owned Levelplane db in browser')
      this.rootDb = new LevelDB({
        name: this.dbName,
        prefix: this.prefix,
      })
      this.ownsRootDb = true
    }
    if (!this.db) {
      this.db = this.name
        ? this.rootDb.sub(this.name.split(':'))
        : this.rootDb
    }
    if (_.isFunction(this.db.isReady))
      await this.db.isReady()
    this.started = true
    this.events.emit('storage:start', this)
    return this
  }
  async stop() {
    if (!this.started) return this
    this.started = false
    if (this.ownsRootDb && this.rootDb && _.isFunction(this.rootDb.close)) {
      await this.rootDb.close()
      this.rootDb = null
      this.db = null
    }
    this.events.emit('storage:stop', this)
    return this
  }
  async get(key) {
    await this.start()
    const value = await this.db.get(String(key))
    this.events.emit('get', key, value, this)
    return value
  }
  async put(key, value) {
    await this.start()
    await this.db.put(String(key), value)
    this.events.emit('put', key, value, this)
    this.events.emit('change', 'put', key, value, this)
    return value
  }
  async del(key) {
    await this.start()
    await this.db.del(String(key))
    this.events.emit('del', key, this)
    this.events.emit('change', 'del', key, null, this)
    return true
  }
  sub(name, opts = {}) {
    return new this.constructor({
      ...this.opts,
      ...opts,
      name: this.name ? `${this.name}:${name}` : name,
      root: this.root || this,
      // A child must derive its DB from the root, never inherit opts.db.
      db: null,
      rootDb: this.rootDb || this.db || null,
      dbName: this.dbName,
      prefix: this.prefix,
      events: opts.events || this.events,
    })
  }
  async list(opts = {}) {
    await this.start()
    const raw = await this.db.entries(opts)
    const entries = raw.map(pair => Array.isArray(pair)
      ? { key: pair[0], value: pair[1] }
      : pair)
    this.events.emit('list', opts, entries, this)
    if (opts.values === false)
      return entries.map(entry => entry.key)
    return entries
  }
}

module.exports = LevelStorage
