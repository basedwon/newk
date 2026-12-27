// lib/transport/channels/ipc-channel.js
// Point-to-point byte channel over a MessagePort: worker_threads MessageChannel
// ports (Node) or the browser MessagePort (Web Workers / iframes). One channel
// per link; deliver posts to the bound port regardless of `to` (single peer).
class IpcChannel {
  constructor(opts = {}) {
    this.addr = opts.addr || null
    this.port = opts.port || null
    this.onFrame = null
  }
  getSelfAddr() { return this.addr }
  async start() {
    if (!this.port) throw new Error('IpcChannel requires a MessagePort (opts.port)')
    const recv = data => {
      if (!data || data.src === this.addr) return
      if (this.onFrame) this.onFrame(data.bytes, data.src)
    }
    if (this.port.on) this.port.on('message', recv)        // worker_threads MessagePort
    else this.port.onmessage = ev => recv(ev.data)         // browser MessagePort
    if (this.port.start) this.port.start()
    if (this.port.unref) this.port.unref()
    return this
  }
  async deliver(to, bytes) {
    this.port.postMessage({ src: this.addr, dst: to, bytes })
    return true
  }
  async stop() {
    if (this.port && this.port.close) this.port.close()
    return this
  }
}

module.exports = IpcChannel
