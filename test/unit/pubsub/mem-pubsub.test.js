// test/unit/pubsub/mem-pubsub.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const MemTransport = require('../../../lib/transport/mem-transport')
const MemPubsub = require('../../../lib/pubsub/mem-pubsub')

async function world(key) {
  const registry = new Map()
  const topics = {}
  const ra = new Router()
  const rb = new Router()
  rb.route('topic/msg', async data => ({ ok: true, text: data.text }))
  const ta = await new MemTransport({ addr: 'a', router: ra, registry }).init()
  const tb = await new MemTransport({ addr: 'b', router: rb, registry }).init()
  const pa = await new MemPubsub({ identity: { getAddr: () => 'a' }, transport: ta, topics }).init()
  const pb = await new MemPubsub({ identity: { getAddr: () => 'b' }, transport: tb, topics }).init()
  return { ra, rb, ta, tb, pa, pb, topics }
}

describe('MemPubsub', () => {
  it('subscribe records addr+meta and getSubscribers returns entries', async () => {
    const { pa, pb } = await world()
    await pa.subscribe('room', { role: 'a' })
    await pb.subscribe('room', { role: 'b' })
    const subs = await pa.getSubscribers('room')
    expect(subs).to.have.length(2)
    const a = subs.find(s => s.addr === 'a')
    expect(a.meta).to.deep.equal({ role: 'a' })
  })
  it('getSubscribers withMeta:false returns addrs only', async () => {
    const { pa, pb } = await world()
    await pa.subscribe('room')
    await pb.subscribe('room')
    expect((await pa.getSubscribers('room', { withMeta: false })).sort()).to.deep.equal(['a', 'b'])
  })
  it('unsubscribe removes the addr and prunes empty topics', async () => {
    const { pa, topics } = await world()
    await pa.subscribe('room', { role: 'a' })
    expect(await pa.unsubscribe('room')).to.equal(true)
    expect(await pa.unsubscribe('room')).to.equal(false)
    expect(topics.room).to.equal(undefined)
  })
  it('publish skips self and fans out to other subscribers (cast)', async () => {
    const { pa, pb, ra } = await world()
    await pa.subscribe('room', { role: 'a' })
    await pb.subscribe('room', { role: 'b' })
    const out = await pa.publish('room', ra.encode('topic/msg', { text: 'hi' }))
    expect(out).to.have.length(1)
    expect(out[0].addr).to.equal('b')
    expect(out[0].result).to.equal(true)
  })
  it('publish awaitReply collects handler replies', async () => {
    const { pa, pb, ra } = await world()
    await pa.subscribe('room')
    await pb.subscribe('room')
    const out = await pa.publish('room', ra.encode('topic/msg', { text: 'yo' }), { awaitReply: true })
    expect(out).to.have.length(1)
    expect(out[0].result).to.deep.equal({ ok: true, text: 'yo' })
  })
  it('publish includeSelf delivers to the publisher too', async () => {
    const { ra: rA, ta, topics } = await world()
    rA.route('topic/msg', async data => ({ ok: true, self: data.text }))
    const pa = await new MemPubsub({ identity: { getAddr: () => 'a' }, transport: ta, topics }).init()
    await pa.subscribe('solo')
    const out = await pa.publish('solo', rA.encode('topic/msg', { text: 'me' }), { includeSelf: true, awaitReply: true })
    expect(out).to.have.length(1)
    expect(out[0].addr).to.equal('a')
  })
  it('throws when subscribing without an addr/identity', async () => {
    const p = await new MemPubsub({ topics: {} }).init()
    let err = null
    try { await p.subscribe('x') } catch (e) { err = e }
    expect(err.message).to.match(/requires addr or identity/)
  })
  it('isolates topic registries by registryKey', async () => {
    const pa = await new MemPubsub({ identity: { getAddr: () => 'a' }, registryKey: 'r1' }).init()
    const pb = await new MemPubsub({ identity: { getAddr: () => 'b' }, registryKey: 'r2' }).init()
    await pa.subscribe('room')
    expect(await pb.getSubscribers('room')).to.have.length(0)
  })
})
