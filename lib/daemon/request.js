// lib/daemon/request.js
const { Crypto } = require('../utils')

class DaemonRequest {
  constructor(opts = {}) {
    this.reqId = opts.reqId || Crypto.hash(`${opts.controllerId || 'controller'}:${opts.cmd || 'cmd'}:${Date.now()}:${Math.random()}`)
    this.cmd = opts.cmd || 'status'
    this.payload = opts.payload || {}
    this.controllerId = opts.controllerId || null
    this.timeoutMs = opts.timeoutMs || 1000
    this.sentAt = opts.sentAt || Date.now()
    this.meta = opts.meta || {}
  }
}

module.exports = DaemonRequest
