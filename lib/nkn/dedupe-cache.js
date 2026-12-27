// lib/nkn/dedupe-cache.js
class NknDedupeCache {
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs || 30000
    this.maxEntries = opts.maxEntries || 1000
    this.maxBytes = opts.maxBytes || 16 * 1024 * 1024
    this.clock = opts.clock || { now: () => Date.now() }
    this.map = new Map()
    this.bytes = 0
  }
  delete(key) {
    const entry = this.map.get(key)
    if (entry) {
      this.bytes -= entry.size
      this.map.delete(key)
    }
  }
  prune() {
    const now = this.clock.now()
    for (const [key, value] of this.map.entries()) {
      if (value.expiresAt <= now) this.delete(key)
    }
    while (this.map.size > this.maxEntries) {
      const first = this.map.keys().next()
      if (first.done) break
      this.delete(first.value)
    }
    // Byte pressure discards old reply bodies, not their execution records.
    if (this.bytes > this.maxBytes) {
      for (const entry of this.map.values()) {
        if (entry.size) this.dropBody(entry)
        if (this.bytes <= this.maxBytes) break
      }
    }
  }
  dropBody(entry) {
    this.bytes -= entry.size
    entry.bytes = undefined
    entry.unavailable = true
    entry.size = 0
  }
  get(msgId) {
    this.prune()
    return this.map.get(msgId) || null
  }
  has(msgId) {
    return !!this.get(msgId)
  }
  set(msgId, value = {}) {
    this.prune()
    const size = value.bytes ? value.bytes.byteLength : 0
    const entry = { ...value, size, expiresAt: this.clock.now() + this.ttlMs }
    this.delete(msgId)
    this.map.set(msgId, entry)
    this.bytes += size
    if (size > this.maxBytes)
      this.dropBody(entry)
    this.prune()
    return this.map.get(msgId)
  }
}

module.exports = NknDedupeCache
