// lib/transport/channels/memory-channel.js
// In-process byte channel: peers register by addr in a shared registry and
// bytes are delivered on a microtask. This is the deterministic substrate the
// ChannelTransport contract suite runs against (and a useful default).
class MemoryChannel {
  constructor(opts = {}) {
    this.addr = opts.addr || null
    this.registry = opts.registry || this.constructor.getRegistry(opts)
    this.onFrame = null
    this.started = false
  }
  static getRegistry(opts = {}) {
    const key = opts.registryKey || 'default'
    if (!this.registries) this.registries = {}
    if (!this.registries[key]) this.registries[key] = new Map()
    return this.registries[key]
  }
  getSelfAddr() {
    return this.addr
  }
  async start() {
    if (!this.addr) throw new Error('MemoryChannel requires addr')
    this.registry.set(this.addr, this)
    this.started = true
    return this
  }
  async stop() {
    this.registry.delete(this.addr)
    this.started = false
    return this
  }
  async deliver(to, bytes) {
    const peer = this.registry.get(to)
    if (!peer) throw new Error(`peer offline: ${to}`)
    // deliver asynchronously so request/reply does not reenter synchronously
    await Promise.resolve()
    if (peer.onFrame) peer.onFrame(bytes, this.addr)
    return true
  }
}

module.exports = MemoryChannel
