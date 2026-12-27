// lib/secure/double-ratchet.js

const {
  toBytes,
  concatBytes,
  bytesToHex,
} = require('../bytes')
const crypto = require('./crypto')
const protocol = require('./protocol')
const kdf = require('./ratchet-kdf')
const cipher = require('./ratchet-cipher')

const STATE_VERSION = 1
const DEFAULT_SKIPPED_RETENTION = 1000
const DEFAULT_REPLAY_WINDOW = 2048
const MAX_COUNTER = 0xffffffff

function copyKeyPair(pair) {
  if (!pair)
    return null
  return {
    publicKey: crypto.copy(
      crypto.assertBytes(
        pair.publicKey,
        crypto.KEY_BYTES,
        'ratchet public key',
      ),
    ),
    privateKey: crypto.copy(
      crypto.assertBytes(
        pair.privateKey,
        crypto.KEY_BYTES,
        'ratchet private key',
      ),
    ),
  }
}

function copySkipped(map) {
  const out = new Map()
  for (const [id, entry] of map || []) {
    out.set(id, {
      key: crypto.copy(entry.key),
      receivedAt: entry.receivedAt,
    })
  }
  return out
}

function copyReplay(map) {
  return new Map(map || [])
}

function cloneState(state) {
  return {
    rootKey: crypto.copy(state.rootKey),
    dhs: copyKeyPair(state.dhs),
    dhr: state.dhr
      ? crypto.copy(state.dhr)
      : null,
    cks: state.cks
      ? crypto.copy(state.cks)
      : null,
    ckr: state.ckr
      ? crypto.copy(state.ckr)
      : null,
    ns: state.ns,
    nr: state.nr,
    pn: state.pn,
    receives: state.receives,
    keyGeneration: state.keyGeneration,
    skipped: copySkipped(state.skipped),
    replay: copyReplay(state.replay),
  }
}

function wipeState(state) {
  if (!state)
    return
  crypto.wipe(
    state.rootKey,
    state.cks,
    state.ckr,
    state.dhs &&
      state.dhs.privateKey,
  )
  for (const entry of state.skipped.values())
    crypto.wipe(entry.key)
  state.skipped.clear()
  state.replay.clear()
}

function wipeRecord(record) {
  if (!record || !record.state)
    return
  const state = record.state
  crypto.wipe(
    state.rootKey,
    state.cks,
    state.ckr,
    state.dhs &&
      state.dhs.privateKey,
  )
  for (const entry of (
    Array.isArray(state.skipped)
      ? state.skipped
      : []
  )) {
    if (entry)
      crypto.wipe(entry.key)
  }
}

function sameKey(a, b) {
  if (!a || !b)
    return false
  return crypto.equal(a, b)
}

function skippedId(dh, n) {
  return `${bytesToHex(dh)}:${n}`
}

function assertCounter(value, name) {
  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_COUNTER
  ) {
    throw new Error(
      `${name} must be uint32`,
    )
  }
  return value
}

function assertIndex(value, name) {
  if (
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new Error(
      `${name} must be a non-negative safe integer`,
    )
  }
  return value
}

function assertLimit(value, name, min = 0) {
  if (
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    throw new Error(
      `${name} must be an integer >= ${min}`,
    )
  }
  return value
}

function copyOptionalKey(value, name) {
  if (value == null)
    return null
  return crypto.copy(
    crypto.assertBytes(
      value,
      crypto.KEY_BYTES,
      name,
    ),
  )
}

function restoreSkipped(entries, maxSkip) {
  if (!Array.isArray(entries))
    throw new Error('Invalid skipped-key record')
  if (entries.length > maxSkip)
    throw new Error('Skipped-key record exceeds limit')

  const out = new Map()
  try {
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry.id !== 'string' ||
        !entry.id
      ) {
        throw new Error('Invalid skipped-key record')
      }
      if (out.has(entry.id))
        throw new Error('Duplicate skipped-key record')

      out.set(entry.id, {
        key: crypto.copy(
          crypto.assertBytes(
            entry.key,
            crypto.KEY_BYTES,
            'skipped message key',
          ),
        ),
        receivedAt: assertIndex(
          entry.receivedAt,
          'skipped receivedAt',
        ),
      })
    }
    return out
  } catch (err) {
    for (const item of out.values())
      crypto.wipe(item.key)
    out.clear()
    throw err
  }
}

