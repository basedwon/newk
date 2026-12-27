// lib/group/credential.js

const {
  concatBytes,
  utf8ToBytes,
  bytesToText,
  readUint32BE,
  writeUint32BE,
  hexToBytes,
} = require('../bytes')
const crypto = require('../secure/crypto')

const VERSION = 1
const DOMAIN = utf8ToBytes(
  'newk/group/mls/v1/credential',
)

function publicKeyFromAddr(addr) {
  const value = String(addr || '')
  const tail = value.split('.').pop()
  if (!/^[0-9a-f]{64}$/i.test(tail)) {
    throw new Error(
      'MLS credential address must end in a public key',
    )
  }
  return hexToBytes(tail)
}

function binding(addr, mlsPublicKey) {
  const address = utf8ToBytes(String(addr))
  const key = crypto.assertBytes(
    mlsPublicKey,
    crypto.KEY_BYTES,
    'MLS signature public key',
  )

  return concatBytes([
    DOMAIN,
    Uint8Array.of(VERSION),
    writeUint32BE(address.byteLength),
    address,
    key,
  ])
}

function create(identity, mlsPublicKey) {
  if (!identity || !identity.getAddr) {
    throw new Error(
      'Newk sovereign identity required',
    )
  }
  const addr = identity.getAddr()
  const body = binding(
    addr,
    mlsPublicKey,
  )
  const signature = crypto.signIdentity(
    identity,
    body,
  )
  try {
    const address = utf8ToBytes(addr)
    return {
      credentialType: 'basic',
      identity: concatBytes([
        Uint8Array.of(VERSION),
        writeUint32BE(
          address.byteLength,
        ),
        address,
        mlsPublicKey,
        signature,
      ]),
    }
  } finally {
    crypto.wipe(signature)
  }
}

function parse(value) {
  const bytes = new Uint8Array(value)
  if (bytes.byteLength < 101) {
    throw new Error(
      'Invalid Newk MLS credential',
    )
  }
  if (bytes[0] !== VERSION) {
    throw new Error(
      'Unsupported Newk MLS credential version',
    )
  }

  const addressLength =
    readUint32BE(bytes, 1)
  const addressStart = 5
  const addressEnd =
    addressStart + addressLength
  const keyEnd =
    addressEnd + crypto.KEY_BYTES
  const signatureEnd =
    keyEnd + crypto.SIGNATURE_BYTES

  if (signatureEnd !== bytes.byteLength) {
    throw new Error(
      'Invalid Newk MLS credential length',
    )
  }

  return {
    version: VERSION,
    addr: bytesToText(
      bytes.slice(
        addressStart,
        addressEnd,
      ),
    ),
    mlsPublicKey: bytes.slice(
      addressEnd,
      keyEnd,
    ),
    signature: bytes.slice(
      keyEnd,
      signatureEnd,
    ),
  }
}

function verify(credential, mlsPublicKey) {
  try {
    if (
      !credential ||
      credential.credentialType !==
        'basic'
    ) {
      return false
    }

    const parsed = parse(
      credential.identity,
    )
    const key = crypto.assertBytes(
      mlsPublicKey,
      crypto.KEY_BYTES,
      'MLS signature public key',
    )
    if (
      !crypto.equal(
        parsed.mlsPublicKey,
        key,
      )
    ) {
      return false
    }

    const sovereignPublicKey =
      publicKeyFromAddr(parsed.addr)
    return crypto.verifyIdentity(
      sovereignPublicKey,
      binding(
        parsed.addr,
        parsed.mlsPublicKey,
      ),
      parsed.signature,
    )
  } catch (err) {
    return false
  }
}

function address(credential) {
  if (
    !credential ||
    credential.credentialType !== 'basic'
  ) {
    throw new Error(
      'Newk MLS basic credential required',
    )
  }
  return parse(
    credential.identity,
  ).addr
}

module.exports = {
  VERSION,
  DOMAIN,
  publicKeyFromAddr,
  binding,
  create,
  parse,
  verify,
  address,
}
