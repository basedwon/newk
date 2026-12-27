// lib/browser/channel.js
class BrowserChannel {
  constructor(opts = {}) {
    this.impl = opts.impl || null
  }
  post(message) {
    return this.impl.post(message)
  }
  subscribe(fn) {
    return this.impl.subscribe(fn)
  }
  close() {
    if (this.impl && this.impl.close) this.impl.close()
  }
}

module.exports = BrowserChannel
