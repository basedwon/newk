// lib/nkn/native/crypto/key.js

const { sha256 } = require('@noble/hashes/sha256')
const ed2curve = require('ed2curve')
const nacl = require('tweetnacl')
const {
  bytesToHex,
  hexToBytes,
  toBytes,
} = require('../../../bytes')
const {
  NONCE_LENGTH,
  PUBLIC_KEY_LENGTH,
  SEED_LENGTH,
  SIGNATURE_LENGTH,
} = require('../protocol/constants')

function exactBytes(value, length, name) {
  const bytes =
    typeof value === 'string'
      ? hexToBytes(value)
      : toBytes(value)
  if (bytes.length !== length) {
    throw new RangeError(
      name + ' must be ' +
      length + ' bytes',
    )
  }
  return Uint8Array.from(bytes)
}

function sha256Bytes(value) {
  return Uint8Array.from(
    sha256(toBytes(value)),
  )
}

function sha256Hex(value) {
  return bytesToHex(
    sha256Bytes(value),
  )
}

class NknNativeKey {
  constructor(seed) {
    const seedBytes =
      exactBytes(
        seed,
        SEED_LENGTH,
        'NKN seed',
      )
    const pair =
      nacl.sign.keyPair.fromSeed(
        seedBytes,
      )

    this.publicBytes =
      Uint8Array.from(
        pair.publicKey,
      )
    this.signingSecret =
      Uint8Array.from(
        pair.secretKey,
      )

    const curveSecret =
      ed2curve.convertSecretKey(
        this.signingSecret,
      )
    if (!curveSecret) {
      this.signingSecret.fill(0)
      seedBytes.fill(0)
      throw new Error(
        'unable to convert NKN secret key',
      )
    }

    this.curveSecret =
      Uint8Array.from(curveSecret)
    this.publicKey =
      bytesToHex(this.publicBytes)
    this.closed = false
    pair.secretKey.fill(0)
    seedBytes.fill(0)
  }
  assertOpen() {
    if (this.closed)
      throw new Error('NKN key is closed')
  }
  signDigest(digest) {
    this.assertOpen()
    const bytes =
      exactBytes(
        digest,
        32,
        'NKN signing digest',
      )
    const signature =
      nacl.sign.detached(
        bytes,
        this.signingSecret,
      )
    return bytesToHex(signature)
  }
  verifyDigest(
    digest,
    signature,
    publicKey = this.publicBytes,
  ) {
    const bytes =
      exactBytes(
        digest,
        32,
        'NKN signing digest',
      )
    const sig =
      exactBytes(
        signature,
        SIGNATURE_LENGTH,
        'NKN signature',
      )
    const pub =
      exactBytes(
        publicKey,
        PUBLIC_KEY_LENGTH,
        'NKN public key',
      )
    return nacl.sign.detached.verify(
      bytes,
      sig,
      pub,
    )
  }
  sharedKey(publicKey) {
    this.assertOpen()
    const edPublic =
      exactBytes(
        publicKey,
        PUBLIC_KEY_LENGTH,
        'NKN public key',
      )
    const curvePublic =
      ed2curve.convertPublicKey(
        edPublic,
      )
    if (!curvePublic) {
      throw new Error(
        'unable to convert NKN public key',
      )
    }

    return Uint8Array.from(
      nacl.box.before(
        curvePublic,
        this.curveSecret,
      ),
    )
  }
  encrypt(message, publicKey, opts = {}) {
    this.assertOpen()
    const nonce =
      opts.nonce == null
        ? nacl.randomBytes(
          NONCE_LENGTH,
        )
        : exactBytes(
          opts.nonce,
          NONCE_LENGTH,
          'NKN nonce',
        )
    const shared =
      this.sharedKey(publicKey)
    const encrypted =
      nacl.secretbox(
        toBytes(message),
        nonce,
        shared,
      )
    shared.fill(0)

    return {
      message:
        Uint8Array.from(encrypted),
      nonce:
        Uint8Array.from(nonce),
    }
  }
  decrypt(
    message,
    nonce,
    publicKey,
  ) {
    this.assertOpen()
    const shared =
      this.sharedKey(publicKey)
    const opened =
      nacl.secretbox.open(
        toBytes(message),
        exactBytes(
          nonce,
          NONCE_LENGTH,
          'NKN nonce',
        ),
        shared,
      )
    shared.fill(0)

    if (!opened) {
      throw new Error(
        'NKN payload authentication failed',
      )
    }

    return Uint8Array.from(opened)
  }
  snapshot() {
    return {
      publicKey: this.publicKey,
      closed: this.closed,
    }
  }
  close() {
    if (this.closed)
      return

    this.signingSecret.fill(0)
    this.curveSecret.fill(0)
    this.closed = true
  }
}

module.exports = {
  NknNativeKey,
  exactBytes,
  sha256Bytes,
  sha256Hex,
}
