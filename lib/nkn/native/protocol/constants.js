// lib/nkn/native/protocol/constants.js

const ClientMessageType = Object.freeze({
  OUTBOUND_MESSAGE: 0,
  INBOUND_MESSAGE: 1,
  RECEIPT: 2,
})

const CompressionType = Object.freeze({
  COMPRESSION_NONE: 0,
  COMPRESSION_ZLIB: 1,
})

const PayloadType = Object.freeze({
  BINARY: 0,
  TEXT: 1,
  ACK: 2,
  SESSION: 3,
})

const MESSAGE_ID_SIZE = 8
const MAX_CLIENT_MESSAGE_SIZE = 4000000
const NONCE_LENGTH = 24
const KEY_LENGTH = 32
const PUBLIC_KEY_LENGTH = 32
const SIGNATURE_LENGTH = 64
const SEED_LENGTH = 32

module.exports = {
  ClientMessageType,
  CompressionType,
  PayloadType,
  MESSAGE_ID_SIZE,
  MAX_CLIENT_MESSAGE_SIZE,
  NONCE_LENGTH,
  KEY_LENGTH,
  PUBLIC_KEY_LENGTH,
  SIGNATURE_LENGTH,
  SEED_LENGTH,
}
