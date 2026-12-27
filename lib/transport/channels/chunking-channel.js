// lib/transport/channels/chunking-channel.js
// Decorates any byte channel with transparent chunking/reassembly, so a
// ChannelTransport can move frames larger than the underlying channel's cap
// (notably UDP). Both ends must wrap their channel in a ChunkingChannel.
const Chunker = require('../../wire/chunker')

class ChunkingChannel {
  constructor(channel, opts = {}) {
    this.channel = channel
    this.chunker = new Chunker(opts)
    this.onFrame = null
  }
  getSelfAddr() {
    return this.channel.getSelfAddr ? this.channel.getSelfAddr() : this.channel.addr
  }
  async start() {
    this.channel.onFrame = (bytes, from) => this._recv(bytes, from)
    await this.channel.start()
    return this
  }
  async stop() {
    return this.channel.stop()
  }
  async deliver(to, bytes) {
    const frames = this.chunker.split(bytes)
    for (const frame of frames) await this.channel.deliver(to, frame)
    return true
  }
  _recv(bytes, from) {
    const out = this.chunker.feed(bytes)
    if (!out) return
    const full = out.passthrough !== undefined ? out.passthrough : out.bytes
    if (this.onFrame) this.onFrame(full, from)
  }
}

module.exports = ChunkingChannel
