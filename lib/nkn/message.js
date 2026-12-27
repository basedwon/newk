// lib/nkn/message.js

const nacl = require('tweetnacl')
const { bytesToHex } = require('../bytes')

class NknMessage {
  constructor(opts = {}) {
    this.msgId = opts.msgId || bytesToHex(nacl.randomBytes(16))
    this.src = opts.src || null
    this.dst = opts.dst || null
    this.action = opts.action || null
    this.data = opts.data
    this.sentAt = opts.sentAt != null ? opts.sentAt : Date.now()
    this.attempt = opts.attempt || 1
    this.expectsReply = opts.expectsReply !== false
    this.correlationId = opts.correlationId || this.msgId
    this.meta = opts.meta || {}
    this.payload = opts.payload
    this.noReply = opts.noReply === true
  }
  static fromTransport(dst, payload, opts = {}, extra = {}) {
    const meta = opts.meta || {}
    return new this({
      ...extra,
      dst,
      payload,
      action: payload && payload.action || opts.action || null,
      data: payload && payload.data,
      msgId: meta.msgId || opts.msgId,
      correlationId: meta.correlationId || opts.correlationId,
      sentAt: meta.sentAt != null ? meta.sentAt
        : opts.sentAt != null ? opts.sentAt : extra.sentAt,
      attempt: meta.attempt || opts.attempt || 1,
      expectsReply: opts.noReply !== true,
      noReply: opts.noReply === true,
      meta,
    })
  }
  withAttempt(attempt) {
    return new this.constructor({
      ...this,
      attempt,
      meta: {
        ...(this.meta || {}),
        attempt,
        msgId: this.msgId,
        correlationId: this.correlationId,
      },
    })
  }
  toMeta() {
    return {
      ...(this.meta || {}),
      msgId: this.msgId,
      correlationId: this.correlationId,
      sentAt: this.sentAt,
      attempt: this.attempt,
    }
  }
}

module.exports = NknMessage
