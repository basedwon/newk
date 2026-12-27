// test/unit/nkn/reply-proof.test.js

const { expect } = require('chai')
const { sha256 } = require('@noble/hashes/sha256')
const { hmac } = require('@noble/hashes/hmac')
const {
  bytesToHex,
  concatBytes,
  utf8ToBytes,
} = require('../../../lib/bytes')
const codec = require('../../../lib/wire/codec')
const proof = require('../../../lib/nkn/reply-proof')

const DOMAIN = utf8ToBytes('newk:nkn:reply-proof:v1\0')

function secret(value = 7) {
  return new Uint8Array(32).fill(value)
}

function signed(body, key, msgId) {
  const payload = codec.encode(body)
  const input = concatBytes([
    DOMAIN,
    codec.encode(msgId),
    payload,
  ])
  return {
    payload,
    tag: new Uint8Array(hmac(sha256, key, input)),
  }
}

function expectInvalid(fn) {
  try {
    fn()
    expect.fail('Expected invalid NKN reply')
  } catch (err) {
    expect(err.code).to.equal('nkn_invalid_reply')
  }
}

function mutate(value, index = 0) {
  const out = new Uint8Array(value)
  out[index] ^= 1
  return out
}

describe('NKN reply proof', () => {
  it('creates fresh 32-byte capabilities', () => {
    const first = proof.create()
    const second = proof.create()

    expect(first).to.be.instanceOf(Uint8Array)
    expect(first).to.have.length(proof.SECRET_BYTES)
    expect(proof.valid(first)).to.equal(true)
    expect(bytesToHex(first)).to.not.equal(bytesToHex(second))
  })
  it('matches the pinned reply-proof HMAC vector', () => {
    const wrapped = proof.wrap(
      { ok: true, text: 'reply' },
      secret(),
      'msg-01',
    )

    expect(bytesToHex(wrapped.payload)).to.equal(
      '83a17601a474797065af6e6b6e2f7265706c792d70726f6f66' +
      'a57265706c7982a26f6bc3a474657874a57265706c79',
    )
    expect(bytesToHex(wrapped.tag)).to.equal(
      'fb39567270d135bbf3dd5f02a49522d7c566c92dd55a1965d805723b39f86511',
    )
    expect(proof.unwrap(wrapped, secret(), 'msg-01')).to.deep.equal({
      ok: true,
      text: 'reply',
    })
  })
  it('wraps reply bytes and normalizes an undefined reply to null', () => {
    const key = secret()
    const wrapped = proof.wrap(undefined, key, 'm1')

    expect(wrapped.payload).to.be.instanceOf(Uint8Array)
    expect(wrapped.tag).to.be.instanceOf(Uint8Array)
    expect(wrapped).to.not.have.property('secret')
    expect(proof.unwrap(wrapped, key, 'm1')).to.equal(null)
  })
  it('rejects malformed capability, message ID, and wrapper lengths', () => {
    const key = secret()
    const wrapped = proof.wrap({ ok: true }, key, 'm1')

    expect(proof.valid(new Uint8Array(31))).to.equal(false)
    expect(proof.valid(7)).to.equal(false)
    expectInvalid(() => proof.wrap({}, key, 1))
    expectInvalid(() => proof.unwrap(wrapped, key, 1))
    expectInvalid(() => proof.unwrap({
      payload: wrapped.payload,
      tag: new Uint8Array(31),
    }, key, 'm1'))
    expectInvalid(() => proof.unwrap({
      payload: 'not bytes',
      tag: wrapped.tag,
    }, key, 'm1'))
  })
  it('rejects unsupported authenticated response versions and types', () => {
    const key = secret()
    const wrongVersion = signed({
      v: 2,
      type: proof.TYPE,
      reply: null,
    }, key, 'm1')
    const wrongType = signed({
      v: proof.VERSION,
      type: 'nkn/other-proof',
      reply: null,
    }, key, 'm1')

    expectInvalid(() => proof.unwrap(wrongVersion, key, 'm1'))
    expectInvalid(() => proof.unwrap(wrongType, key, 'm1'))
  })
  it('fails closed for a forged or mutated tag and payload', () => {
    const key = secret()
    const wrapped = proof.wrap({ ok: true }, key, 'm1')

    expectInvalid(() => proof.unwrap({
      payload: wrapped.payload,
      tag: new Uint8Array(32),
    }, key, 'm1'))
    expectInvalid(() => proof.unwrap({
      payload: wrapped.payload,
      tag: mutate(wrapped.tag),
    }, key, 'm1'))
    expectInvalid(() => proof.unwrap({
      payload: mutate(wrapped.payload),
      tag: wrapped.tag,
    }, key, 'm1'))
  })
  it('rejects a proof replayed under another secret or message ID', () => {
    const wrapped = proof.wrap({ ok: true }, secret(7), 'm1')

    expectInvalid(() => proof.unwrap(wrapped, secret(8), 'm1'))
    expectInvalid(() => proof.unwrap(wrapped, secret(7), 'm2'))
  })
})
