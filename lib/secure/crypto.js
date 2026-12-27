// lib/secure/crypto.js

const nacl = require('tweetnacl')
const curve = require('curve25519-js')
const { sha256 } = require('@noble/hashes/sha256')
const { hmac } = require('@noble/hashes/hmac')
const { hkdf } = require('@noble/hashes/hkdf')
const {
  toBytes,
  concatBytes,
  base64ToBytes,
} = require('../bytes')

const KEY_BYTES = 32
const SIGNATURE_BYTES = 64
const ZERO_32 = new Uint8Array(KEY_BYTES)

function copy(value) {
  return new Uint8Array(toBytes(value))
}

function assertBytes(value, size, name) {
  const bytes = toBytes(value)
  if (bytes.byteLength !== size)
    throw new Error(`${name} must be ${size} bytes`)
  return bytes
}

function randomBytes(size = KEY_BYTES) {
  return new Uint8Array(nacl.randomBytes(size))
}

function curveKeyPair(seed = randomBytes()) {
  const input = copy(
    assertBytes(seed, KEY_BYTES, 'curve seed'),
  )
  try {
    const pair = curve.generateKeyPair(input)
    return {
      publicKey: copy(pair.public),
      privateKey: copy(pair.private),
    }
  } finally {
    wipe(input)
  }
}

function sharedKey(privateKey, publicKey) {
  const sk = copy(
    assertBytes(
      privateKey,
      KEY_BYTES,
      'curve private key',
    ),
  )
  const pk = copy(
    assertBytes(
      publicKey,
      KEY_BYTES,
      'curve public key',
    ),
  )
  try {
    return copy(curve.sharedKey(sk, pk))
  } finally {
    wipe(sk)
  }
}

function signCurve(privateKey, message) {
  const sk = copy(
    assertBytes(
      privateKey,
      KEY_BYTES,
      'curve private key',
    ),
  )
  try {
    return copy(
      curve.sign(
        sk,
        copy(message),
      ),
    )
  } finally {
    wipe(sk)
  }
}

function verifyCurve(publicKey, message, signature) {
  const pk = assertBytes(
    publicKey,
    KEY_BYTES,
    'curve public key',
  )
  const sig = assertBytes(
    signature,
    SIGNATURE_BYTES,
    'curve signature',
  )
  return curve.verify(
    copy(pk),
    copy(message),
    copy(sig),
  )
}

function identityPrivateKey(identity) {
  const key = identity &&
    identity.key &&
    identity.key.privateKey
  if (!key)
    throw new Error('Sovereign identity private key required')
  return assertBytes(
    base64ToBytes(key),
    64,
    'sovereign identity private key',
  )
}

function identityPublicKey(identity) {
  const key = identity &&
    identity.key &&
    identity.key.publicKey
  if (!key)
    throw new Error('Sovereign identity public key required')
  return assertBytes(
    base64ToBytes(key),
    KEY_BYTES,
    'sovereign identity public key',
  )
}

function signIdentity(identity, message) {
  const sk = copy(identityPrivateKey(identity))
  try {
    return copy(
      nacl.sign.detached(
        copy(message),
        sk,
      ),
    )
  } finally {
    wipe(sk)
  }
}

function verifyIdentity(publicKey, message, signature) {
  const pk = assertBytes(
    publicKey,
    KEY_BYTES,
    'sovereign identity public key',
  )
  const sig = assertBytes(
    signature,
    SIGNATURE_BYTES,
    'sovereign identity signature',
  )
  return nacl.sign.detached.verify(
    copy(message),
    copy(sig),
    copy(pk),
  )
}

function hash(value) {
  return copy(sha256(copy(value)))
}

function mac(key, value) {
  return copy(
    hmac(
      sha256,
      copy(key),
      copy(value),
    ),
  )
}

function derive(ikm, salt, info, length = KEY_BYTES) {
  return copy(
    hkdf(
      sha256,
      copy(ikm),
      copy(salt),
      copy(info),
      length,
    ),
  )
}

function equal(a, b) {
  const left = toBytes(a)
  const right = toBytes(b)
  if (left.byteLength !== right.byteLength)
    return false
  return nacl.verify(copy(left), copy(right))
}

function wipe(...values) {
  for (const value of values) {
    if (value instanceof Uint8Array)
      value.fill(0)
  }
}

function deriveX3DH(parts, info) {
  const material = concatBytes([
    new Uint8Array(KEY_BYTES).fill(0xff),
    ...parts.map(copy),
  ])
  try {
    return derive(
      material,
      ZERO_32,
      info,
      KEY_BYTES,
    )
  } finally {
    wipe(material)
  }
}

module.exports = {
  KEY_BYTES,
  SIGNATURE_BYTES,
  ZERO_32,
  copy,
  assertBytes,
  randomBytes,
  curveKeyPair,
  sharedKey,
  signCurve,
  verifyCurve,
  identityPublicKey,
  signIdentity,
  verifyIdentity,
  hash,
  mac,
  derive,
  deriveX3DH,
  equal,
  wipe,
}
