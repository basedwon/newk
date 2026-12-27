// lib/nkn/native/protocol/client-message.js

const {
  ClientMessageType,
  CompressionType,
  MAX_CLIENT_MESSAGE_SIZE,
} = require('./constants')
const {
  ProtoReader,
  ProtoWriter,
  WireType,
} = require('./protobuf')

function encodeClientMessage(opts = {}) {
  const writer = new ProtoWriter()
  writer.uint32(
    1,
    opts.messageType || 0,
  )
  writer.bytes(
    2,
    opts.message,
  )
  writer.uint32(
    3,
    opts.compressionType || 0,
  )
  const bytes = writer.finish()

  if (
    bytes.length >
    MAX_CLIENT_MESSAGE_SIZE
  ) {
    throw new RangeError(
      'NKN client message exceeds maximum size',
    )
  }

  return bytes
}

function decodeClientMessage(value) {
  const reader = new ProtoReader(value)
  const out = {
    messageType:
      ClientMessageType.OUTBOUND_MESSAGE,
    message: new Uint8Array(0),
    compressionType:
      CompressionType.COMPRESSION_NONE,
  }

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.VARINT
    ) {
      out.messageType =
        reader.uint32()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.BYTES
    ) {
      out.message =
        reader.bytesValue()
    } else if (
      tag.field === 3 &&
      tag.wireType === WireType.VARINT
    ) {
      out.compressionType =
        reader.uint32()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function encodeOutboundMessage(opts = {}) {
  const writer = new ProtoWriter()
  writer.string(1, opts.dest)
  writer.bytes(2, opts.payload)

  for (const dest of opts.dests || [])
    writer.string(3, dest)

  writer.uint32(
    4,
    opts.maxHoldingSeconds || 0,
  )
  writer.uint32(
    5,
    opts.nonce || 0,
  )
  writer.bytes(
    6,
    opts.blockHash,
  )

  for (
    const signature of
    opts.signatures || []
  ) {
    writer.bytes(
      7,
      signature,
    )
  }

  for (
    const payload of
    opts.payloads || []
  ) {
    writer.bytes(
      8,
      payload,
    )
  }

  return writer.finish()
}

function decodeOutboundMessage(value) {
  const reader = new ProtoReader(value)
  const out = {
    dest: '',
    payload: new Uint8Array(0),
    dests: [],
    maxHoldingSeconds: 0,
    nonce: 0,
    blockHash: new Uint8Array(0),
    signatures: [],
    payloads: [],
  }

  while (!reader.done()) {
    const tag = reader.tag()

    if (
      tag.field === 1 &&
      tag.wireType === WireType.BYTES
    ) {
      out.dest = reader.string()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.BYTES
    ) {
      out.payload =
        reader.bytesValue()
    } else if (
      tag.field === 3 &&
      tag.wireType === WireType.BYTES
    ) {
      out.dests.push(
        reader.string(),
      )
    } else if (
      tag.field === 4 &&
      tag.wireType === WireType.VARINT
    ) {
      out.maxHoldingSeconds =
        reader.uint32()
    } else if (
      tag.field === 5 &&
      tag.wireType === WireType.VARINT
    ) {
      out.nonce =
        reader.uint32()
    } else if (
      tag.field === 6 &&
      tag.wireType === WireType.BYTES
    ) {
      out.blockHash =
        reader.bytesValue()
    } else if (
      tag.field === 7 &&
      tag.wireType === WireType.BYTES
    ) {
      out.signatures.push(
        reader.bytesValue(),
      )
    } else if (
      tag.field === 8 &&
      tag.wireType === WireType.BYTES
    ) {
      out.payloads.push(
        reader.bytesValue(),
      )
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function encodeInboundMessage(opts = {}) {
  const writer = new ProtoWriter()
  writer.string(
    1,
    opts.src,
  )
  writer.bytes(
    2,
    opts.payload,
  )
  writer.bytes(
    3,
    opts.previousRoutingProof,
  )
  return writer.finish()
}

function decodeInboundMessage(value) {
  const reader = new ProtoReader(value)
  const out = {
    src: '',
    payload: new Uint8Array(0),
    previousRoutingProof:
      new Uint8Array(0),
  }

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.BYTES
    ) {
      out.src = reader.string()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.BYTES
    ) {
      out.payload =
        reader.bytesValue()
    } else if (
      tag.field === 3 &&
      tag.wireType === WireType.BYTES
    ) {
      out.previousRoutingProof =
        reader.bytesValue()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function encodeReceipt(opts = {}) {
  const writer = new ProtoWriter()
  writer.bytes(
    1,
    opts.previousRoutingProof,
  )
  writer.bytes(
    2,
    opts.signature,
  )
  return writer.finish()
}

function decodeReceipt(value) {
  const reader = new ProtoReader(value)
  const out = {
    previousRoutingProof:
      new Uint8Array(0),
    signature:
      new Uint8Array(0),
  }

  while (!reader.done()) {
    const tag = reader.tag()
    if (
      tag.field === 1 &&
      tag.wireType === WireType.BYTES
    ) {
      out.previousRoutingProof =
        reader.bytesValue()
    } else if (
      tag.field === 2 &&
      tag.wireType === WireType.BYTES
    ) {
      out.signature =
        reader.bytesValue()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

module.exports = {
  encodeClientMessage,
  decodeClientMessage,
  encodeOutboundMessage,
  decodeOutboundMessage,
  encodeInboundMessage,
  decodeInboundMessage,
  encodeReceipt,
  decodeReceipt,
}
