// lib/browser/leader.js
class BrowserLeader {
  constructor(opts = {}) {
    this.coordinator = opts.coordinator
  }
  async handleRequest(message) {
    return this.coordinator.handleLeaderRequest(message)
  }
}

module.exports = BrowserLeader
