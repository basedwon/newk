// test/unit/browser/browser-units.test.js
const { expect } = require('chai')
const BrowserElection = require('../../../lib/browser/election')
const BrowserHeartbeat = require('../../../lib/browser/heartbeat')
const BrowserSurfaceState = require('../../../lib/browser/surface-state')
const BrowserSharedState = require('../../../lib/browser/shared-state')
const BrowserChannel = require('../../../lib/browser/channel')
const BrowserCoordinator = require('../../../lib/browser/coordinator')
const { SimBrowserWorld } = require('../../fakes/browser/sim-browser')

describe('BrowserElection', () => {
  it('picks the lowest surfaceId deterministically', () => {
    const el = new BrowserElection()
    const leader = el.pickLeader([
      { surfaceId: 'c', startedAt: 1 },
      { surfaceId: 'a', startedAt: 9 },
      { surfaceId: 'b', startedAt: 1 },
    ])
    expect(leader.surfaceId).to.equal('a')
  })
  it('breaks surfaceId ties by startedAt', () => {
    const el = new BrowserElection()
    const leader = el.pickLeader([
      { surfaceId: 'a', startedAt: 50 },
      { surfaceId: 'a', startedAt: 10 },
    ])
    expect(leader.startedAt).to.equal(10)
  })
  it('returns null for an empty field', () => {
    expect(new BrowserElection().pickLeader([])).to.equal(null)
  })
})

describe('BrowserHeartbeat', () => {
  it('treats missing or stale beats as expired', () => {
    const hb = new BrowserHeartbeat({ timeoutMs: 300 })
    expect(hb.isExpired(0, 1000)).to.equal(true)
    expect(hb.isExpired(1000, 1200)).to.equal(false)
    expect(hb.isExpired(1000, 1400)).to.equal(true)
  })
})

describe('BrowserSurfaceState', () => {
  it('defaults to unknown role with empty known surfaces', () => {
    const s = new BrowserSurfaceState({ surfaceId: 'a' })
    expect(s.role).to.equal('unknown')
    expect(s.leaderEpoch).to.equal(0)
    expect(s.knownSurfaces).to.deep.equal({})
  })
})

describe('BrowserSharedState', () => {
  it('reads/writes/clears via the storage shim', () => {
    const world = new SimBrowserWorld()
    const shared = new BrowserSharedState({ storage: world.storage, key: 'k' })
    expect(shared.read()).to.equal(null)
    shared.write({ leaderId: 'a', epoch: 1 })
    expect(shared.read()).to.deep.equal({ leaderId: 'a', epoch: 1 })
    shared.clear()
    expect(shared.read()).to.equal(null)
  })
})

describe('BrowserChannel', () => {
  it('forwards post/subscribe to the impl and delivers to subscribers', () => {
    const world = new SimBrowserWorld()
    const chan = new BrowserChannel({ impl: world.channel('c') })
    const other = new BrowserChannel({ impl: world.channel('c') })
    const seen = []
    other.subscribe(m => seen.push(m))
    chan.post({ type: 'hi' })
    expect(seen).to.deep.equal([{ type: 'hi' }])
  })
})

describe('BrowserCoordinator', () => {
  function makeCoordinator(world, id, startedAt, opts = {}) {
    const channel = new BrowserChannel({ impl: world.channel('newk:test') })
    const sharedState = new BrowserSharedState({
      storage: world.storage,
      key: 'newk:test:state',
    })
    return new BrowserCoordinator({
      channel,
      sharedState,
      clock: { now: () => startedAt },
      surfaceId: id,
      transportHandler: async msg => ({
        ok: true,
        cmd: msg.cmd,
        payload: msg.payload,
      }),
      ...opts,
    }).start()
  }

  it('elects one leader; the other becomes follower and proxies requests', async () => {
    const world = new SimBrowserWorld()
    const leader = makeCoordinator(world, 'a', 1)
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()
    expect(leader.surface.role).to.equal('leader')
    expect(follower.surface.role).to.equal('follower')
    const out = await follower.sendProxyRequest('status', { v: 1 })
    expect(out.ok).to.equal(true)
    expect(out.data.payload.v).to.equal(1)
    expect(follower.pending.size).to.equal(0)
  })

  it('settles an unanswered follower proxy at its timeout', async () => {
    const world = new SimBrowserWorld()
    const timers = {
      task: null,
      setTimeout(fn, ms) {
        this.task = { fn, ms, cleared: false }
        return this.task
      },
      clearTimeout(task) {
        task.cleared = true
      },
      run() {
        this.task.fn()
      },
    }
    world.storage.setItem('newk:test:state', {
      leaderId: 'missing',
      epoch: 1,
      beatAt: 1,
    })
    const follower = makeCoordinator(world, 'b', 1, {
      proxyTimeoutMs: 25,
      setTimeout: timers.setTimeout.bind(timers),
      clearTimeout: timers.clearTimeout.bind(timers),
    })
    const pending = follower.sendProxyRequest('status', { ping: true })

    expect(follower.surface.role).to.equal('follower')
    expect(timers.task.ms).to.equal(25)
    timers.run()
    const out = await pending
    expect(out.code).to.equal('proxy_timeout')
    expect(follower.pending.size).to.equal(0)
  })

  it('a lone leader answers its own proxy request directly', async () => {
    const world = new SimBrowserWorld()
    const solo = makeCoordinator(world, 'a', 1)
    solo.heartbeatTick()
    expect(solo.surface.role).to.equal('leader')
    const out = await solo.sendProxyRequest('status', { ping: true })
    expect(out.ok).to.equal(true)
    expect(out.data.payload.ping).to.equal(true)
  })

  it('re-elects after leader close and bumps the epoch', async () => {
    const world = new SimBrowserWorld()
    const leader = makeCoordinator(world, 'a', 1)
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()
    const epochBefore = follower.surface.leaderEpoch
    leader.stop()
    world.storage.setItem('newk:test:state', { leaderId: 'a', epoch: epochBefore, beatAt: -1000 })
    follower.evaluateRole(true)
    expect(follower.surface.role).to.equal('leader')
    expect(follower.surface.leaderId).to.equal('b')
    expect(follower.surface.leaderEpoch).to.be.greaterThan(epochBefore)
  })

  it('settles old-leader work and serves new work after handoff', async () => {
    const world = new SimBrowserWorld()
    let release
    const waiting = new Promise(resolve => { release = resolve })
    const leader = makeCoordinator(world, 'a', 1, {
      transportHandler: async () => waiting,
    })
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()

    const pending = follower.sendProxyRequest('status', { before: true })
    expect(follower.pending.size).to.equal(1)
    leader.stop()

    const before = await pending
    expect(before.code).to.equal('leader_changed')
    expect(follower.surface.role).to.equal('leader')
    expect(follower.pending.size).to.equal(0)
    const after = await follower.sendProxyRequest('status', { after: true })
    expect(after.ok).to.equal(true)
    expect(after.data.payload.after).to.equal(true)

    release({ ok: true })
  })

  it('ignores heartbeats from a stale (lower) epoch', async () => {
    const world = new SimBrowserWorld()
    const leader = makeCoordinator(world, 'a', 1)
    const follower = makeCoordinator(world, 'b', 2)
    leader.heartbeatTick()
    follower.heartbeatTick()
    follower.surface.leaderEpoch = 9
    await follower.onMessage({ type: 'heartbeat', surfaceId: 'c', epoch: 1 })
    expect(follower.surface.leaderId).to.not.equal('c')
  })
})
