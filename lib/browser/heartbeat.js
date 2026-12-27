// lib/browser/heartbeat.js
class BrowserHeartbeat {
  constructor(opts = {}) {
    this.intervalMs = opts.intervalMs || 100
    this.timeoutMs = opts.timeoutMs || 300
  }
  isExpired(lastBeatAt, now) {
    return !lastBeatAt || now - lastBeatAt > this.timeoutMs
  }
}

module.exports = BrowserHeartbeat
