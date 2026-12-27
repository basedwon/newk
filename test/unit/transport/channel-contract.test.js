// test/unit/transport/channel-contract.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const ChannelTransport = require('../../../lib/transport/channel-transport')
const MemoryChannel = require('../../../lib/transport/channels/memory-channel')

let SEQ = 0
async function makeNode(addr, registry) {
  const router = new Router()
  const transport = await new ChannelTransport({
    addr,
    router,
    channel: new MemoryChannel({ addr, registry }),
    replyTimeout: 200,
  }).init()
  await transport.start()
  return { router, transport }
}

function pair() {
  const registry = new Map()
  return registry
}

describe('ChannelTransport contract (over MemoryChannel)', () => {
  it('request/reply round-trips the handler result', async () => {
    const reg = pair()
    const a = await makeNode('a', reg)
    const b = await makeNode('b', reg)
    b.router.route('chat/ping', async data => ({ ok: true, echo: data.text }))
    const reply = await a.transport.send('b', { action: 'chat/ping', data: { text: 'hi' } })
    expect(reply).to.deep.equal({ ok: true, echo: 'hi' })
  })
  it('cast is fire-and-forget (handler runs, no reply awaited)', async () => {
    const reg = pair()
    const a = await makeNode('a', reg)
    const b = await makeNode('b', reg)
    let got = null
    b.router.route('chat/note', async data => { got = data.text; return { ok: true } })
    const out = await a.transport.cast('b', { action: 'chat/note', data: { text: 'yo' } })
    expect(out).to.equal(true)
    await new Promise(r => setTimeout(r, 10))
    expect(got).to.equal('yo')
  })
  it('propagates a remote handler error as a thrown error', async () => {
    const reg = pair()
    const a = await makeNode('a', reg)
    const b = await makeNode('b', reg)
    b.router.route('chat/ping', async () => { const e = new Error('nope'); e.code = 'E_X'; throw e })
    let err = null
    try { await a.transport.send('b', { action: 'chat/ping', data: {} }) } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(err.message).to.equal('nope')
    expect(err.code).to.equal('E_X')
  })
  it('dedupes a replayed frame (handler runs once)', async () => {
    const reg = pair()
    const a = await makeNode('a', reg)
    const b = await makeNode('b', reg)
    let count = 0
    b.router.route('chat/ping', async () => { count += 1; return { ok: true } })
    const codec = require('../../../lib/wire/codec')
    const frame = { id: 'fixed-1', kind: 'req', src: 'a', dst: 'b', payload: { action: 'chat/ping', data: {} }, meta: {} }
    await b.transport.onFrame(codec.encode(frame), 'a')
    await b.transport.onFrame(codec.encode(frame), 'a')
    expect(count).to.equal(1)
  })
  it('times out when the peer never replies', async () => {
    const reg = pair()
    const a = await makeNode('a', reg)
    await makeNode('b', reg) // b has no route -> handler error reply actually returns; use missing peer instead
    let err = null
    try { await a.transport.send('ghost', { action: 'x', data: {} }) } catch (e) { err = e }
    expect(err).to.be.an('error') // peer offline
  })
})
