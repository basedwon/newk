// lib/core/identity.js
const { _, Crypto, decode } = require('../utils')
const {
  bytesToHex,
  hexToBytes,
} = require('../bytes')

class Identity {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || null
    this.id = null
    this.brain = null
    this.seed = null
    this.key = null
    this.pubk = null
    this.addr = null
    this.meta = {}
  }
  async init(opts = {}) {
    opts = { ...this.opts, ...opts }
    const {
      id,
      identifier,
      brain,
      seed,
      key,
      pubk,
      addr,
      meta,
    } = opts
    this.opts = opts
    this.id = identifier || id || null
    this.brain = brain || null
    this.meta = _.isObject(meta)
      ? { ...meta }
      : {}
    this.key = key || null
    this.seed = seed || null
    this.pubk = pubk || null
    this.addr = addr || null
    const source = this.brain ||
      this.seed ||
      this.id ||
      'newk'
    if (!this.key && source)
      this.key = Crypto.createSignKey(source)
    if (!this.seed && this.key)
      this.seed = this.getSeedFromKey(this.key)
    if (!this.key && this.seed)
      this.key = this.createKeyFromSeed(this.seed)
    if (!this.pubk && this.key)
      this.pubk = this.key.publicKey
    if (!this.addr)
      this.addr = this.createAddr()
    return this
  }
  createKeyFromSeed(seed = this.seed) {
    if (!seed)
      return null
    return Crypto.createSignKey(
      this.toSeedBuffer(seed),
    )
  }
  getSeedFromKey(key = this.key) {
    if (!key || !key.privateKey)
      return null
    return bytesToHex(
      decode(key.privateKey).slice(0, 32),
    )
  }
  toSeedBuffer(seed = this.seed) {
    if (!seed)
      return null
    if (seed instanceof Uint8Array)
      return seed
    return hexToBytes(String(seed))
  }
  getPublicKey(key = this.key) {
    if (!key || !key.publicKey)
      return null
    return key.publicKey
  }
  getPublicHex(key = this.key) {
    const pubk = this.getPublicKey(key)
    if (!pubk)
      return null
    return bytesToHex(decode(pubk))
  }
  createAddr() {
    const hex = this.getPublicHex()
    if (!hex)
      return null
    return this.id
      ? `${this.id}.${hex}`
      : hex
  }
  getAddr() {
    return this.addr || this.createAddr()
  }
  setId(id) {
    this.id = id || null
    this.addr = this.createAddr()
    return this
  }
  clone(overrides = {}) {
    return new this.constructor({
      ...this.toJSON(),
      ...overrides,
    })
  }
  toJSON() {
    return {
      id: this.id,
      brain: this.brain,
      seed: this.seed,
      key: this.key,
      pubk: this.pubk,
      addr: this.getAddr(),
      meta: { ...this.meta },
    }
  }
}

module.exports = Identity
