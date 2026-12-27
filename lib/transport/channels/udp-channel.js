// lib/transport/channels/udp-channel.js
// Node UDP (dgram) byte channel. Datagrams carry one frame each; very large
// frames need the chunk layer (Phase E). Endpoints resolve via a shared
// directory like TcpChannel.
const dgram = require('dgram')

class UdpChannel {
  constructor(opts = {}) {
    this.addr = opts.addr || null
    this.host = opts.host || '127.0.0.1'
    this.port = opts.port || 0
    this.directory = opts.directory || new Map()
    this.sock = null
    this.onFrame = null
  }
  getSelfAddr() { return this.addr }
  async start() {
    this.sock = dgram.createSocket('udp4')
    this.sock.on('message', msg => { if (this.onFrame) this.onFrame(msg, null) })
    await new Promise((resolve, reject) => {
      this.sock.once('error', reject)
      this.sock.bind(this.port, this.host, () => {
        this.port = this.sock.address().port
        resolve()
      })
    })
    if (this.sock.unref) this.sock.unref()
    this.directory.set(this.addr, { host: this.host, port: this.port })
    return this
  }
  async deliver(to, bytes) {
    const ep = this.directory.get(to)
    if (!ep) throw new Error(`unknown peer: ${to}`)
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    await new Promise((resolve, reject) => {
      this.sock.send(buf, ep.port, ep.host, err => (err ? reject(err) : resolve()))
    })
    return true
  }
  async stop() {
    if (this.sock) await new Promise(resolve => this.sock.close(() => resolve()))
    this.sock = null
    return this
  }
}

module.exports = UdpChannel
