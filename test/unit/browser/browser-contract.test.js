// test/unit/browser/browser-contract.test.js
const { expect } = require('chai')
const BrowserCoordinator = require('../../../lib/browser/coordinator')
const BrowserChannel = require('../../../lib/browser/channel')
const BrowserSharedState = require('../../../lib/browser/shared-state')
const { SimBrowserWorld } = require('../../fakes/browser/sim-browser')

describe('BrowserContractSuite', () => {
  function makeCoordinator(world, id, startedAt) {
    const channel = new BrowserChannel({ impl: world.channel('newk:test') })
    const sharedState = new BrowserSharedState({ storage: world.storage, key: 'newk:test:state' })
    const clock = { now: () => startedAt }
    return new BrowserCoordinator({
      channel,
      sharedState,
      clock,
      surfaceId: id,
      transportHandler: async msg => ({ ok: true, cmd: msg.cmd, payload: msg.payload }),
    }).start()
  }

  it('elects one deterministic leader and follower proxies through it', async () => {
    const world = new SimBrowserWorld()
    const leader = makeCoordinator(world, 'a', 1)
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()
    expect(leader.surface.role).to.equal('leader')
    expect(follower.surface.role).to.equal('follower')
    const out = await follower.sendProxyRequest('status', { ok: true })
    expect(out.ok).to.equal(true)
    expect(out.data.payload.ok).to.equal(true)
  })

  it('re-elects after leader close and rejects stale shared state', async () => {
    const world = new SimBrowserWorld()
    const leader = makeCoordinator(world, 'a', 1)
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()
    leader.stop()
    world.storage.setItem('newk:test:state', { leaderId: 'a', epoch: 1, beatAt: -1000 })
    follower.evaluateRole(true)
    expect(follower.surface.role).to.equal('leader')
    expect(follower.surface.leaderId).to.equal('b')
  })
})
