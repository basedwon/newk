// lib/nkn/native/protocol/protobuf.js

const {
  bytesToText,
  concatBytes,
  toBytes,
  utf8ToBytes,
} = require('../../../bytes')

const WireType = Object.freeze({
  VARINT: 0,
  FIXED64: 1,
  BYTES: 2,
  FIXED32: 5,
})

function assertField(field) {
  const value = Number(field)
  if (
    !Number.isInteger(value) ||
    value <= 0 ||
    value > 0x1fffffff
  ) {
    throw new RangeError('invalid protobuf field number')
  }
  return value
}

function assertUint(value) {
  const number = Number(value)
  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new RangeError('protobuf unsigned integer required')
  }
  return number
}

function encodeVarint(value) {
  let number = assertUint(value)
  const out = []

  while (number >= 0x80) {
    out.push(
      (number % 0x80) | 0x80,
    )
    number = Math.floor(number / 0x80)
  }

  out.push(number)
  return Uint8Array.from(out)
}

function readVarint(bytes, offset = 0) {
  bytes = toBytes(bytes)
  let value = 0
  let factor = 1
  let index = Number(offset)

  for (let count = 0; count < 10; count++) {
    if (index >= bytes.length)
      throw new Error('truncated protobuf varint')

    const byte = bytes[index]
    index += 1
    value += (byte & 0x7f) * factor

    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(value))
        throw new RangeError('protobuf varint exceeds safe integer')
      return {
        value,
        offset: index,
      }
    }

    factor *= 0x80
  }

  throw new Error('protobuf varint too long')
}

class ProtoWriter {
  constructor() {
    this.chunks = []
  }
  tag(field, wireType) {
    field = assertField(field)
    const wire = Number(wireType)
    if (
      wire !== WireType.VARINT &&
      wire !== WireType.FIXED64 &&
      wire !== WireType.BYTES &&
      wire !== WireType.FIXED32
    ) {
      throw new RangeError('unsupported protobuf wire type')
    }

    this.chunks.push(
      encodeVarint(
        field * 8 + wire,
      ),
    )
    return this
  }
  uint32(field, value) {
    value = assertUint(value)
    if (value === 0)
      return this

    if (value > 0xffffffff)
      throw new RangeError('protobuf uint32 overflow')

    this.tag(
      field,
      WireType.VARINT,
    )
    this.chunks.push(
      encodeVarint(value),
    )
    return this
  }
  bool(field, value) {
    if (!value)
      return this

    this.tag(
      field,
      WireType.VARINT,
    )
    this.chunks.push(
      Uint8Array.of(1),
    )
    return this
  }
  bytes(field, value) {
    const bytes = toBytes(value)
    if (bytes.length === 0)
      return this

    this.tag(
      field,
      WireType.BYTES,
    )
    this.chunks.push(
      encodeVarint(bytes.length),
      bytes,
    )
    return this
  }
  string(field, value) {
    const bytes = utf8ToBytes(
      value == null ? '' : value,
    )
    if (bytes.length === 0)
      return this

    return this.bytes(
      field,
      bytes,
    )
  }
  finish() {
    return concatBytes(this.chunks)
  }
}

class ProtoReader {
  constructor(value) {
    this.bytes = toBytes(value)
    this.offset = 0
  }
  done() {
    return this.offset >= this.bytes.length
  }
  tag() {
    if (this.done())
      return null

    const decoded =
      readVarint(
        this.bytes,
        this.offset,
      )
    this.offset = decoded.offset

    const field =
      Math.floor(decoded.value / 8)
    const wireType =
      decoded.value & 7

    assertField(field)

    return {
      field,
      wireType,
    }
  }
  varint() {
    const decoded =
      readVarint(
        this.bytes,
        this.offset,
      )
    this.offset = decoded.offset
    return decoded.value
  }
  uint32() {
    const value = this.varint()
    if (value > 0xffffffff)
      throw new RangeError('protobuf uint32 overflow')
    return value >>> 0
  }
  bool() {
    return this.varint() !== 0
  }
  bytesValue() {
    const size = this.varint()
    const end = this.offset + size
    if (end > this.bytes.length)
      throw new Error('truncated protobuf bytes')

    const out = this.bytes.slice(
      this.offset,
      end,
    )
    this.offset = end
    return out
  }
  string() {
    return bytesToText(
      this.bytesValue(),
    )
  }
  skip(wireType) {
    switch (wireType) {
      case WireType.VARINT:
        this.varint()
        return
      case WireType.FIXED64:
        this.advance(8)
        return
      case WireType.BYTES: {
        const size = this.varint()
        this.advance(size)
        return
      }
      case WireType.FIXED32:
        this.advance(4)
        return
      default:
        throw new Error(
          'unsupported protobuf wire type: ' +
          wireType,
        )
    }
  }
  advance(size) {
    const end =
      this.offset + Number(size)
    if (
      !Number.isSafeInteger(end) ||
      end < this.offset ||
      end > this.bytes.length
    ) {
      throw new Error('truncated protobuf field')
    }
    this.offset = end
  }
}

module.exports = {
  WireType,
  ProtoWriter,
  ProtoReader,
  encodeVarint,
  readVarint,
}
