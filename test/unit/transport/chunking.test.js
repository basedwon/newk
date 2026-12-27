// test/unit/transport/chunking.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const ChannelTransport = require('../../../lib/transport/channel-transport')
const MemoryChannel = require('../../../lib/transport/channels/memory-channel')
const ChunkingChannel = require('../../../lib/transport/channels/chunking-channel')

async function makeNode(addr, registry) {
  const router = new Router()
  const transport = await new ChannelTransport({
    addr,
    router,
    channel: new ChunkingChannel(new MemoryChannel({ addr, registry }), { chunkSize: 64 }),
    replyTimeout: 1000,
  }).init()
  await transport.start()
  return { router, transport }
}

describe('ChunkingChannel through ChannelTransport', () => {
  it('moves a payload far larger than the chunk size', async () => {
    const registry = new Map()
    const a = await makeNode('a', registry)
    const b = await makeNode('b', registry)
    b.router.route('blob/echo', async data => ({ ok: true, len: data.blob.length }))
    const blob = 'x'.repeat(5000) // >> 64-byte chunks
    const reply = await a.transport.send('b', { action: 'blob/echo', data: { blob } })
    expect(reply).to.deep.equal({ ok: true, len: 5000 })
  })
})
