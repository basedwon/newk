// test/unit/wire/chunker.test.js
const { expect } = require('chai')
const Chunker = require('../../../lib/wire/chunker')
const codec = require('../../../lib/wire/codec')

describe('Chunker', () => {
  it('splits and reassembles in order', () => {
    const c = new Chunker({ chunkSize: 4 })
    const data = Buffer.from('hello world!!') // 13 bytes -> 4 chunks
    const frames = c.split(data, 'id1')
    expect(frames.length).to.equal(4)
    let out = null
    for (const f of frames) out = c.feed(f) || out
    expect(new TextDecoder().decode(out.bytes)).to.equal('hello world!!')
  })
  it('reassembles out of order and ignores duplicates', () => {
    const c = new Chunker({ chunkSize: 4 })
    const frames = c.split(Buffer.from('abcdefghij'), 'id2') // 10 -> 3 chunks
    expect(c.feed(frames[2])).to.equal(null)
    expect(c.feed(frames[0])).to.equal(null)
    expect(c.feed(frames[0])).to.equal(null) // duplicate, still incomplete
    const out = c.feed(frames[1])
    expect(new TextDecoder().decode(out.bytes)).to.equal('abcdefghij')
  })
  it('single small payload makes one chunk', () => {
    const c = new Chunker({ chunkSize: 1000 })
    const frames = c.split(Buffer.from('tiny'))
    expect(frames.length).to.equal(1)
    expect(
      new TextDecoder().decode(c.feed(frames[0]).bytes),
    ).to.equal('tiny')
  })
  it('passes through a non-chunk frame', () => {
    const c = new Chunker()
    const raw = codec.encode({ hello: 'there' })
    const out = c.feed(raw)
    expect(out.passthrough).to.equal(raw)
  })
  it('sweeps stale partials past TTL', () => {
    let t = 0
    const c = new Chunker({ chunkSize: 4, ttlMs: 100, clock: { now: () => t } })
    c.feed(c.split(Buffer.from('abcdefgh'), 'id3')[0]) // partial
    expect(c.pending.size).to.equal(1)
    t = 200
    c.sweep()
    expect(c.pending.size).to.equal(0)
  })
})
