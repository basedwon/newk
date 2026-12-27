// lib/secure/x3dh.js

const {
  bytesToHex,
} = require('../bytes')
const crypto = require('./crypto')
const protocol = require('./protocol')

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

function copyKeyPair(pair) {
  return {
    publicKey: crypto.copy(pair.publicKey),
    privateKey: crypto.copy(pair.privateKey),
  }
}

function sameBytes(a, b) {
  return crypto.equal(a, b)
}

function requireExpectedKey(value) {
  if (!value)
    throw new Error('Expected sovereign public key required')
  return crypto.assertBytes(
    value,
    crypto.KEY_BYTES,
    'expected sovereign public key',
  )
}

function assertVersion(value) {
  if (value !== protocol.VERSION)
    throw new Error('Unsupported secure messaging version')
}

class X3DHIdentity {
  constructor(identity, opts = {}) {
    if (!identity)
      throw new Error('X3DHIdentity requires sovereign identity')

    Object.defineProperty(this, 'identity', {
      value: identity,
      enumerable: false,
      writable: false,
    })
    this.version = protocol.VERSION
    this.signedPrekeyId =
      opts.signedPrekeyId == null
        ? 1
        : Number(opts.signedPrekeyId)
    this.signedPrekeyExpiresAt =
      opts.signedPrekeyExpiresAt == null
        ? nowSeconds() + 7 * 24 * 60 * 60
        : Number(opts.signedPrekeyExpiresAt)

    const ik = crypto.curveKeyPair(opts.identitySeed)
    const spk = crypto.curveKeyPair(
      opts.signedPrekeySeed,
    )
    const oneTime = new Map()
    for (const item of opts.oneTimePrekeys || []) {
      const id = Number(item.id)
      oneTime.set(
        id,
        crypto.curveKeyPair(item.seed),
      )
    }

    Object.defineProperty(this, '_secret', {
      value: {
        ik,
        spk,
        oneTime,
        reserved: new Set(),
        seen: new Set(),
      },
      enumerable: false,
      writable: false,
    })
  }
  getSovereignPublicKey() {
    return crypto.identityPublicKey(
      this.identity,
    )
  }
  getIdentityAttestation() {
    const message =
      protocol.encodeIdentityBinding(
        this._secret.ik.publicKey,
      )
    return crypto.signIdentity(
      this.identity,
      message,
    )
  }
  getBundle(opts = {}) {
    const oneTime = [
      ...this._secret.oneTime.entries(),
    ]
      .filter(([id]) => {
        return !this._secret.reserved.has(id)
      })
      .sort((a, b) => a[0] - b[0])[0]

    if (
      oneTime &&
      opts.reserveOneTime === true
    ) {
      this._secret.reserved.add(
        oneTime[0],
      )
    }
    const bundle = {
      version: this.version,
      sovereignPublicKey:
        this.getSovereignPublicKey(),
      identityKey:
        crypto.copy(this._secret.ik.publicKey),
      identityAttestation:
        this.getIdentityAttestation(),
      signedPrekey: {
        id: this.signedPrekeyId,
        publicKey:
          crypto.copy(this._secret.spk.publicKey),
        signature:
          crypto.signCurve(
            this._secret.ik.privateKey,
            this._secret.spk.publicKey,
          ),
        expiresAt: this.signedPrekeyExpiresAt,
      },
      oneTimePrekey: oneTime
        ? {
            id: oneTime[0],
            publicKey:
              crypto.copy(oneTime[1].publicKey),
          }
        : null,
    }

    bundle.bundleAttestation =
      crypto.signIdentity(
        this.identity,
        protocol.encodeBundleBinding(bundle),
      )

    if (opts.withoutOneTime === true)
      bundle.oneTimePrekey = null

    return bundle
  }
  hasSeen(id) {
    return this._secret.seen.has(id)
  }
  remember(id) {
    this._secret.seen.add(id)
  }
  consumeOneTime(id) {
    if (id == null)
      return false
    const pair = this._secret.oneTime.get(
      Number(id),
    )
    if (!pair)
      throw new Error('One-time prekey unavailable')
    this._secret.oneTime.delete(Number(id))
    this._secret.reserved.delete(Number(id))
    crypto.wipe(pair.privateKey)
    return true
  }
  close() {
    crypto.wipe(
      this._secret.ik.privateKey,
      this._secret.spk.privateKey,
    )
    for (
      const pair of
      this._secret.oneTime.values()
    ) {
      crypto.wipe(pair.privateKey)
    }
    this._secret.oneTime.clear()
    this._secret.reserved.clear()
    this._secret.seen.clear()
    return true
  }
}

