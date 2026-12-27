// lib/nkn/native/protocol/sigchain.js

const {
  bytesToHex,
  concatBytes,
  hexToBytes,
  toBytes,
  utf8ToBytes,
} = require('../../../bytes')
const {
  PUBLIC_KEY_LENGTH,
} = require('./constants')
const {
  sha256Bytes,
} = require('../crypto/key')

function uintLE(value, size) {
  let number = Number(value)
  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new RangeError(
      'unsigned integer required',
    )
  }

  const out = new Uint8Array(size)
  for (let index = 0; index < size; index++) {
    out[index] = number % 256
    number = Math.floor(number / 256)
  }

  if (number !== 0)
    throw new RangeError('integer overflow')

  return out
}

function compactUint(value) {
  value = Number(value)
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 2 ** 48
  ) {
    throw new RangeError(
      'compact uint out of range',
    )
  }

  if (value < 0xfd)
    return Uint8Array.of(value)

  if (value <= 0xffff) {
    return concatBytes([
      Uint8Array.of(0xfd),
      uintLE(value, 2),
    ])
  }

  if (value <= 0xffffffff) {
    return concatBytes([
      Uint8Array.of(0xfe),
      uintLE(value, 4),
    ])
  }

  return concatBytes([
    Uint8Array.of(0xff),
    uintLE(value, 8),
  ])
}

function compactBytes(value) {
  const bytes = toBytes(value)
  return concatBytes([
    compactUint(bytes.length),
    bytes,
  ])
}

function uint32LE(value) {
  return uintLE(
    Number(value) >>> 0,
    4,
  )
}

function serializeSigChainMetadata(
  opts = {},
) {
  return concatBytes([
    uint32LE(opts.nonce || 0),
    uint32LE(opts.dataSize || 0),
    compactBytes(opts.blockHash),
    compactBytes(opts.srcId),
    compactBytes(opts.srcPubkey),
    compactBytes(opts.destId),
    compactBytes(opts.destPubkey),
  ])
}

function serializeSigChainElem(opts = {}) {
  return concatBytes([
    compactBytes(opts.id),
    compactBytes(opts.nextPubkey),
    Uint8Array.of(
      opts.mining ? 1 : 0,
    ),
  ])
}

function addrToId(addr) {
  return sha256Bytes(
    utf8ToBytes(
      String(addr || ''),
    ),
  )
}

function addrToPubkey(addr) {
  const parts =
    String(addr || '')
      .split('.')
  const hex =
    parts[parts.length - 1]
  const bytes = hexToBytes(hex)
  if (
    bytes.length !==
    PUBLIC_KEY_LENGTH
  ) {
    throw new Error(
      'NKN address public key must be 32 bytes',
    )
  }
  return bytes
}

function sigChainDigest(
  metadata,
  elem,
) {
  const digestOne =
    sha256Bytes(metadata)
  const digestTwo =
    sha256Bytes(
      concatBytes([
        digestOne,
        toBytes(elem),
      ]),
    )

  return {
    digestOne,
    digestTwo,
    digestOneHex:
      bytesToHex(digestOne),
    digestTwoHex:
      bytesToHex(digestTwo),
  }
}

function signSigChain(
  key,
  metadata,
  elem,
) {
  const digest =
    sigChainDigest(
      metadata,
      elem,
    )
  return {
    ...digest,
    signature:
      key.signDigest(
        digest.digestTwo,
      ),
  }
}

module.exports = {
  uint32LE,
  compactUint,
  compactBytes,
  serializeSigChainMetadata,
  serializeSigChainElem,
  addrToId,
  addrToPubkey,
  sigChainDigest,
  signSigChain,
}
