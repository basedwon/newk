// test/unit/core/identity.test.js
const { expect } = require('chai')
const Identity = require('../../../lib/core/identity')

describe('Identity (deep)', () => {
  it('derives seed/key/pubk/addr from a brain and round-trips seed<->key', async () => {
    const id = await new Identity({ id: 'alice', brain: 'secret brain' }).init()
    expect(id.seed).to.be.a('string').with.length(64)
    expect(id.key.publicKey).to.be.a('string')
    expect(id.pubk).to.equal(id.key.publicKey)
    expect(id.addr).to.match(/^alice\./)
    const rebuilt = await new Identity({ id: 'alice', seed: id.seed }).init()
    expect(rebuilt.key.publicKey).to.equal(id.key.publicKey)
    expect(rebuilt.addr).to.equal(id.addr)
  })
  it('is deterministic across two inits with same inputs', async () => {
    const a = await new Identity({ id: 'x', brain: 'same' }).init()
    const b = await new Identity({ id: 'x', brain: 'same' }).init()
    expect(a.addr).to.equal(b.addr)
  })
  it('builds addr as id-dot-publichex and pubhex alone when no id', async () => {
    const withId = await new Identity({ id: 'node', brain: 'b' }).init()
    const [prefix, hex] = withId.addr.split('.')
    expect(prefix).to.equal('node')
    expect(hex).to.match(/^[0-9a-f]+$/)
    const noId = await new Identity({ brain: 'b' }).init()
    expect(noId.addr).to.equal(hex)
  })
  it('accepts identifier as an alias for id', async () => {
    const id = await new Identity({ identifier: 'aliased', brain: 'b' }).init()
    expect(id.id).to.equal('aliased')
  })
  it('setId recomputes addr', async () => {
    const id = await new Identity({ brain: 'b' }).init()
    const hex = id.addr
    id.setId('renamed')
    expect(id.addr).to.equal(`renamed.${hex}`)
  })
  it('getPublicHex returns hex of the public key', async () => {
    const id = await new Identity({ id: 'a', brain: 'b' }).init()
    expect(id.getPublicHex()).to.match(/^[0-9a-f]+$/)
    expect(id.getPublicKey()).to.equal(id.pubk)
  })
  it('toJSON + clone preserve identity and apply overrides', async () => {
    const id = await new Identity({ id: 'a', brain: 'b', meta: { role: 'x' } }).init()
    const json = id.toJSON()
    expect(json.id).to.equal('a')
    expect(json.meta).to.deep.equal({ role: 'x' })
    const clone = await id.clone({ id: 'c' }).init()
    expect(clone.id).to.equal('c')
    expect(clone.key.publicKey).to.equal(id.key.publicKey)
  })
  it('copies meta defensively', async () => {
    const meta = { a: 1 }
    const id = await new Identity({ id: 'a', brain: 'b', meta }).init()
    id.meta.a = 99
    expect(meta.a).to.equal(1)
  })
})
