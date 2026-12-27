// test/unit/transport/failure-matrix.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const ChannelTransport = require('../../../lib/transport/channel-transport')
const MemoryChannel = require('../../../lib/transport/channels/memory-channel')
const FaultyChannel = require('../../fakes/transport/faulty-channel')

async function makeNode(addr, registry, opts = {}) {
  const router = new Router()
  const channel = new FaultyChannel(new MemoryChannel({ addr, registry }), { plan: opts.plan })
  const transport = await new ChannelTransport({
    addr, router, channel, replyTimeout: 80, sendRetries: opts.sendRetries || 0,
  }).init()
  await transport.start()
  return { router, transport, channel }
}

describe('ChannelTransport failure matrix', () => {
  it('duplicate delivery -> handler runs once (dedupe)', async () => {
    const reg = new Map()
    const a = await makeNode('a', reg, { plan: ['dupe'] })
    const b = await makeNode('b', reg)
    let count = 0
    b.router.route('chat/ping', async () => { count += 1; return { ok: true, n: count } })
    const reply = await a.transport.send('b', { action: 'chat/ping', data: {} })
    await new Promise(r => setTimeout(r, 20))
    expect(reply).to.deep.equal({ ok: true, n: 1 })
    expect(count).to.equal(1)
  })
  it('dropped first request -> retry recovers', async () => {
    const reg = new Map()
    // a drops its first outbound frame, then passes
    const a = await makeNode('a', reg, { plan: ['drop'], sendRetries: 3 })
    const b = await makeNode('b', reg)
    let count = 0
    b.router.route('chat/ping', async () => { count += 1; return { ok: true } })
    const reply = await a.transport.send('b', { action: 'chat/ping', data: {} })
    expect(reply).to.deep.equal({ ok: true })
    expect(count).to.equal(1) // handler ran exactly once despite retry
  })
  it('dropped reply -> retry replays the cached reply (handler still once)', async () => {
    const reg = new Map()
    const a = await makeNode('a', reg, { sendRetries: 3 })
    // b processes the request but drops its first reply
    const b = await makeNode('b', reg, { plan: ['drop'] })
    let count = 0
    b.router.route('chat/ping', async () => { count += 1; return { ok: true, n: count } })
    const reply = await a.transport.send('b', { action: 'chat/ping', data: {} })
    expect(reply).to.deep.equal({ ok: true, n: 1 })
    expect(count).to.equal(1)
  })
  it('exhausts retries and throws when the peer is gone', async () => {
    const reg = new Map()
    const a = await makeNode('a', reg, { sendRetries: 2 })
    let err = null
    try { await a.transport.send('ghost', { action: 'x', data: {} }) } catch (e) { err = e }
    expect(err).to.be.an('error')
  })
})
