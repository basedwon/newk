// lib/transport/channels/tcp-channel.js
// Node TCP byte channel with 4-byte length-prefixed framing. Each peer listens
// and publishes its endpoint into a shared directory (addr -> {host,port}) that
// a discovery layer populates; deliver dials the target and writes a frame.
const net = require('net')

class TcpChannel {
  constructor(opts = {}) {
    this.addr = opts.addr || null
    this.host = opts.host || '127.0.0.1'
    this.port = opts.port || 0
    this.directory = opts.directory || new Map()
    this.server = null
    this.socks = new Map()
    this.conns = new Set()
    this.onFrame = null
  }
  getSelfAddr() { return this.addr }
  async start() {
    this.server = net.createServer(sock => this._read(sock))
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, this.host, () => {
        this.port = this.server.address().port
        resolve()
      })
    })
    if (this.server.unref) this.server.unref()
    this.directory.set(this.addr, { host: this.host, port: this.port })
    return this
  }
  _read(sock) {
    this.conns.add(sock)
    sock.on('close', () => this.conns.delete(sock))
    let buf = Buffer.alloc(0)
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0)
        if (buf.length < 4 + len) break
        const frame = buf.subarray(4, 4 + len)
        buf = buf.subarray(4 + len)
        if (this.onFrame) this.onFrame(frame, null)
      }
    })
    sock.on('error', () => {})
  }
  async _connect(ep) {
    const key = `${ep.host}:${ep.port}`
    let sock = this.socks.get(key)
    if (sock && !sock.destroyed) return sock
    sock = net.connect(ep.port, ep.host)
    if (sock.unref) sock.unref()
    await new Promise((resolve, reject) => {
      sock.once('connect', resolve)
      sock.once('error', reject)
    })
    sock.on('close', () => this.socks.delete(key))
    this.socks.set(key, sock)
    return sock
  }
  async deliver(to, bytes) {
    const ep = this.directory.get(to)
    if (!ep) throw new Error(`unknown peer: ${to}`)
    const sock = await this._connect(ep)
    const payload = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    const header = Buffer.alloc(4)
    header.writeUInt32BE(payload.length, 0)
    sock.write(Buffer.concat([header, payload]))
    return true
  }
  async stop() {
    for (const sock of this.socks.values()) sock.destroy()
    this.socks.clear()
    for (const sock of this.conns) sock.destroy()
    this.conns.clear()
    if (this.server) await new Promise(resolve => this.server.close(() => resolve()))
    this.server = null
    return this
  }
}

module.exports = TcpChannel
