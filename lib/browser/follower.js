// lib/browser/follower.js
class BrowserFollower {
  constructor(opts = {}) {
    this.coordinator = opts.coordinator
  }
  async request(cmd, payload = {}) {
    return this.coordinator.sendProxyRequest(cmd, payload)
  }
}

module.exports = BrowserFollower
