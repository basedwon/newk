// lib/consensus/protocol.js

const PROTOCOL_VERSION = 1

function createEnvelope(opts = {}) {
  const envelope = {
    version: opts.version == null ? PROTOCOL_VERSION : opts.version,
    type: opts.type,
    groupId: opts.groupId,
    from: opts.from,
    to: opts.to || null,
    id: opts.id,
    correlationId: opts.correlationId || null,
    sentAt: opts.sentAt,
    payload: opts.payload == null ? null : opts.payload,
  }

  validateEnvelope(envelope)
  return envelope
}

function validateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object')
    throw new Error('consensus_envelope_required')
  if (envelope.version !== PROTOCOL_VERSION)
    throw new Error('consensus_protocol_version_unsupported')
  for (const key of ['type', 'groupId', 'from', 'id']) {
    if (!envelope[key] || typeof envelope[key] !== 'string')
      throw new Error(`consensus_envelope_${key}_required`)
  }
  if (envelope.to != null && typeof envelope.to !== 'string')
    throw new Error('consensus_envelope_to_invalid')
  if (envelope.correlationId != null &&
    typeof envelope.correlationId !== 'string')
    throw new Error('consensus_envelope_correlationId_invalid')
  if (envelope.sentAt != null && !Number.isFinite(envelope.sentAt))
    throw new Error('consensus_envelope_sentAt_invalid')
  return envelope
}

module.exports = {
  PROTOCOL_VERSION,
  createEnvelope,
  validateEnvelope,
}
