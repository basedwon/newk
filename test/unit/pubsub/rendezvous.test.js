// test/unit/pubsub/rendezvous.test.js
const { expect } = require('chai')
const Identity = require('../../../lib/core/identity')
const MemPubsub = require('../../../lib/pubsub/mem-pubsub')

async function makePubsub(id, registryKey) {
  const identity = await new Identity({ id }).init()
  const ps = new MemPubsub({ identity, registryKey, transport: { send: async () => true, cast: async () => true } })
  await ps.init({})
  return ps
}

describe('BasePubsub.waitForSubscribers (rendezvous)', () => {
  it('resolves once min subscribers are present', async () => {
    const key = 'rendezvous-test'
    const alice = await makePubsub('alice', key)
    const bob = await makePubsub('bob', key)
    await alice.subscribe('topic.x', { role: 'a' })
    // bob joins between polls via the injected sleep
    const list = await alice.waitForSubscribers('topic.x', {
      min: 2,
      interval: 1,
      sleep: async () => { await bob.subscribe('topic.x', { role: 'b' }) },
    })
    expect(list.length).to.equal(2)
  })
  it('times out when peers never appear', async () => {
    const alice = await makePubsub('alice', 'rendezvous-timeout')
    let err = null
    try {
      await alice.waitForSubscribers('empty.topic', { min: 2, interval: 1, timeout: 1, sleep: async () => {} })
    } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(err.message).to.match(/rendezvous timeout/)
  })
})
