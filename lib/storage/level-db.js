// lib/storage/level-db.js
const path = require('path')
const { _, log } = require('../utils')

class LevelDB {
  static NAME = 'db'
  static PREFIX = '.data'
  constructor(opts = {}) {
    if (_.isString(opts)) opts = { path: opts }
    if (opts.lp) {
      this.opts = opts.opts || {}
      this.dirPath = opts.dirPath || ''
      this.path = opts.path || []
      this.lp = opts.lp
      return
    }
    opts = _.defaults(opts, {
      path: '.',
      prefix: this.constructor.PREFIX,
      name: this.constructor.NAME,
      keyEncoding: 'utf8',
      valueEncoding: 'json',
    })
    const dirPath = path.resolve(opts.path, opts.prefix, opts.name)
    this.opts = opts
    this.dirPath = dirPath
    this.path = []
    let Levelplane
    try { Levelplane = require('levelplane') } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND') throw err
      throw new Error('Install levelplane to use owned LevelStorage', {
        cause: err,
      })
    }
    this.lp = new Levelplane({
      location: dirPath,
      keyEncoding: opts.keyEncoding,
      valueEncoding: opts.valueEncoding,
    })
  }
  static async init(opts = {}) {
    if (_.isString(opts)) opts = { path: opts }
    const reset = !!opts.reset
    const db = new this(_.omit(opts, ['reset']))
    if (reset) await db.clear()
    return db
  }
  get client() {
    return this.lp
  }
  async isReady() {
    await this.lp.isReady()
    return this
  }
  sub(...parts) {
    parts = _.flatten(parts).filter(Boolean)
    if (!parts.length) return this
    return new this.constructor({
      lp: this.lp.sub(parts),
      opts: this.opts,
      dirPath: this.dirPath,
      path: this.path.concat(parts),
    })
  }
  async get(key, opts = {}) {
    return this.lp.get(key, opts)
  }
  async put(key, value, opts = {}) {
    await this.lp.put(key, value, opts)
    return value
  }
  async del(key, opts = {}) {
    await this.lp.del(key, opts)
    return true
  }
  async has(key, opts = {}) {
    return !_.isNil(await this.get(key, opts))
  }
  async clear(opts = {}) {
    await this.lp.clear(opts)
    return this
  }
  async close() {
    await this.lp.close()
    return this
  }
  async entries(opts = {}) {
    return this.lp.entries(opts)
  }
  async keys(opts = {}) {
    return this.lp.keys(opts)
  }
  async values(opts = {}) {
    return this.lp.values(opts)
  }
  iterator(opts = {}) {
    return this.lp.iterator(opts)
  }
  keyIterator(opts = {}) {
    return this.lp.keyIterator(opts)
  }
  valueIterator(opts = {}) {
    return this.lp.valueIterator(opts)
  }
  async first(opts = {}) {
    return this.lp.first(opts)
  }
  async list(opts = {}) {
    log(this.toString())
    for (const [key, value] of await this.entries(opts)) {
      log({ key, value })
    }
  }
  toString() {
    const suffix = this.path.length ? ':' + this.path.join('/') : ''
    return `[LevelDB${suffix}]`
  }
}

module.exports = LevelDB
