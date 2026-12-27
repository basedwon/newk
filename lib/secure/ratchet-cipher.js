// lib/secure/ratchet-cipher.js

const {
  cbc,
} = require('newk-noble-ciphers-v1/aes')
const {
  toBytes,
  concatBytes,
} = require('../bytes')
const crypto = require('./crypto')
const kdf = require('./ratchet-kdf')

const TAG_BYTES = 32
const BLOCK_BYTES = 16

function splitPacket(value) {
  const bytes = toBytes(value)
  if (
    bytes.byteLength <
    BLOCK_BYTES + TAG_BYTES
  ) {
    throw new Error(
      'Invalid secure ciphertext',
    )
  }

  return {
    ciphertext: bytes.slice(
      0,
      bytes.byteLength - TAG_BYTES,
    ),
    tag: bytes.slice(
      bytes.byteLength - TAG_BYTES,
    ),
  }
}

function encrypt(messageKey, plaintext, ad) {
  const keys =
    kdf.deriveMessageCipherKeys(messageKey)
  let ciphertext
  let tag

  try {
    ciphertext = cbc(
      keys.encryptionKey,
      keys.iv,
    ).encrypt(
      new Uint8Array(toBytes(plaintext)),
    )
    tag = kdf.authenticate(
      keys.authenticationKey,
      toBytes(ad),
      ciphertext,
    )
    return concatBytes([
      ciphertext,
      tag,
    ])
  } finally {
    crypto.wipe(
      keys.encryptionKey,
      keys.authenticationKey,
      keys.iv,
      keys.all,
      tag,
    )
  }
}

function decrypt(messageKey, packet, ad) {
  const {
    ciphertext,
    tag,
  } = splitPacket(packet)
  const keys =
    kdf.deriveMessageCipherKeys(messageKey)
  let expected

  try {
    expected = kdf.authenticate(
      keys.authenticationKey,
      toBytes(ad),
      ciphertext,
    )

    if (!crypto.equal(expected, tag)) {
      throw new Error(
        'Message authentication failed',
      )
    }

    try {
      return cbc(
        keys.encryptionKey,
        keys.iv,
      ).decrypt(ciphertext)
    } catch (err) {
      throw new Error(
        'Message authentication failed',
      )
    }
  } finally {
    crypto.wipe(
      keys.encryptionKey,
      keys.authenticationKey,
      keys.iv,
      keys.all,
      expected,
    )
  }
}

module.exports = {
  TAG_BYTES,
  BLOCK_BYTES,
  splitPacket,
  encrypt,
  decrypt,
}
