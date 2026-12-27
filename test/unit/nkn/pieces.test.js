// test/unit/nkn/pieces.test.js
const { expect } = require('chai')
const NknMessage = require('../../../lib/nkn/message')
const NknRetryPolicy = require('../../../lib/nkn/retry-policy')
const NknDedupeCache = require('../../../lib/nkn/dedupe-cache')
const NknNodeMemory = require('../../../lib/nkn/node-memory')
const NknConnectProfile = require('../../../lib/nkn/connect-profile')
const NknRuntimeState = require('../../../lib/nkn/runtime-state')

describe('NknMessage', () => {
  it('keeps a stable msgId across attempts and toMeta carries it', () => {
    const msg = NknMessage.fromTransport('bob', { action: 'chat/ping', data: { t: 1 } }, {
      meta: { correlationId: 'c1' },
    }, { src: 'alice' })
    expect(msg.withAttempt(1).msgId).to.equal(msg.withAttempt(5).msgId)
    const meta = msg.withAttempt(3).toMeta()
    expect(meta.msgId).to.equal(msg.msgId)
    expect(meta.attempt).to.equal(3)
    expect(meta.correlationId).to.equal('c1')
  })
  it('derives action/data from payload and defaults expectsReply', () => {
    const msg = NknMessage.fromTransport('bob', { action: 'a/b', data: { x: 1 } }, {}, { src: 'me' })
    expect(msg.action).to.equal('a/b')
    expect(msg.data).to.deep.equal({ x: 1 })
    expect(msg.dst).to.equal('bob')
    expect(msg.src).to.equal('me')
    expect(msg.expectsReply).to.equal(true)
    expect(msg.noReply).to.equal(false)
  })
  it('honors noReply opt', () => {
    const msg = NknMessage.fromTransport('bob', { action: 'a', data: {} }, { noReply: true }, { src: 'me' })
    expect(msg.noReply).to.equal(true)
    expect(msg.expectsReply).to.equal(false)
  })
  it('respects a preassigned msgId from meta', () => {
    const msg = NknMessage.fromTransport('bob', { action: 'a', data: {} }, { meta: { msgId: 'fixed' } }, { src: 'me' })
    expect(msg.msgId).to.equal('fixed')
  })
  it('different routes produce different msgIds', () => {
    const base = { data: {} }
    const m1 = new NknMessage({ src: 'a', dst: 'b', action: 'x', sentAt: 1, correlationId: 'k' })
    const m2 = new NknMessage({ src: 'a', dst: 'b', action: 'y', sentAt: 1, correlationId: 'k' })
    expect(m1.msgId).to.not.equal(m2.msgId)
  })
})

describe('NknRetryPolicy', () => {
  it('normalizes aliases and defaults', () => {
    const p = new NknRetryPolicy({ numSubClients: 2, maxSubClients: 8, subClientStep: 2 })
    expect(p.initialNumSubClients).to.equal(2)
    expect(p.maxNumSubClients).to.equal(8)
    expect(p.escalationStep).to.equal(2)
    expect(p.sendTimeoutMs).to.equal(5000)
    expect(p.sendRetryCount).to.equal(1)
    expect(p.reconnectAfterSendFailures).to.equal(2)
  })
  it('matches the NKN SDK response timeout default', () => {
    const p = new NknRetryPolicy()
    expect(p.sendTimeoutMs).to.equal(5000)
  })
  it('escalates sub-client count but caps at max', () => {
    const p = new NknRetryPolicy({ maxSubClients: 4, subClientStep: 2 })
    expect(p.nextNumSubClients(1)).to.equal(3)
    expect(p.nextNumSubClients(3)).to.equal(4)
    expect(p.nextNumSubClients(4)).to.equal(4)
  })
  it('scales connect delay by round and caps at max', () => {
    const p = new NknRetryPolicy({ retryDelay: 100, retryDelayMax: 250 })
    expect(p.connectDelay(1)).to.equal(100)
    expect(p.connectDelay(2)).to.equal(200)
    expect(p.connectDelay(9)).to.equal(250)
  })
  it('respects explicit send policy overrides', () => {
    const p = new NknRetryPolicy({
      sendRetryCount: 0,
      sendTimeoutMs: 750,
    })
    expect(p.sendRetryCount).to.equal(0)
    expect(p.sendTimeoutMs).to.equal(750)
  })
})

