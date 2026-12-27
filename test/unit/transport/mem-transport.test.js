// test/unit/transport/mem-transport.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const MemTransport = require('../../../lib/transport/mem-transport')

function setup() {
  const registry = new Map()
  const ra = new Router()
  const rb = new Router()
  rb.route('chat/ping', async data => ({ ok: true, text: data.text }))
  return { registry, ra, rb }
}

describe('MemTransport', () => {
  it('registers self in the shared registry on start and removes on stop', async () => {
    const { registry, ra } = setup()
    const a = await new MemTransport({ addr: 'a', router: ra, registry }).init()
    expect(registry.has('a')).to.equal(true)
    expect(a.connected).to.equal(true)
    await a.stop()
    expect(registry.has('a')).to.equal(false)
    expect(a.connected).to.equal(false)
  })
  it('reports peer presence via hasPeer/getPeer', async () => {
    const { registry, ra, rb } = setup()
    const a = await new MemTransport({ addr: 'a', router: ra, registry }).init()
    const b = await new MemTransport({ addr: 'b', router: rb, registry }).init()
    expect(a.hasPeer('b')).to.equal(true)
    expect(a.getPeer('b')).to.equal(b)
    expect(a.hasPeer('missing')).to.equal(false)
    expect(a.getPeer('missing')).to.equal(null)
  })
  it('send delivers and returns the handler reply', async () => {
    const { registry, ra, rb } = setup()
    const a = await new MemTransport({ addr: 'a', router: ra, registry }).init()
    await new MemTransport({ addr: 'b', router: rb, registry }).init()
    const out = await a.send('b', ra.encode('chat/ping', { text: 'hi' }))
    expect(out).to.deep.equal({ ok: true, text: 'hi' })
  })
  it('cast delivers fire-and-forget and resolves true', async () => {
    const { registry, ra, rb } = setup()
    let received = null
    rb.route('chat/note', async data => { received = data.text })
    const a = await new MemTransport({ addr: 'a', router: ra, registry }).init()
    await new MemTransport({ addr: 'b', router: rb, registry }).init()
    const out = await a.cast('b', ra.encode('chat/note', { text: 'yo' }))
    expect(out).to.equal(true)
    expect(received).to.equal('yo')
  })
  it('throws when the peer is not found', async () => {
    const { registry, ra } = setup()
    const a = await new MemTransport({ addr: 'a', router: ra, registry }).init()
    let err = null
    try { await a.send('ghost', ra.encode('chat/ping', { text: 'x' })) } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(err.message).to.match(/Peer not found: ghost/)
  })
  it('derives addr from identity when no explicit addr', async () => {
    const { registry, ra } = setup()
    const t = await new MemTransport({
      identity: { getAddr: () => 'derived' },
      router: ra,
      registry,
    }).init()
    expect(t.getSelfAddr()).to.equal('derived')
    expect(registry.has('derived')).to.equal(true)
  })
  it('isolates peers by registryKey', async () => {
    const ra = new Router()
    const rb = new Router()
    const a = await new MemTransport({ addr: 'a', router: ra, registryKey: 'world-1' }).init()
    const b = await new MemTransport({ addr: 'b', router: rb, registryKey: 'world-2' }).init()
    expect(a.hasPeer('b')).to.equal(false)
    await a.stop()
    await b.stop()
  })
})
