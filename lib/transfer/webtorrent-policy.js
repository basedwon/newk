// lib/transfer/webtorrent-policy.js

const DISCOVERY = Object.freeze({
  PRIVATE: 'private',
  PUBLIC: 'public',
})

const TRACKER_PROTOCOLS = new Set([
  'ws:',
  'wss:',
  'http:',
  'https:',
  'udp:',
])

function normalizePositiveInt(value, name, fallback = null) {
  if (value == null)
    return fallback
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0)
    throw new TypeError(`${name} must be a non-negative safe integer`)
  return number
}

function normalizeTracker(value) {
  const text = String(value || '').trim()
  if (!text)
    throw new TypeError('WebTorrent tracker URL is required')
  let url
  try {
    url = new URL(text)
  } catch (err) {
    throw new TypeError('Invalid WebTorrent tracker URL')
  }
  if (!TRACKER_PROTOCOLS.has(url.protocol)) {
    throw new TypeError(
      `Unsupported WebTorrent tracker protocol: ${url.protocol}`,
    )
  }
  if (url.username || url.password) {
    throw new TypeError(
      'WebTorrent tracker credentials are not allowed in policy',
    )
  }
  return url.toString()
}

function normalizeTrackers(value) {
  const list = value == null
    ? []
    : Array.isArray(value)
      ? value
      : [value]
  return [...new Set(list.map(normalizeTracker))]
}

function normalizePeerList(value) {
  if (value == null)
    return null
  const list = Array.isArray(value)
    ? value
    : [value]
  return new Set(
    list.map(peer => String(peer || '').trim())
      .filter(Boolean),
  )
}

function assertSafePath(value, name = 'Transfer path') {
  const path = String(value || '')
  if (!path || path.includes('\0'))
    throw new Error(`${name} is invalid`)
  if (/^[\\/]/.test(path) || /^[a-zA-Z]:[\\/]/.test(path))
    throw new Error(`${name} must be relative`)
  const parts = path.replace(/\\/g, '/').split('/')
  if (parts.some(part => !part || part === '.' || part === '..'))
    throw new Error(`${name} contains unsafe traversal`)
  return path
}

function torrentId(value = {}) {
  return value.infoHash || value.infoHashV2 || null
}

function compactTorrent(value = {}) {
  const files = Array.isArray(value.files)
    ? value.files.map(file => ({
        path: file.path || file.name || null,
        size: Number(file.size || file.length || 0),
      }))
    : []
  return {
    infoHash: value.infoHash || null,
    infoHashV2: value.infoHashV2 || null,
    length: Number(value.length || 0),
    files,
  }
}

