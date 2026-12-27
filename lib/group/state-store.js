// lib/group/state-store.js

const nacl = require('tweetnacl')
const {
  concatBytes,
  utf8ToBytes,
  bytesToBase64,
  base64ToBytes,
} = require('../bytes')
const crypto = require('../secure/crypto')

const VERSION = 1
const ALGORITHM = 'xsalsa20-poly1305'
const NONCE_BYTES = 24
const INFO = utf8ToBytes(
  'newk/group/mls/v1/storage',
)

function assertStore(store) {
  if (
    !store ||
    typeof store.get !== 'function' ||
    typeof store.put !== 'function' ||
    typeof store.del !== 'function'
  ) {
    throw new Error(
      'GroupStateStore requires get/put/del storage',
    )
  }
  return store
}

class GroupStateStore {
  constructor(opts = {}) {
    this.store = assertStore(opts.store)
    this.randomBytes =
      opts.randomBytes ||
      crypto.randomBytes
    this.closed = false

    Object.defineProperty(this, '_key', {
      value: crypto.copy(
        crypto.assertBytes(
          opts.storageKey,
          crypto.KEY_BYTES,
          'group storage key',
        ),
      ),
      enumerable: false,
      writable: false,
    })
  }
  assertOpen() {
    if (this.closed) {
      throw new Error(
        'GroupStateStore is closed',
      )
    }
  }
  keyOf(scope, id) {
    return [
      String(scope),
      String(id),
    ].join(':')
  }
  recordSalt(scope, id) {
    return crypto.hash(
      concatBytes([
        utf8ToBytes(String(scope)),
        Uint8Array.of(0),
        utf8ToBytes(String(id)),
      ]),
    )
  }
  deriveKey(scope, id) {
    const salt = this.recordSalt(
      scope,
      id,
    )
    try {
      return crypto.derive(
        this._key,
        salt,
        INFO,
        crypto.KEY_BYTES,
      )
    } finally {
      crypto.wipe(salt)
    }
  }
  seal(scope, id, plaintext) {
    this.assertOpen()
    const key = this.deriveKey(
      scope,
      id,
    )
    const nonce = crypto.copy(
      crypto.assertBytes(
        this.randomBytes(NONCE_BYTES),
        NONCE_BYTES,
        'group storage nonce',
      ),
    )
    const bytes = crypto.copy(plaintext)

    try {
      const encrypted = nacl.secretbox(
        bytes,
        nonce,
        key,
      )
      return {
        v: VERSION,
        alg: ALGORITHM,
        nonce: bytesToBase64(nonce),
        data: bytesToBase64(encrypted),
      }
    } finally {
      crypto.wipe(
        key,
        nonce,
        bytes,
      )
    }
  }
  open(scope, id, envelope) {
    this.assertOpen()
    if (
      !envelope ||
      envelope.v !== VERSION ||
      envelope.alg !== ALGORITHM
    ) {
      throw new Error(
        'Unsupported MLS storage envelope',
      )
    }

    const nonce =
      base64ToBytes(envelope.nonce)
    if (
      nonce.byteLength !== NONCE_BYTES
    ) {
      throw new Error(
        'MLS storage authentication failed',
      )
    }

    const key = this.deriveKey(
      scope,
      id,
    )
    try {
      const plaintext =
        nacl.secretbox.open(
          base64ToBytes(envelope.data),
          nonce,
          key,
        )
      if (!plaintext) {
        throw new Error(
          'MLS storage authentication failed',
        )
      }
      return new Uint8Array(plaintext)
    } finally {
      crypto.wipe(
        key,
        nonce,
      )
    }
  }
  async save(scope, id, bytes) {
    this.assertOpen()
    const envelope = this.seal(
      scope,
      id,
      bytes,
    )
    await this.store.put(
      this.keyOf(scope, id),
      envelope,
    )
    return envelope
  }
  async load(scope, id) {
    this.assertOpen()
    const envelope =
      await this.store.get(
        this.keyOf(scope, id),
      )
    if (envelope == null)
      return null
    return this.open(
      scope,
      id,
      envelope,
    )
  }
  async remove(scope, id) {
    this.assertOpen()
    return this.store.del(
      this.keyOf(scope, id),
    )
  }
  status() {
    return {
      open: !this.closed,
      version: VERSION,
      algorithm: ALGORITHM,
    }
  }
  close() {
    if (this.closed)
      return true
    crypto.wipe(this._key)
    this.closed = true
    return true
  }
}

GroupStateStore.VERSION = VERSION
GroupStateStore.ALGORITHM = ALGORITHM

module.exports = GroupStateStore
