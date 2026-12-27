// lib/pubsub/topic.js
// NKN topics must match the chain rule below. A human-friendly word/phrase is
// hashed into a chain-legal, opaque-but-shareable topic id so two peers who
// agree on a word can rendezvous without leaking it on-chain.
const { Crypto } = require('../utils')

// ^[A-Za-z0-9][A-Za-z0-9-_.+]{2,254}$  (3..255 chars, restricted alphabet)
const TOPIC_RE = /^[A-Za-z0-9][A-Za-z0-9-_.+]{2,254}$/

function isValidTopic(topic) {
  return typeof topic === 'string' && TOPIC_RE.test(topic)
}

function assertTopic(topic) {
  if (!isValidTopic(topic))
    throw new Error(`Invalid NKN topic: ${topic} (must match ${TOPIC_RE})`)
  return topic
}

// Hash a word/phrase into a chain-legal topic. The default prefix keeps the
// first char alphabetic and namespaces hashed topics; length stays well within
// the 255 cap. A salt lets distinct apps derive distinct topics from the same
// word.
function hashTopic(input, opts = {}) {
  const prefix = opts.prefix != null ? opts.prefix : 'nk'
  const salt = opts.salt != null ? `${opts.salt}:` : ''
  const digest = Crypto.hash(`${salt}${String(input)}`)
  const len = opts.length || 40
  const topic = `${prefix}${digest.slice(0, len)}`
  return assertTopic(topic)
}

// Resolve a caller-supplied topic: hash it when asked (or when already invalid
// for the chain and hashing is allowed), otherwise validate and pass through.
function resolveTopic(topic, opts = {}) {
  if (opts.hash) return hashTopic(topic, opts)
  if (opts.hashInvalid && !isValidTopic(topic)) return hashTopic(topic, opts)
  return assertTopic(topic)
}

module.exports = { TOPIC_RE, isValidTopic, assertTopic, hashTopic, resolveTopic }