class WebTorrentPolicy {
  constructor(opts = {}) {
    this.opts = opts
    this.mode = opts.mode || DISCOVERY.PRIVATE
    if (!Object.values(DISCOVERY).includes(this.mode)) {
      throw new Error(
        `Unknown WebTorrent discovery mode: ${this.mode}`,
      )
    }
    this.announce = normalizeTrackers(
      opts.announce || opts.trackers,
    )
    this.useDefaultTrackers =
      opts.useDefaultTrackers === true
    this.maxBytes = normalizePositiveInt(
      opts.maxBytes,
      'WebTorrent maxBytes',
      null,
    )
    this.maxFiles = normalizePositiveInt(
      opts.maxFiles,
      'WebTorrent maxFiles',
      1,
    )
    if (this.maxFiles === 0)
      throw new TypeError('WebTorrent maxFiles must be greater than zero')
    this.metadataTimeoutMs = normalizePositiveInt(
      opts.metadataTimeoutMs,
      'WebTorrent metadataTimeoutMs',
      30000,
    )
    this.transferTimeoutMs = normalizePositiveInt(
      opts.transferTimeoutMs,
      'WebTorrent transferTimeoutMs',
      0,
    )
    this.keepSeeding = opts.keepSeeding === true
    this.keepSharing = opts.keepSharing === true
    this.allowedPeers = normalizePeerList(opts.allowedPeers)
    this.allowPeer = typeof opts.allowPeer === 'function'
      ? opts.allowPeer
      : null
  }
  torrentOptions(opts = {}) {
    const out = {
      ...opts,
      private: this.mode !== DISCOVERY.PUBLIC,
    }
    if (!this.useDefaultTrackers || this.announce.length)
      out.announce = [...this.announce]
    return out
  }
  offerSnapshot(value = {}) {
    const out = compactTorrent(value)
    if (!torrentId(out))
      throw new Error('WebTorrent offer requires an info hash')
    return out
  }
  assertOffer(content = {}, torrent = {}, path = null) {
    const id = torrentId(torrent)
    if (!id)
      throw new Error('WebTorrent offer missing trusted torrent id')
    if (path != null)
      assertSafePath(path)

    const size = Number(content.size)
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error('WebTorrent offer has invalid content size')
    if (this.maxBytes != null && size > this.maxBytes)
      throw new Error('WebTorrent offer exceeds local size policy')

    const length = Number(torrent.length)
    if (!Number.isSafeInteger(length) || length < 0)
      throw new Error('WebTorrent offer has invalid torrent length')
    if (length !== size)
      throw new Error('WebTorrent offer length does not match content')

    const files = Array.isArray(torrent.files)
      ? torrent.files
      : []
    if (!files.length)
      throw new Error('WebTorrent offer has no files')
    if (files.length > this.maxFiles)
      throw new Error('WebTorrent offer exceeds local file-count policy')

    let total = 0
    for (const file of files) {
      assertSafePath(
        file.path || file.name,
        'Torrent file path',
      )
      const fileSize = Number(file.size || file.length || 0)
      if (!Number.isSafeInteger(fileSize) || fileSize < 0)
        throw new Error('WebTorrent offer has invalid file size')
      total += fileSize
    }
    if (total !== size)
      throw new Error('WebTorrent file sizes do not match content')

    const bound = content.torrent || {}
    for (const key of ['infoHash', 'infoHashV2']) {
      if (bound[key] && torrent[key] && bound[key] !== torrent[key]) {
        throw new Error(
          `WebTorrent offer ${key} does not match content binding`,
        )
      }
    }
    return true
  }
  async assertPeer(peer, context = {}) {
    const value = String(peer || '').trim()
    if (!value)
      throw new Error('WebTorrent transfer missing authenticated peer')
    if (this.allowedPeers && !this.allowedPeers.has(value))
      throw new Error('WebTorrent peer is not allowed by local policy')
    if (this.allowPeer &&
        await this.allowPeer(value, context) !== true) {
      throw new Error('WebTorrent peer rejected by local policy')
    }
    return value
  }
  async withTimeout(value, label, timeoutMs) {
    const ms = timeoutMs == null
      ? this.transferTimeoutMs
      : Number(timeoutMs)
    if (!ms)
      return value

    let timer = null
    try {
      return await Promise.race([
        Promise.resolve(value),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`${label} timed out after ${ms}ms`))
          }, ms)
        }),
      ])
    } finally {
      if (timer)
        clearTimeout(timer)
    }
  }
  status() {
    return {
      mode: this.mode,
      private: this.mode !== DISCOVERY.PUBLIC,
      trackerCount: this.announce.length,
      useDefaultTrackers: this.useDefaultTrackers,
      maxBytes: this.maxBytes,
      maxFiles: this.maxFiles,
      metadataTimeoutMs: this.metadataTimeoutMs,
      transferTimeoutMs: this.transferTimeoutMs,
      keepSeeding: this.keepSeeding,
      keepSharing: this.keepSharing,
      peerRestricted: !!(
        this.allowedPeers ||
        this.allowPeer
      ),
    }
  }
}

module.exports = WebTorrentPolicy
module.exports.WebTorrentPolicy = WebTorrentPolicy
module.exports.DISCOVERY = DISCOVERY
module.exports.normalizeTrackers = normalizeTrackers
module.exports.assertSafePath = assertSafePath
module.exports.torrentId = torrentId
module.exports.compactTorrent = compactTorrent
