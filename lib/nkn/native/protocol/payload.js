// lib/nkn/native/protocol/payload.js

const {
  toBytes,
} = require('../../../bytes')
const {
  PayloadType,
} = require('./constants')
const {
  ProtoReader,
  ProtoWriter,
  WireType,
} = require('./protobuf')

function encodePayload(opts = {}) {
  const writer = new ProtoWriter()
  writer.uint32(
    1,
    opts.type || 0,
  )
  writer.bytes(
    2,
    opts.messageId,
  )
  writer.bytes(
    3,
    opts.data,
  )
  writer.bytes(
    4,
    opts.replyToId,
  )
  writer.bool(
    5,
    opts.noReply,
  )
  return writer.finish()
}

function decodePayload(value) {
  const reader = new ProtoReader(value)
  const out = {
    type: PayloadType.BINARY,
    messageId: new Uint8Array(0),
    data: new Uint8Array(0),
    replyToId: new Uint8Array(0),
    noReply: false,
  }

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.VARINT
    ) {
      out.type = reader.uint32()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.BYTES
    ) {
      out.messageId =
        reader.bytesValue()
    } else if (
      tag.field === 3 &&
      tag.wireType === WireType.BYTES
    ) {
      out.data =
        reader.bytesValue()
    } else if (
      tag.field === 4 &&
      tag.wireType === WireType.BYTES
    ) {
      out.replyToId =
        reader.bytesValue()
    } else if (
      tag.field === 5 &&
      tag.wireType === WireType.VARINT
    ) {
      out.noReply = reader.bool()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function encodeTextData(text) {
  const writer = new ProtoWriter()
  writer.string(
    1,
    text == null ? '' : text,
  )
  return writer.finish()
}

function decodeTextData(value) {
  const reader = new ProtoReader(value)
  let text = ''

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.BYTES
    ) {
      text = reader.string()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return text
}

function encodeMessage(opts = {}) {
  const writer = new ProtoWriter()
  writer.bytes(
    1,
    opts.payload,
  )
  writer.bool(
    2,
    opts.encrypted,
  )
  writer.bytes(
    3,
    opts.nonce,
  )
  writer.bytes(
    4,
    opts.encryptedKey,
  )
  return writer.finish()
}

function decodeMessage(value) {
  const reader = new ProtoReader(value)
  const out = {
    payload: new Uint8Array(0),
    encrypted: false,
    nonce: new Uint8Array(0),
    encryptedKey: new Uint8Array(0),
  }

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.BYTES
    ) {
      out.payload =
        reader.bytesValue()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.VARINT
    ) {
      out.encrypted = reader.bool()
    } else if (
      tag.field === 3 &&
      tag.wireType === WireType.BYTES
    ) {
      out.nonce =
        reader.bytesValue()
    } else if (
      tag.field === 4 &&
      tag.wireType === WireType.BYTES
    ) {
      out.encryptedKey =
        reader.bytesValue()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function binaryPayload(data, messageId) {
  return encodePayload({
    type: PayloadType.BINARY,
    messageId,
    data: toBytes(data),
  })
}

function textPayload(text, messageId) {
  return encodePayload({
    type: PayloadType.TEXT,
    messageId,
    data: encodeTextData(text),
  })
}

function ackPayload(replyToId) {
  return encodePayload({
    type: PayloadType.ACK,
    replyToId,
  })
}

module.exports = {
  encodePayload,
  decodePayload,
  encodeTextData,
  decodeTextData,
  encodeMessage,
  decodeMessage,
  binaryPayload,
  textPayload,
  ackPayload,
}
