// lib/daemon/registry.js
class DaemonRegistry {
  constructor(opts = {}) {
    this.record = opts.record || null
    this.clock = opts.clock || { now: () => Date.now() }
  }
  async read() {
    return this.record
  }
  async write(record) {
    this.record = {
      ...record,
      updatedAt: this.clock.now(),
    }
    return this.record
  }
  async clear() {
    this.record = null
    return true
  }
  isStale(record) {
    return !record || record.alive === false
  }
}

module.exports = DaemonRegistry
