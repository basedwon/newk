// lib/wire/codec.js
// Isomorphic MessagePack wire codec. Transports that cross a real boundary
// (NKN, ws, tcp, udp) put frames on the wire as bytes; in-process transports
// (mem) keep frames as objects. notepack.io is the forge's small, fast,
// browser-safe MessagePack implementation (also used by levelplane).
const notepack = require('notepack.io')
const {
  toBytes,
} = require('../bytes')

function isBinary(value) {
  if (value == null) return false
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return true
  if (value instanceof Uint8Array) return true
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return true
  return false
}

function exactArrayBuffer(value) {
  if (
    typeof ArrayBuffer === 'undefined' ||
    value == null
  ) {
    return value
  }
  if (value instanceof ArrayBuffer)
    return value
  if (!ArrayBuffer.isView(value))
    return value

  const view = new Uint8Array(
    value.buffer,
    value.byteOffset,
    value.byteLength,
  )
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return copy.buffer
}

function toEncodable(value) {
  if (value == null)
    return value
  if (
    typeof ArrayBuffer !== 'undefined' &&
    (
      value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value)
    )
  ) {
    return exactArrayBuffer(value)
  }
  if (Array.isArray(value))
    return value.map(toEncodable)
  if (value instanceof Date)
    return value
  if (typeof value !== 'object')
    return value
  if (typeof value.toJSON === 'function')
    return toEncodable(value.toJSON())

  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (
      item === undefined ||
      typeof item === 'function'
    ) {
      continue
    }
    out[key] = toEncodable(item)
  }
  return out
}

function toDecodable(value) {
  if (
    typeof ArrayBuffer !== 'undefined' &&
    ArrayBuffer.isView(value) &&
    (
      value.byteOffset !== 0 ||
      value.byteLength !== value.buffer.byteLength
    )
  ) {
    value = new Uint8Array(
      exactArrayBuffer(value),
    )
  }

  // notepack.io's node build decodes Buffers reliably but mishandles a bare
  // Uint8Array view; normalize to a Buffer view (no copy) when Buffer exists.
  if (typeof Buffer !== 'undefined') {
    if (Buffer.isBuffer(value)) return value
    if (value instanceof Uint8Array) {
      return Buffer.from(
        value.buffer,
        value.byteOffset,
        value.byteLength,
      )
    }
    if (value instanceof ArrayBuffer)
      return Buffer.from(value)
  }
  if (
    typeof ArrayBuffer !== 'undefined' &&
    value instanceof ArrayBuffer
  ) {
    return new Uint8Array(value)
  }
  if (
    typeof ArrayBuffer !== 'undefined' &&
    ArrayBuffer.isView(value)
  ) {
    return new Uint8Array(
      exactArrayBuffer(value),
    )
  }
  return value
}

class WireCodec {
  constructor(opts = {}) {
    this.opts = opts
    this.notepack = opts.notepack || notepack
  }
  // Encode any JS value into portable MessagePack bytes. Always return a
  // native Uint8Array so browser protobuf/runtime boundaries never receive a
  // Buffer polyfill or another object-shaped binary representation.
  encode(value) {
    return toBytes(
      this.notepack.encode(
        toEncodable(value),
      ),
    )
  }
  // Decode bytes back into the original value. Tolerant: a value that is not
  // binary (already-decoded object, a stub return, null) is passed through
  // unchanged so the same codec works against in-memory fakes and live wires.
  decode(value) {
    if (value == null) return value
    if (!isBinary(value)) return value
    return this.notepack.decode(
      toDecodable(value),
    )
  }
  isBinary(value) {
    return isBinary(value)
  }
}

const codec = new WireCodec()

module.exports = codec
module.exports.WireCodec = WireCodec
module.exports.isBinary = isBinary
module.exports.createCodec = opts => new WireCodec(opts)
