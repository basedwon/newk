// lib/daemon/status.js
class DaemonStatus {
  constructor(opts = {}) {
    this.daemonId = opts.daemonId || null
    this.identity = opts.identity || null
    this.state = opts.state || 'idle'
    this.transport = opts.transport || { connected: false }
    this.endpoint = opts.endpoint || null
    this.updatedAt = opts.updatedAt || Date.now()
    this.epoch = opts.epoch || 0
  }
}

module.exports = DaemonStatus