function verifyIdentityAttestation(
  publicKey,
  identityKey,
  signature,
) {
  return crypto.verifyIdentity(
    publicKey,
    protocol.encodeIdentityBinding(
      identityKey,
    ),
    signature,
  )
}

function verifyBundle(
  bundle,
  expectedSovereignPublicKey,
  opts = {},
) {
  if (!bundle)
    throw new Error('X3DH bundle required')

  assertVersion(bundle.version)

  const expected = requireExpectedKey(
    expectedSovereignPublicKey,
  )
  const sovereign = crypto.assertBytes(
    bundle.sovereignPublicKey,
    crypto.KEY_BYTES,
    'bundle sovereign public key',
  )
  if (!sameBytes(expected, sovereign))
    throw new Error('Sovereign identity mismatch')

  if (!verifyIdentityAttestation(
    sovereign,
    bundle.identityKey,
    bundle.identityAttestation,
  )) {
    throw new Error('Invalid X3DH identity attestation')
  }

  const spk = bundle.signedPrekey
  if (!spk)
    throw new Error('Signed prekey required')
  if (!crypto.verifyCurve(
    bundle.identityKey,
    spk.publicKey,
    spk.signature,
  )) {
    throw new Error('Invalid X3DH signed prekey')
  }

  if (!crypto.verifyIdentity(
    sovereign,
    protocol.encodeBundleBinding(bundle),
    bundle.bundleAttestation,
  )) {
    throw new Error('Invalid X3DH bundle attestation')
  }

  const now = opts.now == null
    ? nowSeconds()
    : Number(opts.now)
  if (Number(spk.expiresAt) < now)
    throw new Error('Stale X3DH signed prekey')

  if (bundle.oneTimePrekey) {
    crypto.assertBytes(
      bundle.oneTimePrekey.publicKey,
      crypto.KEY_BYTES,
      'one-time prekey',
    )
  }

  return true
}

function makeInitial(
  local,
  remoteBundle,
  opts = {},
) {
  const expected = requireExpectedKey(
    opts.remoteSovereignPublicKey,
  )
  verifyBundle(
    remoteBundle,
    expected,
    opts,
  )

  const ephemeral = crypto.curveKeyPair(
    opts.ephemeralSeed,
  )
  const oneTime =
    remoteBundle.oneTimePrekey || null
  const localSovereign =
    local.getSovereignPublicKey()
  const initial = {
    version: protocol.VERSION,
    senderSovereignPublicKey:
      localSovereign,
    senderIdentityKey:
      crypto.copy(local._secret.ik.publicKey),
    senderIdentityAttestation:
      local.getIdentityAttestation(),
    recipientSovereignPublicKey:
      crypto.copy(
        remoteBundle.sovereignPublicKey,
      ),
    recipientIdentityKey:
      crypto.copy(remoteBundle.identityKey),
    ephemeralKey:
      crypto.copy(ephemeral.publicKey),
    signedPrekeyId:
      Number(remoteBundle.signedPrekey.id),
    oneTimePrekeyId:
      oneTime ? Number(oneTime.id) : null,
  }
  const idBytes = protocol.bootstrapId(initial)
  initial.id = bytesToHex(idBytes)

  const parts = [
    crypto.sharedKey(
      local._secret.ik.privateKey,
      remoteBundle.signedPrekey.publicKey,
    ),
    crypto.sharedKey(
      ephemeral.privateKey,
      remoteBundle.identityKey,
    ),
    crypto.sharedKey(
      ephemeral.privateKey,
      remoteBundle.signedPrekey.publicKey,
    ),
  ]
  if (oneTime) {
    parts.push(
      crypto.sharedKey(
        ephemeral.privateKey,
        oneTime.publicKey,
      ),
    )
  }

  const rootKey = crypto.deriveX3DH(
    parts,
    protocol.X3DH_INFO,
  )
  for (const part of parts)
    crypto.wipe(part)
  crypto.wipe(ephemeral.privateKey)

  return {
    initial,
    sessionId: idBytes,
    associatedData:
      protocol.encodeAssociatedData(initial),
    secret: {
      rootKey,
      remoteRatchetPublic:
        crypto.copy(
          remoteBundle.signedPrekey.publicKey,
        ),
    },
  }
}

