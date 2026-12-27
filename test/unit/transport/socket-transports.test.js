// test/unit/transport/socket-transports.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')
const { TcpTransport, UdpTransport, BroadcastTransport, IpcTransport } = require('../../../lib/transport/socket-transports')
const BroadcastChannelChannel = require('../../../lib/transport/channels/broadcast-channel')

async function roundtrip(a, b) {
  b.router.route('chat/ping', async data => ({ ok: true, echo: data.text }))
  let casted = null
  b.router.route('chat/note', async data => { casted = data.text; return { ok: true } })
  const reply = await a.transport.send(b.addr, { action: 'chat/ping', data: { text: 'hi' } })
  expect(reply).to.deep.equal({ ok: true, echo: 'hi' })
  await a.transport.cast(b.addr, { action: 'chat/note', data: { text: 'yo' } })
  await new Promise(r => setTimeout(r, 30))
  expect(casted).to.equal('yo')
}

describe('TcpTransport (loopback)', () => {
  let a, b
  afterEach(async () => { if (a) await a.transport.stop(); if (b) await b.transport.stop() })
  it('request/reply + cast over TCP', async () => {
    const directory = new Map()
    a = { addr: 'a', transport: null, router: new Router() }
    b = { addr: 'b', transport: null, router: new Router() }
    a.transport = await new TcpTransport({ addr: 'a', router: a.router, directory, replyTimeout: 1000 }).init()
    b.transport = await new TcpTransport({ addr: 'b', router: b.router, directory, replyTimeout: 1000 }).init()
    await a.transport.start(); await b.transport.start()
    await roundtrip(a, b)
  })
})

describe('UdpTransport (loopback)', () => {
  let a, b
  afterEach(async () => { if (a) await a.transport.stop(); if (b) await b.transport.stop() })
  it('request/reply + cast over UDP', async () => {
    const directory = new Map()
    a = { addr: 'a', transport: null, router: new Router() }
    b = { addr: 'b', transport: null, router: new Router() }
    a.transport = await new UdpTransport({ addr: 'a', router: a.router, directory, replyTimeout: 1000 }).init()
    b.transport = await new UdpTransport({ addr: 'b', router: b.router, directory, replyTimeout: 1000 }).init()
    await a.transport.start(); await b.transport.start()
    await roundtrip(a, b)
  })
})

describe('IpcTransport (MessagePort)', () => {
  let a, b
  afterEach(async () => { if (a) await a.transport.stop(); if (b) await b.transport.stop() })
  it('request/reply + cast over a worker_threads MessageChannel', async () => {
    const { MessageChannel } = require('worker_threads')
    const { port1, port2 } = new MessageChannel()
    a = { addr: 'a', transport: null, router: new Router() }
    b = { addr: 'b', transport: null, router: new Router() }
    a.transport = await new IpcTransport({ addr: 'a', router: a.router, port: port1, replyTimeout: 1000 }).init()
    b.transport = await new IpcTransport({ addr: 'b', router: b.router, port: port2, replyTimeout: 1000 }).init()
    await a.transport.start(); await b.transport.start()
    await roundtrip(a, b)
  })
})

describe('BroadcastTransport (cross-context)', () => {
  let a, b
  afterEach(async () => { if (a) await a.transport.stop(); if (b) await b.transport.stop() })
  it('request/reply + cast over BroadcastChannel', async function () {
    if (!BroadcastChannelChannel.available()) return this.skip()
    const name = `newk-test-${Date.now()}`
    a = { addr: 'a', transport: null, router: new Router() }
    b = { addr: 'b', transport: null, router: new Router() }
    a.transport = await new BroadcastTransport({ addr: 'a', router: a.router, name, replyTimeout: 1000 }).init()
    b.transport = await new BroadcastTransport({ addr: 'b', router: b.router, name, replyTimeout: 1000 }).init()
    await a.transport.start(); await b.transport.start()
    await roundtrip(a, b)
  })
})
