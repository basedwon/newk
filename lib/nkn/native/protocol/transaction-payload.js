// lib/nkn/native/protocol/transaction-payload.js

const {
  ProtoReader,
  ProtoWriter,
  WireType,
} = require('./protobuf')

const TransactionPayloadType =
  Object.freeze({
    SUBSCRIBE: 6,
    UNSUBSCRIBE: 7,
  })

function encodeTransactionPayload(
  type,
  data,
) {
  const writer = new ProtoWriter()
  writer.uint32(1, type)
  writer.bytes(2, data)
  return writer.finish()
}

function decodeTransactionPayload(value) {
  const reader = new ProtoReader(value)
  const out = {
    type: 0,
    data: new Uint8Array(0),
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
      out.data =
        reader.bytesValue()
    } else {
      reader.skip(tag.wireType)
    }
  }

  return out
}

function encodeSubscribePayload(
  opts = {},
) {
  const writer = new ProtoWriter()
  writer.bytes(
    1,
    opts.subscriber,
  )
  writer.string(
    2,
    opts.identifier,
  )
  writer.string(
    3,
    opts.topic,
  )
  writer.uint32(
    5,
    opts.duration || 0,
  )
  writer.string(
    6,
    opts.meta,
  )

  return encodeTransactionPayload(
    TransactionPayloadType.SUBSCRIBE,
    writer.finish(),
  )
}

function encodeUnsubscribePayload(
  opts = {},
) {
  const writer = new ProtoWriter()
  writer.bytes(
    1,
    opts.subscriber,
  )
  writer.string(
    2,
    opts.identifier,
  )
  writer.string(
    3,
    opts.topic,
  )

  return encodeTransactionPayload(
    TransactionPayloadType.UNSUBSCRIBE,
    writer.finish(),
  )
}

module.exports = {
  TransactionPayloadType,
  encodeTransactionPayload,
  decodeTransactionPayload,
  encodeSubscribePayload,
  encodeUnsubscribePayload,
}
