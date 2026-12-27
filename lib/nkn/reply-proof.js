// lib/nkn/reply-proof.js

const nacl = require('tweetnacl')
const { sha256 } = require('@noble/hashes/sha256')
const { hmac } = require('@noble/hashes/hmac')
const codec = require('../wire/codec')
const {
  concatBytes,
  isBytes,
  toBytes,
  utf8ToBytes,
} = require('../bytes')

const VERSION = 1
const TYPE = 'nkn/reply-proof'
const SECRET_BYTES = 32
const TAG_BYTES = 32
const MAX_MSG_ID_BYTES = 128
const DOMAIN = utf8ToBytes('newk:nkn:reply-proof:v1\0')

function invalidReply() {
  const err = new Error('Invalid NKN reply')
  err.code = 'nkn_invalid_reply'
  return err
}

function valid(secret) {
  return isBytes(secret) && toBytes(secret).byteLength === SECRET_BYTES
}

function validMsgId(msgId) {
  return typeof msgId === 'string' &&
    msgId.trim().length > 0 &&
    utf8ToBytes(msgId).byteLength <= MAX_MSG_ID_BYTES
}

function copy(value) {
  return new Uint8Array(toBytes(value))
}

function input(payload, msgId) {
  return concatBytes([
    DOMAIN,
    codec.encode(msgId),
    payload,
  ])
}

function tag(secret, payload, msgId) {
  const key = copy(secret)
  try {
    return new Uint8Array(
      hmac(
        sha256,
        key,
        input(payload, msgId),
      ),
    )
  } finally {
    key.fill(0)
  }
}

function create() {
  return new Uint8Array(nacl.randomBytes(SECRET_BYTES))
}

function wrap(reply, secret, msgId) {
  if (!valid(secret) || !validMsgId(msgId))
    throw invalidReply()

  try {
    const payload = codec.encode({
      v: VERSION,
      type: TYPE,
      reply: reply === undefined ? null : reply,
    })
    return {
      payload,
      tag: tag(secret, payload, msgId),
    }
  } catch (err) {
    throw invalidReply()
  }
}

function isWrapper(value) {
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isBytes(value.payload) &&
    toBytes(value.payload).byteLength > 0 &&
    isBytes(value.tag) &&
    toBytes(value.tag).byteLength === TAG_BYTES
}

function isReplyBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return false
  const keys = Object.keys(body).sort()
  return keys.length === 3 &&
    keys[0] === 'reply' &&
    keys[1] === 'type' &&
    keys[2] === 'v' &&
    body.v === VERSION &&
    body.type === TYPE
}

function unwrap(value, secret, msgId) {
  if (!valid(secret) || !validMsgId(msgId) || !isWrapper(value))
    throw invalidReply()

  try {
    const payload = copy(value.payload)
    const received = copy(value.tag)
    const expected = tag(secret, payload, msgId)
    let authenticated
    try {
      authenticated = nacl.verify(expected, received)
    } finally {
      expected.fill(0)
      received.fill(0)
    }
    if (!authenticated)
      throw invalidReply()

    const body = codec.decode(payload)
    if (!isReplyBody(body))
      throw invalidReply()
    return body.reply
  } catch (err) {
    throw invalidReply()
  }
}

module.exports = {
  VERSION,
  TYPE,
  SECRET_BYTES,
  TAG_BYTES,
  create,
  valid,
  wrap,
  unwrap,
}
