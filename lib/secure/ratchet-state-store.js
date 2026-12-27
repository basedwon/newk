// lib/secure/ratchet-state-store.js

const nacl = require('tweetnacl')
const codec = require('../wire/codec')
const {
  toBytes,
  bytesToHex,
  bytesToBase64,
  base64ToBytes,
  utf8ToBytes,
} = require('../bytes')
const crypto = require('./crypto')
const DoubleRatchet = require('./double-ratchet')

const STORAGE_VERSION = 1
const STORAGE_ALGORITHM = 'xsalsa20-poly1305'
const NONCE_BYTES = 24
const STORAGE_INFO = utf8ToBytes(
  'newk/secure/ratchet-storage/v1',
)

function assertStore(store) {
  if (
    !store ||
    typeof store.get !== 'function' ||
    typeof store.put !== 'function' ||
    typeof store.del !== 'function'
  ) {
    throw new Error(
      'RatchetStateStore requires get/put/del storage',
    )
  }
  return store
}

function assertEnvelope(envelope) {
  if (
    !envelope ||
    envelope.v !== STORAGE_VERSION ||
    envelope.alg !== STORAGE_ALGORITHM ||
    typeof envelope.nonce !== 'string' ||
    typeof envelope.data !== 'string'
  ) {
    throw new Error(
      'Unsupported ratchet storage envelope',
    )
  }
  return envelope
}

class RatchetStateStore {
  constructor(opts = {}) {
    this.store = assertStore(opts.store)
    this.closed = false
    this.randomBytes =
      opts.randomBytes ||
      crypto.randomBytes

    const key = crypto.copy(
      crypto.assertBytes(
        opts.storageKey,
        crypto.KEY_BYTES,
        'ratchet storage key',
      ),
    )
    Object.defineProperty(this, '_storageKey', {
      value: key,
      enumerable: false,
      writable: false,
    })
  }
  assertOpen() {
    if (this.closed)
      throw new Error('RatchetStateStore is closed')
  }
  keyOf(sessionId) {
    return bytesToHex(
      crypto.assertBytes(
        sessionId,
        crypto.KEY_BYTES,
        'session id',
      ),
    )
  }
  deriveKey(sessionId) {
    return crypto.derive(
      this._storageKey,
      crypto.assertBytes(
        sessionId,
        crypto.KEY_BYTES,
        'session id',
      ),
      STORAGE_INFO,
      crypto.KEY_BYTES,
    )
  }
  seal(record) {
    this.assertOpen()

    const sessionId = crypto.assertBytes(
      record.sessionId,
      crypto.KEY_BYTES,
      'session id',
    )
    const key = this.deriveKey(sessionId)
    const nonce = crypto.copy(
      crypto.assertBytes(
        this.randomBytes(NONCE_BYTES),
        NONCE_BYTES,
        'ratchet storage nonce',
      ),
    )
    const plaintext = codec.encode(record)
    let encrypted

    try {
      encrypted = nacl.secretbox(
        new Uint8Array(plaintext),
        nonce,
        key,
      )
      return {
        v: STORAGE_VERSION,
        alg: STORAGE_ALGORITHM,
        nonce: bytesToBase64(nonce),
        data: bytesToBase64(encrypted),
      }
    } finally {
      crypto.wipe(
        key,
        plaintext,
      )
    }
  }
  openEnvelope(envelope, sessionId) {
    this.assertOpen()
    assertEnvelope(envelope)

    const nonce = base64ToBytes(envelope.nonce)
    const encrypted = base64ToBytes(envelope.data)
    if (nonce.byteLength !== NONCE_BYTES) {
      throw new Error(
        'Ratchet state authentication failed',
      )
    }

    const expectedSession = crypto.assertBytes(
      sessionId,
      crypto.KEY_BYTES,
      'session id',
    )
    const key = this.deriveKey(expectedSession)
    let plaintext

    try {
      plaintext = nacl.secretbox.open(
        encrypted,
        nonce,
        key,
      )
      if (!plaintext) {
        throw new Error(
          'Ratchet state authentication failed',
        )
      }

      const record = codec.decode(
        new Uint8Array(plaintext),
      )
      if (
        !record ||
        !crypto.equal(
          toBytes(record.sessionId),
          expectedSession,
        )
      ) {
        DoubleRatchet.wipeSecretState(record)
        throw new Error(
          'Ratchet state authentication failed',
        )
      }
      return record
    } finally {
      crypto.wipe(
        key,
        plaintext,
      )
    }
  }
  async save(ratchet) {
    this.assertOpen()
    if (
      !ratchet ||
      typeof ratchet.exportSecretState !==
        'function'
    ) {
      throw new Error(
        'RatchetStateStore requires DoubleRatchet',
      )
    }

    const record = ratchet.exportSecretState()
    try {
      const envelope = this.seal(record)
      await this.store.put(
        this.keyOf(record.sessionId),
        envelope,
      )
      return envelope
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  }
  async load(sessionId, opts = {}) {
    this.assertOpen()

    const key = this.keyOf(sessionId)
    const envelope = await this.store.get(key)
    if (envelope == null)
      return null

    const record = this.openEnvelope(
      envelope,
      sessionId,
    )
    try {
      return DoubleRatchet.fromSecretState(
        record,
        opts,
      )
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  }
  async remove(sessionId) {
    this.assertOpen()
    return this.store.del(
      this.keyOf(sessionId),
    )
  }
  status() {
    return {
      open: !this.closed,
      version: STORAGE_VERSION,
      algorithm: STORAGE_ALGORITHM,
    }
  }
  close() {
    if (this.closed)
      return true
    crypto.wipe(this._storageKey)
    this.closed = true
    return true
  }
}

RatchetStateStore.STORAGE_VERSION =
  STORAGE_VERSION
RatchetStateStore.STORAGE_ALGORITHM =
  STORAGE_ALGORITHM

module.exports = RatchetStateStore