function restoreReplay(entries, maxReplay) {
  if (!Array.isArray(entries))
    throw new Error('Invalid replay record')
  if (entries.length > maxReplay)
    throw new Error('Replay record exceeds limit')

  const out = new Map()
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      !entry.id
    ) {
      throw new Error('Invalid replay record')
    }
    if (out.has(entry.id))
      throw new Error('Duplicate replay record')
    out.set(
      entry.id,
      assertIndex(
        entry.receivedAt,
        'replay receivedAt',
      ),
    )
  }
  return out
}

class DoubleRatchet {
  constructor(state, opts = {}) {
    if (!state)
      throw new Error('DoubleRatchet state required')

    this.version = protocol.VERSION
    this.maxSkip = assertLimit(
      opts.maxSkip == null
        ? protocol.MAX_SKIP
        : Number(opts.maxSkip),
      'maxSkip',
    )
    this.skippedRetention = assertLimit(
      opts.skippedRetention == null
        ? DEFAULT_SKIPPED_RETENTION
        : Number(opts.skippedRetention),
      'skippedRetention',
      1,
    )
    this.maxReplay = assertLimit(
      opts.maxReplay == null
        ? DEFAULT_REPLAY_WINDOW
        : Number(opts.maxReplay),
      'maxReplay',
      1,
    )
    this.sessionId = crypto.copy(
      crypto.assertBytes(
        opts.sessionId,
        crypto.KEY_BYTES,
        'session id',
      ),
    )
    this.associatedData = crypto.copy(
      toBytes(opts.associatedData),
    )
    this.generateKeyPair =
      opts.generateKeyPair ||
      (() => crypto.curveKeyPair())

    Object.defineProperty(this, '_state', {
      value: state,
      enumerable: false,
      writable: true,
    })
  }
  static initAlice(opts = {}) {
    const rootKey = crypto.copy(
      crypto.assertBytes(
        opts.rootKey,
        crypto.KEY_BYTES,
        'root key',
      ),
    )
    const remote = crypto.copy(
      crypto.assertBytes(
        opts.remoteRatchetPublic,
        crypto.KEY_BYTES,
        'remote ratchet public key',
      ),
    )
    const generate =
      opts.generateKeyPair ||
      (() => crypto.curveKeyPair())
    const dhs = copyKeyPair(generate(0))
    const dhOut = crypto.sharedKey(
      dhs.privateKey,
      remote,
    )
    const first = kdf.rootStep(
      rootKey,
      dhOut,
    )

    crypto.wipe(rootKey, dhOut)

    return new DoubleRatchet(
      {
        rootKey: first.rootKey,
        dhs,
        dhr: remote,
        cks: first.chainKey,
        ckr: null,
        ns: 0,
        nr: 0,
        pn: 0,
        receives: 0,
        keyGeneration: 1,
        skipped: new Map(),
        replay: new Map(),
      },
      {
        ...opts,
        generateKeyPair: generate,
      },
    )
  }
  static initBob(opts = {}) {
    return new DoubleRatchet(
      {
        rootKey: crypto.copy(
          crypto.assertBytes(
            opts.rootKey,
            crypto.KEY_BYTES,
            'root key',
          ),
        ),
        dhs: copyKeyPair(
          opts.localRatchetKeyPair,
        ),
        dhr: null,
        cks: null,
        ckr: null,
        ns: 0,
        nr: 0,
        pn: 0,
        receives: 0,
        keyGeneration: 0,
        skipped: new Map(),
        replay: new Map(),
      },
      opts,
    )
  }
  static fromSecretState(record, opts = {}) {
    if (
      !record ||
      record.stateVersion !== STATE_VERSION
    ) {
      throw new Error(
        'Unsupported ratchet state version',
      )
    }
    if (record.protocolVersion !== protocol.VERSION) {
      throw new Error(
        'Unsupported ratchet protocol version',
      )
    }

    const maxSkip = assertLimit(
      record.maxSkip,
      'maxSkip',
    )
    const skippedRetention = assertLimit(
      record.skippedRetention,
      'skippedRetention',
      1,
    )
    const maxReplay = assertLimit(
      record.maxReplay,
      'maxReplay',
      1,
    )
    const state = record.state
    if (!state)
      throw new Error('Ratchet state payload required')

    const restored = {
      rootKey: null,
      dhs: null,
      dhr: null,
      cks: null,
      ckr: null,
      ns: 0,
      nr: 0,
      pn: 0,
      receives: 0,
      keyGeneration: 0,
      skipped: new Map(),
      replay: new Map(),
    }

    try {
      restored.rootKey = crypto.copy(
        crypto.assertBytes(
          state.rootKey,
          crypto.KEY_BYTES,
          'root key',
        ),
      )
      restored.dhs = copyKeyPair(state.dhs)
      restored.dhr = copyOptionalKey(
        state.dhr,
        'remote ratchet public key',
      )
      restored.cks = copyOptionalKey(
        state.cks,
        'sending chain key',
      )
      restored.ckr = copyOptionalKey(
        state.ckr,
        'receiving chain key',
      )
      restored.ns = assertCounter(state.ns, 'ns')
      restored.nr = assertCounter(state.nr, 'nr')
      restored.pn = assertCounter(state.pn, 'pn')
      restored.receives = assertIndex(
        state.receives,
        'receives',
      )
      restored.keyGeneration = assertIndex(
        state.keyGeneration,
        'keyGeneration',
      )
      restored.skipped = restoreSkipped(
        state.skipped,
        maxSkip,
      )
      restored.replay = restoreReplay(
        state.replay,
        maxReplay,
      )

      return new DoubleRatchet(
        restored,
        {
          ...opts,
          maxSkip,
          skippedRetention,
          maxReplay,
          sessionId: record.sessionId,
          associatedData: record.associatedData,
        },
      )
    } catch (err) {
      wipeState(restored)
      throw err
    }
  }
  static wipeSecretState(record) {
    wipeRecord(record)
  }
  assertOpen() {
    if (!this._state)
      throw new Error('DoubleRatchet is closed')
  }
  newKeyPair(state) {
    const pair = copyKeyPair(
      this.generateKeyPair(
        state.keyGeneration,
      ),
    )
    state.keyGeneration += 1
    return pair
  }
  validateHeader(header) {
    if (!header)
      throw new Error('Ratchet header required')
    if (header.version !== this.version) {
      throw new Error(
        'Unsupported ratchet version',
      )
    }

    const sessionId = crypto.assertBytes(
      header.sessionId,
      crypto.KEY_BYTES,
      'session id',
    )
    if (!sameKey(sessionId, this.sessionId)) {
      throw new Error(
        'Ratchet session mismatch',
      )
    }

    crypto.assertBytes(
      header.dh,
      crypto.KEY_BYTES,
      'ratchet public key',
    )
    assertCounter(header.pn, 'pn')
    assertCounter(header.n, 'n')
    return true
  }
  header(state, n) {
    assertCounter(n, 'n')
    return {
      version: this.version,
      sessionId: crypto.copy(
        this.sessionId,
      ),
      dh: crypto.copy(
        state.dhs.publicKey,
      ),
      pn: assertCounter(state.pn, 'pn'),
      n,
    }
  }
  messageAD(header) {
    return concatBytes([
      this.associatedData,
      protocol.encodeRatchetHeader(
        header,
      ),
    ])
  }
  sendKey(state) {
    if (!state.cks) {
      throw new Error(
        'Sending chain is not initialized',
      )
    }
    if (state.ns >= MAX_COUNTER) {
      throw new Error(
        'Sending chain counter exhausted',
      )
    }

    const step = kdf.chainStep(state.cks)
    const n = state.ns
    crypto.wipe(state.cks)
    state.cks = step.chainKey
    state.ns += 1
    return {
      n,
      messageKey: step.messageKey,
    }
  }
  skipMessageKeys(state, until) {
    if (state.nr + this.maxSkip < until) {
      throw new Error(
        'Ratchet skip limit exceeded',
      )
    }
    if (!state.ckr)
      return

    while (state.nr < until) {
      if (state.skipped.size >= this.maxSkip) {
        throw new Error(
          'Ratchet skipped-key store full',
        )
      }

      const step = kdf.chainStep(state.ckr)
      crypto.wipe(state.ckr)
      state.ckr = step.chainKey
      state.skipped.set(
        skippedId(
          state.dhr,
          state.nr,
        ),
        {
          key: step.messageKey,
          receivedAt: state.receives,
        },
      )
      state.nr += 1
    }
  }
  dhRatchet(state, header) {
    state.pn = state.ns
    state.ns = 0
    state.nr = 0
    state.dhr = crypto.copy(header.dh)

    let dhOut = crypto.sharedKey(
      state.dhs.privateKey,
      state.dhr,
    )
    const receive = kdf.rootStep(
      state.rootKey,
      dhOut,
    )
    crypto.wipe(
      state.rootKey,
      state.ckr,
      dhOut,
      state.dhs.privateKey,
    )
    state.rootKey = receive.rootKey
    state.ckr = receive.chainKey
    state.dhs = this.newKeyPair(state)

    dhOut = crypto.sharedKey(
      state.dhs.privateKey,
      state.dhr,
    )
    const send = kdf.rootStep(
      state.rootKey,
      dhOut,
    )
    crypto.wipe(
      state.rootKey,
      state.cks,
      dhOut,
    )
    state.rootKey = send.rootKey
    state.cks = send.chainKey
  }
  receiveKey(state, header) {
    const id = skippedId(
      header.dh,
      header.n,
    )
    const skipped = state.skipped.get(id)
    if (skipped) {
      const messageKey = crypto.copy(
        skipped.key,
      )
      state.skipped.delete(id)
      crypto.wipe(skipped.key)
      return messageKey
    }

    if (
      state.dhr &&
      sameKey(header.dh, state.dhr) &&
      header.n < state.nr
    ) {
      throw new Error(
        'Ratchet replay rejected',
      )
    }

    if (!sameKey(header.dh, state.dhr)) {
      this.skipMessageKeys(
        state,
        header.pn,
      )
      this.dhRatchet(
        state,
        header,
      )
    }

    this.skipMessageKeys(
      state,
      header.n,
    )

    if (!state.ckr) {
      throw new Error(
        'Receiving chain is not initialized',
      )
    }

    const step = kdf.chainStep(state.ckr)
    crypto.wipe(state.ckr)
    state.ckr = step.chainKey
    state.nr += 1
    return step.messageKey
  }
  pruneSkipped(state) {
    for (const [id, entry] of state.skipped) {
      if (
        state.receives - entry.receivedAt <
        this.skippedRetention
      ) {
        continue
      }
      state.skipped.delete(id)
      crypto.wipe(entry.key)
    }
  }
  rememberReplay(state, header) {
    const id = skippedId(
      header.dh,
      header.n,
    )
    state.replay.set(
      id,
      state.receives,
    )

    while (state.replay.size > this.maxReplay) {
      const oldest = state.replay.keys().next()
      if (oldest.done)
        break
      state.replay.delete(oldest.value)
    }
  }
  encrypt(plaintext) {
    this.assertOpen()
    const candidate = cloneState(
      this._state,
    )
    let messageKey

    try {
      const next = this.sendKey(
        candidate,
      )
      messageKey = next.messageKey
      const header = this.header(
        candidate,
        next.n,
      )
      const ciphertext = cipher.encrypt(
        messageKey,
        plaintext,
        this.messageAD(header),
      )

      wipeState(this._state)
      this._state = candidate

      return {
        header,
        ciphertext,
      }
    } catch (err) {
      wipeState(candidate)
      throw err
    } finally {
      crypto.wipe(messageKey)
    }
  }
  decrypt(message) {
    this.assertOpen()
    if (!message || !message.header) {
      throw new Error(
        'Ratchet message required',
      )
    }

    this.validateHeader(message.header)

    const id = skippedId(
      message.header.dh,
      message.header.n,
    )
    if (this._state.replay.has(id)) {
      throw new Error(
        'Ratchet replay rejected',
      )
    }

    const candidate = cloneState(
      this._state,
    )
    let messageKey

    try {
      messageKey = this.receiveKey(
        candidate,
        message.header,
      )
      const plaintext = cipher.decrypt(
        messageKey,
        message.ciphertext,
        this.messageAD(message.header),
      )

      candidate.receives += 1
      this.rememberReplay(
        candidate,
        message.header,
      )
      this.pruneSkipped(candidate)

      wipeState(this._state)
      this._state = candidate
      return plaintext
    } catch (err) {
      wipeState(candidate)
      throw err
    } finally {
      crypto.wipe(messageKey)
    }
  }
  exportSecretState() {
    this.assertOpen()

    const skipped = [...this._state.skipped]
      .map(([id, entry]) => {
        return {
          id,
          key: crypto.copy(entry.key),
          receivedAt: entry.receivedAt,
        }
      })
      .sort((a, b) => a.id.localeCompare(b.id))

    const replay = [...this._state.replay]
      .map(([id, receivedAt]) => {
        return {
          id,
          receivedAt,
        }
      })

    return {
      stateVersion: STATE_VERSION,
      protocolVersion: this.version,
      sessionId: crypto.copy(this.sessionId),
      associatedData: crypto.copy(
        this.associatedData,
      ),
      maxSkip: this.maxSkip,
      skippedRetention:
        this.skippedRetention,
      maxReplay: this.maxReplay,
      state: {
        rootKey: crypto.copy(
          this._state.rootKey,
        ),
        dhs: copyKeyPair(
          this._state.dhs,
        ),
        dhr: this._state.dhr
          ? crypto.copy(this._state.dhr)
          : null,
        cks: this._state.cks
          ? crypto.copy(this._state.cks)
          : null,
        ckr: this._state.ckr
          ? crypto.copy(this._state.ckr)
          : null,
        ns: this._state.ns,
        nr: this._state.nr,
        pn: this._state.pn,
        receives: this._state.receives,
        keyGeneration:
          this._state.keyGeneration,
        skipped,
        replay,
      },
    }
  }
  fork() {
    const record = this.exportSecretState()
    try {
      return this.constructor.fromSecretState(
        record,
        {
          generateKeyPair:
            this.generateKeyPair,
        },
      )
    } finally {
      this.constructor.wipeSecretState(
        record,
      )
    }
  }
  publicState() {
    this.assertOpen()
    return {
      version: this.version,
      sessionId: bytesToHex(
        this.sessionId,
      ),
      dh: bytesToHex(
        this._state.dhs.publicKey,
      ),
      remoteDh: this._state.dhr
        ? bytesToHex(this._state.dhr)
        : null,
      ns: this._state.ns,
      nr: this._state.nr,
      pn: this._state.pn,
      skipped: this._state.skipped.size,
    }
  }
  close() {
    wipeState(this._state)
    this._state = null
    crypto.wipe(this.associatedData)
    return true
  }
}

DoubleRatchet.STATE_VERSION = STATE_VERSION
DoubleRatchet.DEFAULT_SKIPPED_RETENTION =
  DEFAULT_SKIPPED_RETENTION
DoubleRatchet.DEFAULT_REPLAY_WINDOW =
  DEFAULT_REPLAY_WINDOW

module.exports = DoubleRatchet
