// lib/browser/shared-state.js
class BrowserSharedState {
  constructor(opts = {}) {
    this.storage = opts.storage
    this.key = opts.key || 'newk-browser-state'
  }
  read() {
    return this.storage.getItem(this.key)
  }
  write(value) {
    this.storage.setItem(this.key, value)
    return value
  }
  clear() {
    this.storage.removeItem(this.key)
  }
}

module.exports = BrowserSharedState
