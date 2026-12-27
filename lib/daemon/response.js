// lib/daemon/response.js
class DaemonResponse {
  constructor(opts = {}) {
    this.reqId = opts.reqId || null
    this.ok = opts.ok !== false
    this.data = opts.data
    this.error = opts.error || null
    this.code = opts.code || null
    this.daemonId = opts.daemonId || null
    this.sentAt = opts.sentAt || Date.now()
    this.meta = opts.meta || {}
  }
}

module.exports = DaemonResponse
