// lib/utils.js
const _ = require('lodash')
const nacl = require('tweetnacl')
const sha256 = require('./sha256')
const {
  isBytes,
  toBytes,
  bytesToHex,
  bytesToBase64,
} = require('./bytes')

const log = console.log.bind(console)

class Events {
  constructor(opts = {}) {
    this.opts = opts
    this.listeners = new Map()
    this.maxListeners = _.isNumber(opts.maxListeners)
      ? opts.maxListeners
      : 10
  }
  setMaxListeners(value) {
    this.maxListeners = Number(value)
    return this
  }
  getMaxListeners() {
    return this.maxListeners
  }
  getListeners(name, create = false) {
    let list = this.listeners.get(name)
    if (!list && create) {
      list = []
      this.listeners.set(name, list)
    }
    return list || []
  }
  on(name, fn) {
    if (!_.isFunction(fn))
      return this
    this.getListeners(name, true).push(fn)
    return this
  }
  addListener(name, fn) {
    return this.on(name, fn)
  }
  once(name, fn) {
    if (!_.isFunction(fn))
      return this
    const wrapped = (...args) => {
      this.off(name, wrapped)
      fn(...args)
    }
    wrapped.listener = fn
    return this.on(name, wrapped)
  }
  off(name, fn) {
    const list = this.getListeners(name)
    if (!list.length)
      return this
    const next = list.filter(listener => {
      return listener !== fn &&
        listener.listener !== fn
    })
    if (next.length)
      this.listeners.set(name, next)
    else
      this.listeners.delete(name)
    return this
  }
  removeListener(name, fn) {
    return this.off(name, fn)
  }
  removeAllListeners(name) {
    if (name == null)
      this.listeners.clear()
    else
      this.listeners.delete(name)
    return this
  }
  listenerCount(name) {
    return this.getListeners(name).length
  }
  emit(name, ...args) {
    const list = [...this.getListeners(name)]
    for (const fn of list)
      fn(...args)
    return list.length > 0
  }
}

const Crypto = {
  hash(value) {
    const bytes = value == null
      ? new Uint8Array(0)
      : toBytes(value)
    return bytesToHex(sha256(bytes))
  },
  createSignKey(value) {
    let seed

    if (isBytes(value)) {
      seed = toBytes(value)
    } else {
      const text = String(value || '')
      const isHex = text.length === 64 &&
        /^[0-9a-f]+$/i.test(text)
      seed = isHex
        ? toBytes(text, 'hex')
        : sha256(text)
    }

    if (seed.byteLength !== 32)
      seed = sha256(seed)

    const pair = nacl.sign.keyPair.fromSeed(
      new Uint8Array(seed),
    )
    return {
      privateKey: bytesToBase64(pair.secretKey),
      publicKey: bytesToBase64(pair.publicKey),
    }
  },
}

function decode(value, encoding = 'base64') {
  return toBytes(String(value || ''), encoding)
}

function normalizeAction(action) {
  return String(
    _.isArray(action)
      ? action.join('/')
      : action,
  )
    .replace(/[\.\/]+/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function uniq(arr) {
  return _.uniq(arr)
}

function isBrowser() {
  return typeof window !== 'undefined' &&
    typeof document !== 'undefined'
}

function isBrowserHttps() {
  return isBrowser() &&
    window.location &&
    window.location.protocol === 'https:'
}

function makeDbName(opts = {}) {
  const name = opts.dbName || opts.name || 'newk'
  const env = toEnvKey(opts)
  return `${name}-${env}`
}

function encodePayload(data, encoder) {
  return encoder && _.isFunction(encoder.encode)
    ? encoder.encode(data)
    : data
}

function decodePayload(payload, encoder) {
  return encoder && _.isFunction(encoder.decode)
    ? encoder.decode(payload)
    : payload
}

function toEnvKey(opts = {}) {
  if (opts.envKey)
    return opts.envKey
  if (isBrowser()) {
    const proto = window.location &&
      window.location.protocol
      ? window.location.protocol.replace(':', '')
      : 'unknown'
    return `browser:${proto}`
  }
  return 'node:node'
}

function toArray(value) {
  if (value == null)
    return []
  return _.isArray(value) ? value : [value]
}

function getAddr(value) {
  if (_.isObject(value))
    return value.addr || null
  return value || null
}

module.exports = {
  _,
  log,
  Events,
  Crypto,
  decode,
  normalizeAction,
  sleep,
  uniq,
  isBrowser,
  isBrowserHttps,
  makeDbName,
  encodePayload,
  decodePayload,
  toEnvKey,
  toArray,
  getAddr,
}
