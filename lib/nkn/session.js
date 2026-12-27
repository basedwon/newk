// lib/nkn/session.js
// Thin wrapper over nkn-sdk MultiClient sessions for framed byte transfer.
const { _, Events } = require('../utils')
const {
  concatBytes,
  readUint32BE,
  toBytes,
  writeUint32BE,
} = require('../bytes')

class SessionStream {
  constructor(session) {
    this.session = session
    this.leftover = new Uint8Array(0)
  }
  async _readN(n) {
    while (this.leftover.byteLength < n) {
      const chunk = await this.session.read()
      this.leftover = concatBytes([
        this.leftover,
        toBytes(chunk),
      ])
    }

    const head = this.leftover.subarray(0, n)
    this.leftover = this.leftover.subarray(n)
    return head
  }
  async writeMessage(bytes) {
    const body = toBytes(bytes)
    const header = writeUint32BE(body.byteLength)
    await this.session.write(
      concatBytes([header, body]),
    )
    return true
  }
  async readMessage() {
    const header = await this._readN(4)
    const length = readUint32BE(header)
    return this._readN(length)
  }
  async close() {
    if (this.session &&
        _.isFunction(this.session.close)) {
      try {
        await this.session.close()
      } catch (err) {
        return undefined
      }
    }
  }
}

class NknSession {
  constructor(opts = {}) {
    this.events = opts.events || new Events(opts)
    this.client = opts.client || null
    this.listening = false
  }
  setClient(client) {
    this.client = client
    return this
  }
  async listen(handler, opts = {}) {
    if (!this.client)
      throw new Error(
        'NknSession requires an nkn MultiClient',
      )

    await this.client.listen(opts.accept || [/.*/])
    this.client.onSession(async session => {
      const stream = new SessionStream(session)
      this.events.emit(
        'session',
        stream,
        session,
        this,
      )
      if (_.isFunction(handler)) {
        try {
          await handler(stream, session)
        } catch (err) {
          this.events.emit('error', err, this)
        }
      }
    })
    this.listening = true
    return this
  }
  async dial(addr, opts = {}) {
    if (!this.client)
      throw new Error(
        'NknSession requires an nkn MultiClient',
      )
    const session = await this.client.dial(
      addr,
      opts,
    )
    return new SessionStream(session)
  }
  async request(addr, bytes, opts = {}) {
    const stream = await this.dial(addr, opts)
    try {
      await stream.writeMessage(bytes)
      if (opts.noReply)
        return null
      return await stream.readMessage()
    } finally {
      if (opts.keepOpen !== true)
        await stream.close()
    }
  }
}

module.exports = NknSession
module.exports.SessionStream = SessionStream
