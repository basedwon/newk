// test/unit/services/handshake.test.js
const { expect } = require('chai')
const { deriveTempIdentities, sharedSeedHandshake, rendezvousHandshake } = require('../../../lib/services/handshake')
const MemTransport = require('../../../lib/transport/mem-transport')
const MemPubsub = require('../../../lib/pubsub/mem-pubsub')
const Router = require('../../../lib/core/router')
const Identity = require('../../../lib/core/identity')

async function makeSide(id, registryKey) {
  const identity = await new Identity({ id }).init()
  const router = new Router()
  const transport = await new MemTransport({ identity, router, registryKey }).init()
  const pubsub = await new MemPubsub({ identity, transport, registryKey }).init()
  return { identity, router, transport, pubsub, real: { id, addr: identity.getAddr() } }
}

describe('handshake / shared-seed', () => {
  it('derives the same temp identities from the same seed (deterministic)', async () => {
    const a = await deriveTempIdentities('123456')
    const b = await deriveTempIdentities('123456')
    expect(a.alice.getAddr()).to.equal(b.alice.getAddr())
    expect(a.bob.getAddr()).to.equal(b.bob.getAddr())
    expect(a.alice.getAddr()).to.not.equal(a.bob.getAddr())
    const c = await deriveTempIdentities('654321')
    expect(c.alice.getAddr()).to.not.equal(a.alice.getAddr())
  })
  it('two sides swap real identities over a shared 6-digit seed', async () => {
    const seed = '482913'
    const registryKey = `hs-${Date.now()}`
    const aliceReal = { id: 'alice', addr: 'alice.realpub', pubk: 'AAA' }
    const bobReal = { id: 'bob', addr: 'bob.realpub', pubk: 'BBB' }
    const [aliceOut, bobOut] = await Promise.all([
      sharedSeedHandshake({ seed, role: 'alice', real: aliceReal, TransportClass: MemTransport, transportOpts: { registryKey }, timeout: 4000 }),
      sharedSeedHandshake({ seed, role: 'bob', real: bobReal, TransportClass: MemTransport, transportOpts: { registryKey }, timeout: 4000 }),
    ])
    // each side learns the OTHER's real identity
    expect(aliceOut.peer).to.deep.equal(bobReal)
    expect(bobOut.peer).to.deep.equal(aliceReal)
  })
  it('times out if the other side never shows up', async () => {
    let err = null
    try {
      await sharedSeedHandshake({ seed: 'solo01', role: 'alice', real: { id: 'a' }, TransportClass: MemTransport, transportOpts: { registryKey: `solo-${Date.now()}` }, timeout: 150, retryDelay: 20 })
    } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(err.message).to.match(/handshake timeout/)
  })
})

describe('handshake / rendezvous over pubsub', () => {
  it('two peers meet on a topic and swap real identities', async () => {
    const key = `rdv-${Date.now()}`
    const a = await makeSide('alice', key)
    const b = await makeSide('bob', key)
    const topic = 'rendezvous.room'
    const [aOut, bOut] = await Promise.all([
      rendezvousHandshake({ pubsub: a.pubsub, transport: a.transport, router: a.router, topic, real: a.real, interval: 10, timeout: 3000 }),
      rendezvousHandshake({ pubsub: b.pubsub, transport: b.transport, router: b.router, topic, real: b.real, interval: 10, timeout: 3000 }),
    ])
    const aLearned = aOut.map(r => r.info && r.info.id)
    const bLearned = bOut.map(r => r.info && r.info.id)
    expect(aLearned).to.include('bob')
    expect(bLearned).to.include('alice')
    await a.transport.stop(); await b.transport.stop()
  })
})
