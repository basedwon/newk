// lib/transfer/content-identity.js

const { Crypto } = require('../utils')
const { toBytes } = require('../bytes')

const CONTENT_PREFIX = 'newk:sha256:'

function normalizeHash(value) {
  const hash = String(value || '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hash))
    throw new TypeError('Content hash must be 32-byte SHA-256 hex')
  return hash
}

function normalizeSize(value) {
  const size = Number(value)
  if (!Number.isSafeInteger(size) || size < 0)
    throw new TypeError('Content size must be a safe integer')
  return size
}

function normalizeInfoHash(value, length, name) {
  if (value == null || value === '')
    return null
  const hash = String(value).toLowerCase()
  const re = new RegExp(`^[0-9a-f]{${length}}$`)
  if (!re.test(hash)) {
    throw new TypeError(
      `${name} must be ${length / 2}-byte hex`,
    )
  }
  return hash
}

function normalizeTorrent(value = {}) {
  if (!value || typeof value !== 'object')
    return null

  const infoHash = normalizeInfoHash(
    value.infoHash,
    40,
    'Torrent v1 infoHash',
  )
  const infoHashV2 = normalizeInfoHash(
    value.infoHashV2,
    64,
    'Torrent v2 infoHash',
  )
  const magnetURI = value.magnetURI == null
    ? null
    : String(value.magnetURI)

  if (!infoHash && !infoHashV2 && !magnetURI)
    return null

  return {
    infoHash,
    infoHashV2,
    magnetURI,
  }
}

class ContentIdentity {
  constructor(value = {}) {
    this.algorithm = 'sha256'
    this.hash = normalizeHash(value.hash)
    this.size = normalizeSize(value.size)
    this.torrent = normalizeTorrent(value.torrent)
  }
  static fromBytes(value, opts = {}) {
    const bytes = toBytes(value)
    return new ContentIdentity({
      hash: Crypto.hash(bytes),
      size: bytes.byteLength,
      torrent: opts.torrent,
    })
  }
  static parse(value, opts = {}) {
    const text = String(value || '')
    if (!text.startsWith(CONTENT_PREFIX))
      throw new TypeError('Invalid Newk content identity')
    const tail = text.slice(CONTENT_PREFIX.length)
    const split = tail.lastIndexOf(':')
    if (split <= 0)
      throw new TypeError('Invalid Newk content identity')
    return new ContentIdentity({
      hash: tail.slice(0, split),
      size: tail.slice(split + 1),
      torrent: opts.torrent,
    })
  }
  get id() {
    return `${CONTENT_PREFIX}${this.hash}:${this.size}`
  }
  matches(value) {
    const bytes = toBytes(value)
    return bytes.byteLength === this.size &&
      Crypto.hash(bytes) === this.hash
  }
  assertMatches(value) {
    if (!this.matches(value))
      throw new Error('Content identity mismatch')
    return true
  }
  withTorrent(value = {}) {
    return new ContentIdentity({
      hash: this.hash,
      size: this.size,
      torrent: value,
    })
  }
  toJSON() {
    return {
      id: this.id,
      algorithm: this.algorithm,
      hash: this.hash,
      size: this.size,
      torrent: this.torrent
        ? { ...this.torrent }
        : null,
    }
  }
}

module.exports = ContentIdentity
module.exports.ContentIdentity = ContentIdentity
module.exports.CONTENT_PREFIX = CONTENT_PREFIX
module.exports.normalizeTorrent = normalizeTorrent
