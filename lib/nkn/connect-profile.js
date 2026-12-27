// lib/nkn/connect-profile.js
class NknConnectProfile {
  constructor(opts = {}) {
    this.rpcServerAddr = opts.rpcServerAddr || null
    this.numSubClients = opts.numSubClients || 1
    this.updatedAt = opts.updatedAt || Date.now()
    this.environmentKey = opts.environmentKey || opts.envKey || null
  }
  static from(value, extra = {}) {
    if (!value) return null
    return new this({ ...value, ...extra })
  }
  toJSON() {
    return {
      rpcServerAddr: this.rpcServerAddr,
      numSubClients: this.numSubClients,
      updatedAt: this.updatedAt,
      environmentKey: this.environmentKey,
    }
  }
}

module.exports = NknConnectProfile