describe('NknDedupeCache', () => {
  function clockAt(ref) { return { now: () => ref.t } }
  it('stores and reports seen msgIds', () => {
    const ref = { t: 1000 }
    const c = new NknDedupeCache({ clock: clockAt(ref), ttlMs: 500 })
    c.set('m1', { handled: true })
    expect(c.has('m1')).to.equal(true)
    expect(c.get('m1').handled).to.equal(true)
    expect(c.has('m2')).to.equal(false)
  })
  it('expires entries after the TTL', () => {
    const ref = { t: 1000 }
    const c = new NknDedupeCache({ clock: clockAt(ref), ttlMs: 500 })
    c.set('m1')
    ref.t = 1499
    expect(c.has('m1')).to.equal(true)
    ref.t = 1501
    expect(c.has('m1')).to.equal(false)
  })
  it('bounds memory to maxEntries (oldest evicted)', () => {
    const ref = { t: 0 }
    const c = new NknDedupeCache({ clock: clockAt(ref), ttlMs: 100000, maxEntries: 2 })
    c.set('a'); c.set('b'); c.set('c')
    expect(c.has('a')).to.equal(false)
    expect(c.has('b')).to.equal(true)
    expect(c.has('c')).to.equal(true)
  })
})

describe('NknNodeMemory', () => {
  it('requires rpcAddr via from()', () => {
    expect(NknNodeMemory.from({})).to.equal(null)
    expect(NknNodeMemory.from({ rpcAddr: 'rpc://a' })).to.be.instanceOf(NknNodeMemory)
  })
  it('merge dedupes by rpcAddr keeping freshest and sorts by recency', () => {
    const merged = NknNodeMemory.merge([
      { rpcAddr: 'rpc://a', updatedAt: 10 },
      { rpcAddr: 'rpc://a', updatedAt: 30 },
      { rpcAddr: 'rpc://b', updatedAt: 20 },
      { bad: true },
    ])
    expect(merged.map(n => n.rpcAddr)).to.deep.equal(['rpc://a', 'rpc://b'])
    expect(merged[0].updatedAt).to.equal(30)
  })
  it('scores by age', () => {
    const node = new NknNodeMemory({ rpcAddr: 'rpc://a', updatedAt: 100 })
    expect(node.score(400)).to.equal(300)
  })
})

describe('NknConnectProfile', () => {
  it('from() returns null on empty and round-trips toJSON', () => {
    expect(NknConnectProfile.from(null)).to.equal(null)
    const p = NknConnectProfile.from({ rpcServerAddr: 'rpc://a', numSubClients: 3 }, { environmentKey: 'node:node' })
    expect(p.toJSON()).to.include({ rpcServerAddr: 'rpc://a', numSubClients: 3, environmentKey: 'node:node' })
  })
})

describe('NknRuntimeState', () => {
  it('starts idle and transitions through connect lifecycle', () => {
    const state = new NknRuntimeState({ minReady: 1 })
    expect(state.value.state).to.equal('idle')
    state.transition('starting')
    expect(state.value.started).to.equal(true)
    state.transition('connected')
    expect(state.value.connected).to.equal(true)
    expect(state.value.lastConnectAt).to.be.greaterThan(0)
  })
  it('setReady gates connected/sendable on the minReady threshold', () => {
    const state = new NknRuntimeState()
    state.setReady(0, 2)
    expect(state.value.ready).to.equal(false)
    expect(state.value.sendable).to.equal(false)
    state.setReady(2, 2)
    expect(state.value.ready).to.equal(true)
    expect(state.value.sendable).to.equal(true)
  })
  it('reconnecting clears readiness and counts reconnects', () => {
    const state = new NknRuntimeState()
    state.transition('connected')
    state.setReady(1, 1)
    state.transition('reconnecting')
    expect(state.value.connected).to.equal(false)
    expect(state.value.sendable).to.equal(false)
    expect(state.value.metrics.reconnects).to.equal(1)
  })
  it('stopped marks stopped and not connected', () => {
    const state = new NknRuntimeState()
    state.transition('stopped')
    expect(state.value.stopped).to.equal(true)
    expect(state.value.connected).to.equal(false)
  })
  it('emits state/ready events and snapshot is a deep copy', () => {
    const state = new NknRuntimeState()
    const seen = []
    state.events.on('state', () => seen.push('state'))
    state.events.on('ready', () => seen.push('ready'))
    state.transition('connecting')
    state.setReady(1, 1)
    expect(seen).to.include('state')
    expect(seen).to.include('ready')
    const snap = state.snapshot()
    snap.state = 'mutated'
    expect(state.value.state).to.not.equal('mutated')
  })
  it('increments structured runtime metrics', () => {
    const state = new NknRuntimeState()
    state.incrementMetric('retries')
    state.incrementMetric('retries', 2)
    state.incrementMetric('replyReplays')

    expect(state.snapshot().metrics).to.include({
      retries: 3,
      replyReplays: 1,
    })
  })
})
