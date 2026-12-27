// lib/browser/election.js
class BrowserElection {
  compare(a, b) {
    if (a.surfaceId < b.surfaceId) return -1
    if (a.surfaceId > b.surfaceId) return 1
    if (a.startedAt < b.startedAt) return -1
    if (a.startedAt > b.startedAt) return 1
    return String(a.instanceId || '').localeCompare(String(b.instanceId || ''))
  }
  pickLeader(surfaces = []) {
    return [...surfaces].sort(this.compare.bind(this))[0] || null
  }
}

module.exports = BrowserElection
