// lib/transport/channels/broadcast-channel.js
// Cross-context byte channel over the Web BroadcastChannel API — the modern
// replacement for the localStorage cross-tab hack, and great for leader
// election / fan-out between browser tabs or Node worker threads. Isomorphic:
// uses the global BroadcastChannel (browser, Node 18+) or worker_threads
// (Node 16/17).
let BC = typeof BroadcastChannel !== 'undefined' ? BroadcastChannel : null
if (!BC) {
  try { BC = require('worker_threads').BroadcastChannel } catch (err) { BC = null }
}

class BroadcastChannelChannel {
  constructor(opts = {}) {
    this.addr = opts.addr || null
    this.name = opts.name || opts.channelName || 'newk'
    this.bc = null
    this.onFrame = null
  }
  getSelfAddr() { return this.addr }
  static available() { return !!BC }
  async start() {
    if (!BC) throw new Error('BroadcastChannel not available in this runtime')
    this.bc = new BC(this.name)
    const handler = ev => {
      const data = ev && ev.data ? ev.data : ev
      if (!data || data.src === this.addr) return
      if (data.dst != null && data.dst !== this.addr) return
      if (this.onFrame) this.onFrame(data.bytes, data.src)
    }
    if (typeof this.bc.onmessage !== 'undefined') this.bc.onmessage = handler
    else if (this.bc.on) this.bc.on('message', d => handler({ data: d }))
    if (this.bc.unref) this.bc.unref()
    return this
  }
  async deliver(to, bytes) {
    this.bc.postMessage({ src: this.addr, dst: to, bytes })
    return true
  }
  async stop() {
    if (this.bc) this.bc.close()
    this.bc = null
    return this
  }
}

module.exports = BroadcastChannelChannel
