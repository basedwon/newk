// lib/browser/surface-state.js
class BrowserSurfaceState {
  constructor(opts = {}) {
    this.role = opts.role || 'unknown'
    this.surfaceId = opts.surfaceId
    this.leaderId = opts.leaderId || null
    this.knownSurfaces = opts.knownSurfaces || {}
    this.leaderHeartbeatAt = opts.leaderHeartbeatAt || 0
    this.leaderEpoch = opts.leaderEpoch || 0
    this.channelState = opts.channelState || 'open'
    this.transportState = opts.transportState || 'idle'
    this.pendingRequests = opts.pendingRequests || {}
    this.lastElectionAt = opts.lastElectionAt || 0
    this.startedAt = opts.startedAt || Date.now()
  }
}

module.exports = BrowserSurfaceState
