// lib/secure/ratchet-kdf.js

const {
  concatBytes,
} = require('../bytes')
const crypto = require('./crypto')
const protocol = require('./protocol')

const MESSAGE_INPUT = Uint8Array.of(0x01)
const CHAIN_INPUT = Uint8Array.of(0x02)

function rootStep(rootKey, dhOut) {
  const output = crypto.derive(
    crypto.assertBytes(
      dhOut,
      crypto.KEY_BYTES,
      'DH output',
    ),
    crypto.assertBytes(
      rootKey,
      crypto.KEY_BYTES,
      'root key',
    ),
    protocol.ROOT_INFO,
    crypto.KEY_BYTES * 2,
  )
  const nextRoot = output.slice(
    0,
    crypto.KEY_BYTES,
  )
  const chainKey = output.slice(
    crypto.KEY_BYTES,
  )
  crypto.wipe(output)
  return {
    rootKey: nextRoot,
    chainKey,
  }
}

function chainStep(chainKey) {
  const key = crypto.assertBytes(
    chainKey,
    crypto.KEY_BYTES,
    'chain key',
  )
  return {
    messageKey: crypto.mac(
      key,
      MESSAGE_INPUT,
    ),
    chainKey: crypto.mac(
      key,
      CHAIN_INPUT,
    ),
  }
}

function deriveMessageCipherKeys(messageKey) {
  const output = crypto.derive(
    crypto.assertBytes(
      messageKey,
      crypto.KEY_BYTES,
      'message key',
    ),
    crypto.ZERO_32,
    protocol.MESSAGE_INFO,
    80,
  )
  return {
    encryptionKey: output.slice(0, 32),
    authenticationKey: output.slice(32, 64),
    iv: output.slice(64, 80),
    all: output,
  }
}

function authenticate(authenticationKey, ad, ciphertext) {
  return crypto.mac(
    authenticationKey,
    concatBytes([
      ad,
      ciphertext,
    ]),
  )
}

module.exports = {
  MESSAGE_INPUT,
  CHAIN_INPUT,
  rootStep,
  chainStep,
  deriveMessageCipherKeys,
  authenticate,
}
