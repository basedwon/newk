// lib/wire/chunker.js
// Splits large byte frames into ordered chunks and reassembles them — for
// channels with a payload cap or plain-send fallback.
const codec = require('./codec')
const { concatBytes, toBytes } = require('../bytes')

let CID = 0

class Chunker {
  constructor(opts = {}) {
    this.chunkSize = opts.chunkSize || 60000
    this.ttlMs = opts.ttlMs || 30000
    this.clock = opts.clock || {
      now: () => Date.now(),
    }
    this.pending = new Map()
  }
  nextId(prefix = 'c') {
    CID = (CID + 1) % 1e9
    return `${prefix}${this.clock.now().toString(36)}` +
      CID.toString(36)
  }
  split(bytes, id = this.nextId()) {
    const input = toBytes(bytes)
    const size = this.chunkSize
    const n = Math.max(
      1,
      Math.ceil(input.byteLength / size),
    )
    const out = []

    for (let i = 0; i < n; i++) {
      const data = input.subarray(
        i * size,
        (i + 1) * size,
      )
      out.push(codec.encode({
        k: 'chunk',
        id,
        i,
        n,
        d: data,
      }))
    }

    return out
  }
  feed(frame) {
    const env = codec.decode(frame)
    if (!env || env.k !== 'chunk')
      return { passthrough: frame }

    let rec = this.pending.get(env.id)
    if (!rec) {
      rec = {
        n: env.n,
        parts: new Array(env.n),
        got: 0,
        at: this.clock.now(),
      }
      this.pending.set(env.id, rec)
    }

    if (rec.parts[env.i] === undefined) {
      rec.parts[env.i] = toBytes(env.d)
      rec.got += 1
    }
    if (rec.got < rec.n)
      return null

    this.pending.delete(env.id)
    return {
      id: env.id,
      bytes: concatBytes(rec.parts),
    }
  }
  sweep() {
    const now = this.clock.now()
    for (const [id, rec] of this.pending) {
      if (now - rec.at > this.ttlMs)
        this.pending.delete(id)
    }
  }
}

module.exports = Chunker
module.exports.toBuf = toBytes
