// lib/nkn/native/protocol/transaction.js

const {
  bytesToHex,
  concatBytes,
  hexToBytes,
  toBytes,
} = require('../../../bytes')
const {
  sha256Bytes,
} = require('../crypto/key')
const {
  decodeTransactionPayload,
} = require('./transaction-payload')
const {
  ProtoWriter,
  encodeVarint,
} = require('./protobuf')

const NKN_AMOUNT_UNIT = 100000000
const MAX_SAFE_UINT48 = 2 ** 48

function assertUint48(value, name) {
  const number = Number(value)
  if (
    !Number.isSafeInteger(number) ||
    number < 0 ||
    number > MAX_SAFE_UINT48
  ) {
    throw new RangeError(
      `${name} must be an unsigned 48-bit integer`,
    )
  }
  return number
}

function amountToInteger(value = '0') {
  const text = String(
    value == null ? '0' : value,
  ).trim()
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text)
  if (!match)
    throw new RangeError('NKN fee must be a positive decimal amount')

  const whole = Number(match[1])
  const fraction = (match[2] || '')
    .padEnd(8, '0')
    .slice(0, 8)
  const atoms =
    whole * NKN_AMOUNT_UNIT +
    Number(fraction || 0)
  return assertUint48(atoms, 'NKN fee')
}

function encodeUint32LE(value) {
  const number = Number(value)
  if (
    !Number.isInteger(number) ||
    number < 0 ||
    number > 0xffffffff
  ) {
    throw new RangeError('uint32 value required')
  }
  return Uint8Array.of(
    number & 0xff,
    (number >>> 8) & 0xff,
    (number >>> 16) & 0xff,
    (number >>> 24) & 0xff,
  )
}

function encodeUint64LE(value) {
  let number = assertUint48(value, 'uint64 value')
  const out = new Uint8Array(8)
  for (let i = 0; i < 6; i++) {
    out[i] = number % 256
    number = Math.floor(number / 256)
  }
  return out
}

function encodeCompactUint(value) {
  const number = assertUint48(value, 'compact uint')
  if (number < 0xfd)
    return Uint8Array.of(number)
  if (number <= 0xffff) {
    return Uint8Array.of(
      0xfd,
      number & 0xff,
      (number >>> 8) & 0xff,
    )
  }
  if (number <= 0xffffffff) {
    return concatBytes([
      Uint8Array.of(0xfe),
      encodeUint32LE(number),
    ])
  }
  return concatBytes([
    Uint8Array.of(0xff),
    encodeUint64LE(number),
  ])
}

function encodeVarBytes(value) {
  const bytes = toBytes(value)
  return concatBytes([
    encodeCompactUint(bytes.length),
    bytes,
  ])
}

function attributesToBytes(value) {
  if (value == null || value === '')
    return new Uint8Array(0)
  if (typeof value === 'string')
    return hexToBytes(value)
  return Uint8Array.from(toBytes(value))
}

function serializeUnsignedTransaction(opts = {}) {
  const payload =
    decodeTransactionPayload(opts.payload)
  const attrs = attributesToBytes(opts.attributes)
  const fee = opts.feeAtoms == null
    ? amountToInteger(opts.fee)
    : assertUint48(opts.feeAtoms, 'NKN fee')
  return concatBytes([
    encodeUint32LE(payload.type),
    encodeVarBytes(payload.data),
    encodeUint64LE(opts.nonce || 0),
    encodeUint64LE(fee),
    encodeVarBytes(attrs),
  ])
}

function encodeUint64Field(
  field,
  value,
  includeZero = false,
) {
  const number =
    assertUint48(value, 'protobuf uint64')
  if (number === 0 && !includeZero)
    return new Uint8Array(0)
  return concatBytes([
    encodeVarint(field * 8),
    encodeVarint(number),
  ])
}

function signatureRedeem(publicKey) {
  return concatBytes([
    Uint8Array.of(0x20),
    typeof publicKey === 'string'
      ? hexToBytes(publicKey)
      : toBytes(publicKey),
    Uint8Array.of(0xac),
  ])
}

function signatureParameter(signature) {
  return concatBytes([
    Uint8Array.of(0x40),
    typeof signature === 'string'
      ? hexToBytes(signature)
      : toBytes(signature),
  ])
}

function encodeProgram(code, parameter) {
  const writer = new ProtoWriter()
  writer.bytes(1, code)
  writer.bytes(2, parameter)
  return writer.finish()
}

class NknNativeTransaction {
  constructor(bytes, hash) {
    this.bytes = Uint8Array.from(bytes)
    this.hash = hash
  }
  serializeBinary() {
    return Uint8Array.from(this.bytes)
  }
}

function buildTransaction(opts = {}) {
  if (!opts.key ||
      typeof opts.key.signDigest !== 'function') {
    throw new Error('Native NKN transaction requires a signing key')
  }
  const nonce = assertUint48(
    opts.nonce || 0,
    'NKN nonce',
  )
  const fee = amountToInteger(opts.fee)
  const attributes =
    attributesToBytes(opts.attributes)
  const signingBytes =
    serializeUnsignedTransaction({
      payload: opts.payload,
      nonce,
      feeAtoms: fee,
      attributes,
    })
  const digest = sha256Bytes(signingBytes)
  const signature =
    opts.key.signDigest(digest)
  const code = signatureRedeem(
    opts.key.publicKey,
  )
  const parameter =
    signatureParameter(signature)

  const unsignedPayload = new ProtoWriter()
  unsignedPayload.bytes(1, opts.payload)
  const unsignedAttrs = new ProtoWriter()
  unsignedAttrs.bytes(4, attributes)
  const unsigned = concatBytes([
    unsignedPayload.finish(),
    encodeUint64Field(2, nonce),
    encodeUint64Field(3, fee, true),
    unsignedAttrs.finish(),
  ])

  const transaction = new ProtoWriter()
  transaction.bytes(1, unsigned)
  transaction.bytes(
    2,
    encodeProgram(code, parameter),
  )

  const hash = bytesToHex(
    sha256Bytes(
      sha256Bytes(signingBytes),
    ),
  )
  return new NknNativeTransaction(
    transaction.finish(),
    hash,
  )
}

module.exports = {
  NKN_AMOUNT_UNIT,
  NknNativeTransaction,
  amountToInteger,
  encodeUint32LE,
  encodeUint64LE,
  encodeCompactUint,
  encodeVarBytes,
  encodeUint64Field,
  serializeUnsignedTransaction,
  signatureRedeem,
  signatureParameter,
  buildTransaction,
}
