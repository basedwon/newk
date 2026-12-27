// test/unit/pubsub/nkn-pubsub-persist.test.js
const { expect } = require('chai')
const Store = require('../../../lib/core/store')
const Identity = require('../../../lib/core/identity')
const NknPubsubRuntime = require('../../../lib/nkn/pubsub')
const { SimChain, SimWallet } = require('../../fakes/nkn/sim-wallet')

async function makeRuntime(chain, opts = {}) {
  const identity = await new Identity({ id: opts.id || 'alice' }).init()
  const wallet = new SimWallet({ chain, addr: identity.getAddr() })
  const runtime = new NknPubsubRuntime({
    identity,
    wallet,
    store: await new Store().init(),
    subDuration: 100,
    renewBefore: 5,
    renewInterval: 0, // no real heartbeat in tests
    ...opts,
  })
  await runtime.init({})
  return { runtime, wallet, identity }
}

describe('NknPubsubRuntime (persistence + rendezvous)', () => {
  it('subscribes and reports subscribers with parsed meta', async () => {
    const chain = new SimChain()
    const { runtime } = await makeRuntime(chain)
    await runtime.subscribe('room.smoke', { role: 'a' })
    const subs = await runtime.getSubscribers('room.smoke', { withMeta: true })
    expect(subs).to.have.length(1)
    expect(subs[0].meta).to.deep.equal({ role: 'a' })
  })
  it('tracks expiry and renews a subscription nearing its block window', async () => {
    const chain = new SimChain()
    const { runtime } = await makeRuntime(chain)
    await runtime.subscribe('room.smoke', { role: 'a' }) // height 0, next 100
    expect(runtime.topics['room.smoke'].next).to.equal(100)

    // far from expiry → no renewal
    chain.advance(50)
    expect(await runtime.renew()).to.deep.equal([])

    // within renewBefore of expiry → renew, and the window slides forward
    chain.advance(45) // height 95, next(100) <= 95 + 5
    const renewed = await runtime.renew()
    expect(renewed).to.deep.equal(['room.smoke'])
    expect(runtime.topics['room.smoke'].next).to.equal(195) // 95 + 100
  })
  it('reports blocks-until-expiry via getSubscriptionExpiry', async () => {
    const chain = new SimChain()
    const { runtime } = await makeRuntime(chain)
    await runtime.subscribe('room.smoke', {})
    chain.advance(30)
    expect(await runtime.getSubscriptionExpiry('room.smoke')).to.equal(70) // 100 - 30
  })
  it('waitForSubscribers resolves once a peer joins (rendezvous)', async () => {
    const chain = new SimChain()
    const { runtime, identity } = await makeRuntime(chain)
    await runtime.subscribe('rendezvous.topic', { role: 'a' })
    const bob = await new Identity({ id: 'bob' }).init()
    // the injected sleep simulates bob subscribing between polls
    runtime.opts.sleep = async () => {
      chain.subscribe('rendezvous.topic', bob.getAddr(), { meta: '', expiresAt: 100 })
    }
    const list = await runtime.waitForSubscribers('rendezvous.topic', { min: 2, interval: 1 })
    expect(list.length).to.equal(2)
  })
  it('hashes topics consistently across subscribe/getSubscribers when configured', async () => {
    const chain = new SimChain()
    const { runtime } = await makeRuntime(chain, { hashTopics: true })
    await runtime.subscribe('our secret word', { role: 'a' })
    // raw word is not the on-chain topic
    expect(chain.topics['our secret word']).to.equal(undefined)
    const subs = await runtime.getSubscribers('our secret word')
    expect(subs.length).to.equal(1)
  })
})
