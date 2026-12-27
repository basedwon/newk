// lib/nkn/retry-policy.js
class NknRetryPolicy {
  constructor(opts = {}) {
    this.initialNumSubClients = opts.initialNumSubClients || opts.numSubClients || 1
    this.maxNumSubClients = opts.maxNumSubClients || opts.maxSubClients || 12
    this.escalationStep = opts.escalationStep || opts.subClientStep || 1
    this.minReady = opts.minReady || 1
    this.connectTimeoutMs = opts.connectTimeoutMs || opts.connectTimeout || 12000
    this.connectRetryDelayMs = opts.connectRetryDelayMs || opts.retryDelay || 500
    this.connectRetryDelayMaxMs = opts.connectRetryDelayMaxMs || opts.retryDelayMax || 5000
    this.sendTimeoutMs = opts.sendTimeoutMs || opts.responseTimeout || 5000
    this.sendRetryCount = opts.sendRetryCount != null ? opts.sendRetryCount : 1
    this.sendRetryDelayMs = opts.sendRetryDelayMs || 100
    this.reconnectAfterSendFailures = opts.reconnectAfterSendFailures != null
      ? opts.reconnectAfterSendFailures
      : 2
  }
  nextNumSubClients(current) {
    return Math.min(this.maxNumSubClients, current + this.escalationStep)
  }
  connectDelay(round) {
    const delay = this.connectRetryDelayMs * Math.max(1, round)
    return Math.min(delay, this.connectRetryDelayMaxMs)
  }
}

module.exports = NknRetryPolicy
