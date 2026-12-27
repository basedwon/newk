// lib/secure/protocol.js

const {
  toBytes,
  concatBytes,
  utf8ToBytes,
  writeUint32BE,
} = require('../bytes')
const crypto = require('./crypto')

const VERSION = 1
const MAX_SKIP = 1000
const NO_PREKEY = 0xffffffff
const X3DH_INFO = utf8ToBytes(
  'newk/secure/x3dh/v1',
)
const ROOT_INFO = utf8ToBytes(
  'newk/secure/pairwise/v1/root',
)
const MESSAGE_INFO = utf8ToBytes(
  'newk/secure/pairwise/v1/message',
)
const IDENTITY_BINDING = utf8ToBytes(
  'newk/secure/x3dh/v1/identity',
)
const BUNDLE_BINDING = utf8ToBytes(
  'newk/secure/x3dh/v1/bundle',
)
const SESSION_DOMAIN = utf8ToBytes(
  'newk/secure/pairwise/v1/session',
)
const AD_DOMAIN = utf8ToBytes(
  'newk/secure/pairwise/v1/ad',
)

function u8(value) {
  return Uint8Array.of(Number(value) & 0xff)
}

function u32(value) {
  return writeUint32BE(value)
}

function key(value, name) {
  return crypto.assertBytes(
    value,
    crypto.KEY_BYTES,
    name,
  )
}

function signature(value, name) {
  return crypto.assertBytes(
    value,
    crypto.SIGNATURE_BYTES,
    name,
  )
}

function encodeIdentityBinding(identityKey) {
  return concatBytes([
    IDENTITY_BINDING,
    key(identityKey, 'identity key'),
  ])
}

function encodeBundleBinding(bundle) {
  const spk = bundle && bundle.signedPrekey
  if (!spk)
    throw new Error('Signed prekey required')

  return concatBytes([
    BUNDLE_BINDING,
    u8(bundle.version),
    key(
      bundle.sovereignPublicKey,
      'sovereign public key',
    ),
    key(bundle.identityKey, 'identity key'),
    u32(spk.id),
    key(spk.publicKey, 'signed prekey'),
    u32(spk.expiresAt),
  ])
}

function encodeInitialCore(initial) {
  return concatBytes([
    u8(initial.version),
    key(
      initial.senderSovereignPublicKey,
      'sender sovereign public key',
    ),
    key(
      initial.senderIdentityKey,
      'sender identity key',
    ),
    signature(
      initial.senderIdentityAttestation,
      'sender identity attestation',
    ),
    key(
      initial.recipientSovereignPublicKey,
      'recipient sovereign public key',
    ),
    key(
      initial.recipientIdentityKey,
      'recipient identity key',
    ),
    key(
      initial.ephemeralKey,
      'ephemeral key',
    ),
    u32(initial.signedPrekeyId),
    u32(
      initial.oneTimePrekeyId == null
        ? NO_PREKEY
        : initial.oneTimePrekeyId,
    ),
  ])
}

function bootstrapId(initial) {
  return crypto.hash(
    concatBytes([
      SESSION_DOMAIN,
      encodeInitialCore(initial),
    ]),
  )
}

function encodeAssociatedData(initial) {
  return concatBytes([
    AD_DOMAIN,
    u8(initial.version),
    key(
      initial.senderSovereignPublicKey,
      'sender sovereign public key',
    ),
    key(
      initial.recipientSovereignPublicKey,
      'recipient sovereign public key',
    ),
    key(
      initial.senderIdentityKey,
      'sender identity key',
    ),
    key(
      initial.recipientIdentityKey,
      'recipient identity key',
    ),
  ])
}

function encodeRatchetHeader(header) {
  const sessionId = crypto.assertBytes(
    header.sessionId,
    crypto.KEY_BYTES,
    'session id',
  )
  const dh = key(
    header.dh,
    'ratchet public key',
  )

  return concatBytes([
    u8(header.version),
    sessionId,
    dh,
    u32(header.pn),
    u32(header.n),
  ])
}

function copyPublic(value) {
  return new Uint8Array(toBytes(value))
}

module.exports = {
  VERSION,
  MAX_SKIP,
  NO_PREKEY,
  X3DH_INFO,
  ROOT_INFO,
  MESSAGE_INFO,
  encodeIdentityBinding,
  encodeBundleBinding,
  encodeInitialCore,
  encodeAssociatedData,
  encodeRatchetHeader,
  bootstrapId,
  copyPublic,
}
