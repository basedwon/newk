// test/unit/wire/codec.test.js
const { expect } = require('chai')
const codec = require('../../../lib/wire/codec')
const {
  WireCodec,
  isBinary,
  createCodec,
} = require('../../../lib/wire/codec')
const browserEncode = require(
  'notepack.io/browser/encode',
)
const browserDecode = require(
  'notepack.io/browser/decode',
)

function browserCodec() {
  return createCodec({
    notepack: {
      encode: browserEncode,
      decode: browserDecode,
    },
  })
}

describe('WireCodec', () => {
  it('round-trips a transport frame to bytes and back', () => {
    const frame = {
      src: 'alice.seed',
      dst: 'bob.seed',
      payload: { action: 'chat/ping', data: { x: 1, list: [1, 2, 3] } },
      meta: { msgId: 'abc', attempt: 2 },
      noReply: false,
    }
    const bytes = codec.encode(frame)
    expect(isBinary(bytes)).to.equal(true)
    expect(bytes).to.be.an.instanceOf(Uint8Array)
    const out = codec.decode(bytes)
    expect(out).to.deep.equal(frame)
  })
  it('produces compact MessagePack, not JSON', () => {
    const frame = { action: 'a', data: { n: 1 } }
    const bytes = codec.encode(frame)
    const json = Buffer.from(JSON.stringify(frame))
    expect(bytes.length).to.be.below(json.length)
  })
  it('decode passes through non-binary values unchanged', () => {
    const obj = { action: 'x', data: {} }
    expect(codec.decode(obj)).to.equal(obj)
    expect(codec.decode(null)).to.equal(null)
    expect(codec.decode(undefined)).to.equal(undefined)
    expect(codec.decode('plain')).to.equal('plain')
  })
  it('decodes a Uint8Array view (not just Buffer)', () => {
    const bytes = codec.encode({ ok: true })
    const view = new Uint8Array(bytes)
    expect(codec.decode(view)).to.deep.equal({ ok: true })
  })
  it('round-trips nested bytes with browser notepack', () => {
    const c = browserCodec()
    const key = Uint8Array.from(
      { length: 32 },
      (_, index) => index,
    )
    const signature = new Uint8Array([
      9,
      8,
      7,
    ])
    const out = c.decode(c.encode({
      bundle: {
        sovereignPublicKey: key,
        nested: {
          signature,
        },
      },
    }))

    expect(
      new Uint8Array(
        out.bundle.sovereignPublicKey,
      ),
    ).to.deep.equal(key)
    expect(
      new Uint8Array(
        out.bundle.nested.signature,
      ),
    ).to.deep.equal(signature)
  })
  it('decodes browser binary from an offset view', () => {
    const c = browserCodec()
    const encoded = c.encode({
      key: new Uint8Array([
        1,
        2,
        3,
        4,
      ]),
    })
    const padded = new Uint8Array(
      encoded.byteLength + 6,
    )
    padded.set(encoded, 3)
    const view = padded.subarray(
      3,
      3 + encoded.byteLength,
    )
    const out = c.decode(view)

    expect(
      new Uint8Array(out.key),
    ).to.deep.equal(
      new Uint8Array([
        1,
        2,
        3,
        4,
      ]),
    )
  })
  it('isBinary recognizes Buffer, Uint8Array, ArrayBuffer', () => {
    expect(isBinary(Buffer.from([1]))).to.equal(true)
    expect(isBinary(new Uint8Array([1]))).to.equal(true)
    expect(isBinary(new ArrayBuffer(2))).to.equal(true)
    expect(isBinary({})).to.equal(false)
    expect(isBinary('s')).to.equal(false)
    expect(isBinary(null)).to.equal(false)
  })
  it('createCodec / WireCodec expose the encoder interface', () => {
    const c = createCodec()
    expect(c).to.be.an.instanceOf(WireCodec)
    const bytes = c.encode({ a: 1 })
    expect(c.decode(bytes)).to.deep.equal({ a: 1 })
  })
  it('encodes as a native Uint8Array', () => {
    const encoded = codec.encode({
      hello: 'world',
    })

    expect(encoded).to.be.instanceOf(Uint8Array)
    expect(
      Object.prototype.toString.call(encoded),
    ).to.equal('[object Uint8Array]')
  })
})