function assertInitialRecipient(local, initial) {
  const sovereign =
    local.getSovereignPublicKey()
  if (!sameBytes(
    sovereign,
    initial.recipientSovereignPublicKey,
  )) {
    throw new Error('Bootstrap recipient mismatch')
  }
  if (!sameBytes(
    local._secret.ik.publicKey,
    initial.recipientIdentityKey,
  )) {
    throw new Error('Bootstrap recipient key mismatch')
  }
  if (
    Number(initial.signedPrekeyId) !==
    local.signedPrekeyId
  ) {
    throw new Error('Signed prekey id mismatch')
  }
}

function respond(
  local,
  initial,
  opts = {},
) {
  if (!initial)
    throw new Error('X3DH initial message required')

  assertVersion(initial.version)
  const expected = requireExpectedKey(
    opts.remoteSovereignPublicKey,
  )
  if (!sameBytes(
    expected,
    initial.senderSovereignPublicKey,
  )) {
    throw new Error('Sovereign identity mismatch')
  }
  if (!verifyIdentityAttestation(
    expected,
    initial.senderIdentityKey,
    initial.senderIdentityAttestation,
  )) {
    throw new Error('Invalid X3DH identity attestation')
  }

  assertInitialRecipient(local, initial)

  const expectedId = bytesToHex(
    protocol.bootstrapId(initial),
  )
  if (initial.id !== expectedId)
    throw new Error('Bootstrap id mismatch')
  if (local.hasSeen(initial.id))
    throw new Error('Bootstrap replay rejected')

  const oneTimeId =
    initial.oneTimePrekeyId == null
      ? null
      : Number(initial.oneTimePrekeyId)
  const oneTime = oneTimeId == null
    ? null
    : local._secret.oneTime.get(oneTimeId)
  if (oneTimeId != null && !oneTime)
    throw new Error('One-time prekey unavailable')

  const parts = [
    crypto.sharedKey(
      local._secret.spk.privateKey,
      initial.senderIdentityKey,
    ),
    crypto.sharedKey(
      local._secret.ik.privateKey,
      initial.ephemeralKey,
    ),
    crypto.sharedKey(
      local._secret.spk.privateKey,
      initial.ephemeralKey,
    ),
  ]
  if (oneTime) {
    parts.push(
      crypto.sharedKey(
        oneTime.privateKey,
        initial.ephemeralKey,
      ),
    )
  }

  const rootKey = crypto.deriveX3DH(
    parts,
    protocol.X3DH_INFO,
  )
  for (const part of parts)
    crypto.wipe(part)

  local.remember(initial.id)
  if (oneTimeId != null)
    local.consumeOneTime(oneTimeId)

  return {
    sessionId:
      protocol.bootstrapId(initial),
    associatedData:
      protocol.encodeAssociatedData(initial),
    secret: {
      rootKey,
      localRatchetKeyPair:
        copyKeyPair(local._secret.spk),
    },
  }
}

module.exports = {
  X3DHIdentity,
  verifyBundle,
  makeInitial,
  respond,
}
