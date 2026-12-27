// lib/transfer/persistence.js

const { Events } = require('../utils')

const STATE = Object.freeze({
  PARTIAL: 'partial',
  DOWNLOADED: 'downloaded',
  COMPLETE: 'complete',
})

function recordKey(contentId, prefix = 'transfer-resume:') {
  if (!contentId)
    throw new Error('Transfer persistence requires content id')
  return `${prefix}${encodeURIComponent(contentId)}`
}

function bitfieldSnapshot(torrent) {
  const bitfield = torrent && torrent.bitfield
  const buffer = bitfield && bitfield.buffer
  if (!buffer)
    return null
  return Array.from(new Uint8Array(buffer))
}

function torrentProgress(torrent) {
  if (!torrent)
    return {
      downloaded: 0,
      length: 0,
      progress: 0,
    }
  return {
    downloaded: Number(torrent.downloaded || 0),
    length: Number(torrent.length || 0),
    progress: Number(torrent.progress || 0),
  }
}

class TransferPersistence {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.storage = opts.storage || null
    this.store = opts.store || null
    this.storeOpts = opts.storeOpts || {}
    this.cacheSlots = opts.cacheSlots == null
      ? 20
      : Number(opts.cacheSlots)
    this.prefix = opts.prefix || 'transfer-resume:'
    this.started = false
  }
  get enabled() {
    return !!this.storage
  }
  async start() {
    if (this.started)
      return this
    if (this.storage &&
        typeof this.storage.start === 'function') {
      await this.storage.start()
    }
    this.started = true
    this.events.emit('start', this)
    return this
  }
  key(contentId) {
    return recordKey(contentId, this.prefix)
  }
  async load(contentId) {
    if (!this.enabled)
      return null
    await this.start()
    return this.storage.get(this.key(contentId))
  }
  async save(contentId, value) {
    if (!this.enabled)
      return value
    await this.start()
    await this.storage.put(this.key(contentId), value)
    this.events.emit('save', value, this)
    return value
  }
  async begin(contentId, meta = {}) {
    const previous = await this.load(contentId)
    const now = Date.now()
    return this.save(contentId, {
      ...(previous || {}),
      ...meta,
      contentId,
      state: previous && previous.state || STATE.PARTIAL,
      createdAt: previous && previous.createdAt || now,
      activeAt: now,
      updatedAt: now,
      error: null,
    })
  }
  async prepare(contentId, opts = {}) {
    if (!this.enabled)
      return { ...opts }
    const record = await this.load(contentId)
    const out = {
      ...opts,
    }
    if (record &&
        record.bitfield &&
        record.bitfield.length &&
        out.bitfield == null) {
      out.bitfield = Uint8Array.from(record.bitfield)
    }
    if (this.store &&
        out.store == null &&
        out.preloadedStore == null) {
      out.store = this.store
    }
    out.storeOpts = {
      ...this.storeOpts,
      ...(out.storeOpts || {}),
    }
    if (out.destroyStoreOnDestroy == null)
      out.destroyStoreOnDestroy = false
    if (out.storeCacheSlots == null)
      out.storeCacheSlots = this.cacheSlots
    if (out.skipVerify == null)
      out.skipVerify = false
    return out
  }
  async checkpoint(contentId, torrent, meta = {}) {
    const previous = await this.load(contentId)
    const bitfield = bitfieldSnapshot(torrent)
    const progress = torrentProgress(torrent)
    const state = torrent && torrent.done
      ? STATE.DOWNLOADED
      : STATE.PARTIAL
    const now = Date.now()
    return this.save(contentId, {
      ...(previous || {}),
      ...meta,
      ...progress,
      contentId,
      state,
      bitfield: bitfield ||
        previous && previous.bitfield ||
        null,
      createdAt: previous && previous.createdAt || now,
      updatedAt: now,
    })
  }
  async complete(contentId, torrent, meta = {}) {
    const checkpoint = await this.checkpoint(
      contentId,
      torrent,
      meta,
    )
    const now = Date.now()
    return this.save(contentId, {
      ...checkpoint,
      ...meta,
      state: STATE.COMPLETE,
      verified: meta.verified !== false,
      completedAt: now,
      updatedAt: now,
      error: null,
    })
  }
  async fail(contentId, err, meta = {}) {
    const previous = await this.load(contentId)
    if (!previous)
      return null
    return this.save(contentId, {
      ...previous,
      ...meta,
      state: previous.state === STATE.COMPLETE
        ? STATE.COMPLETE
        : STATE.PARTIAL,
      updatedAt: Date.now(),
      error: err && (err.message || String(err)) || null,
    })
  }
  async remove(contentId) {
    if (!this.enabled)
      return false
    await this.start()
    const existed = await this.load(contentId)
    await this.storage.del(this.key(contentId))
    this.events.emit('remove', contentId, this)
    return !!existed
  }
  async list() {
    if (!this.enabled)
      return []
    await this.start()
    const entries = await this.storage.list({
      deep: true,
    })
    return entries
      .filter(entry => {
        return String(entry.key).startsWith(this.prefix)
      })
      .map(entry => entry.value)
  }
  status() {
    return {
      enabled: this.enabled,
      cacheSlots: this.cacheSlots,
      hasStore: !!this.store,
    }
  }
}

module.exports = TransferPersistence
module.exports.TransferPersistence = TransferPersistence
module.exports.STATE = STATE
module.exports.bitfieldSnapshot = bitfieldSnapshot
module.exports.recordKey = recordKey
