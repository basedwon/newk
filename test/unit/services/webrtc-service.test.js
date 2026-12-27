// test/unit/services/webrtc-service.test.js
const { expect } = require('chai')
const { EventEmitter } = require('events')
const WebrtcService = require('../../../lib/services/webrtc-service')

// SimplePeer cannot construct in Node without a wrtc shim, so these tests
// cover the service's pure surface: namespace wiring, route binding,
// peer registry queries, options merge, and self-addr resolution.
function fakeNewk() {
  const routes = {}
  return {
    identity: { getAddr: () => 'self.addr' },
    transport: { getSelfAddr: () => 'self.addr' },
    route(action, fn, schema) { routes[action] = { fn, schema } },
    routes,
  }
}

describe('WebrtcService (surface)', () => {
  it('attach wires a callable rtc namespace with helpers', async () => {
    const newk = fakeNewk()
    const svc = await new WebrtcService({ newk }).init()
    svc.attach(newk)
    expect(newk.rtc).to.be.a('function')
    for (const m of ['connect', 'send', 'close', 'has', 'get', 'list', 'signal', 'state', 'destroy']) {
      expect(newk.rtc[m], m).to.be.a('function')
    }
  })
  it('binds rtc/signal and rtc/close routes once', async () => {
    const newk = fakeNewk()
    const svc = await new WebrtcService({ newk }).init()
    expect(newk.routes['rtc/signal']).to.be.an('object')
    expect(newk.routes['rtc/close']).to.be.an('object')
    expect(svc.routesBound).to.equal(true)
  })
  it('reports empty registry for unknown peers', async () => {
    const svc = await new WebrtcService({ newk: fakeNewk() }).init()
    expect(svc.has('bob')).to.equal(false)
    expect(svc.get('bob')).to.equal(null)
    expect(svc.state('bob')).to.equal(null)
    expect(svc.list()).to.deep.equal([])
  })
  it('getPeerOpts merges service defaults with call options', async () => {
    const svc = await new WebrtcService({ newk: fakeNewk(), trickle: false }).init()
    const opts = svc.getPeerOpts('bob', { initiator: true, trickle: true })
    expect(opts.initiator).to.equal(true)
    expect(opts.trickle).to.equal(true)
    const dflt = svc.getPeerOpts('bob', {})
    expect(dflt.trickle).to.equal(false)
  })
  it('getSelfAddr prefers transport then identity', async () => {
    const svc = await new WebrtcService({ newk: fakeNewk() }).init()
    expect(svc.getSelfAddr()).to.equal('self.addr')
  })
  it('connect/signal validate required args', async () => {
    const svc = await new WebrtcService({ newk: fakeNewk() }).init()
    let e1 = null, e2 = null, e3 = null
    try { await svc.connect() } catch (e) { e1 = e }
    try { await svc.signal() } catch (e) { e2 = e }
    try { await svc.signal('bob') } catch (e) { e3 = e }
    expect(e1.message).to.match(/requires peer/)
    expect(e2.message).to.match(/requires peer/)
    expect(e3.message).to.match(/requires signal/)
  })
  it('close on an unknown peer resolves true', async () => {
    const svc = await new WebrtcService({ newk: fakeNewk() }).init()
    expect(await svc.close('ghost')).to.equal(true)
  })
})

class FakePeer extends EventEmitter {
  constructor(opts) { super(); this.opts = opts; this.destroyed = false; this.sent = [] }
  signal(sig) { this.lastSignalIn = sig; if (sig === 'answer') this.emit('connect') }
  send(data) { this.sent.push(data) }
  destroy() { this.destroyed = true; this.emit('close') }
}
function sendingNewk() {
  const sent = []
  return { sent, identity: { getAddr: () => 'self.addr' }, transport: { getSelfAddr: () => 'self.addr' }, route: () => {}, send: async (peer, action, data) => { sent.push({ peer, action, data }); return true } }
}

describe('WebrtcService (injected peer impl)', () => {
  it('is isomorphic and rejects a missing peer implementation', async () => {
    expect(WebrtcService).to.be.a('function')
    const svc = await new WebrtcService({
      newk: fakeNewk(),
    }).init()

    let err = null
    try {
      await svc.connect('peer.addr')
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /injected peer implementation/,
    )
  })
  it('rejects a failed transport envelope while signaling', async () => {
    const newk = sendingNewk()
    newk.send = async () => ({
      ok: false,
      error: new Error('offline'),
      code: 'send_failed',
      meta: {
        msgId: 'rtc-failed-1',
      },
    })
    const svc = await new WebrtcService({
      Peer: FakePeer,
    }).init({
      newk,
    })

    let err = null
    try {
      await svc.onSignal(
        {
          peer: 'peer.addr',
          initiator: true,
          meta: {},
        },
        'offer',
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal('offline')
    expect(err.code).to.equal('send_failed')
  })
  it('relays outbound signals, accepts inbound, connects, and sends', async () => {
    const newk = sendingNewk()
    const svc = await new WebrtcService({ Peer: FakePeer }).init({ newk })
    await svc.connect('peer.addr', { initiator: true })
    const record = svc.get('peer.addr')
    expect(record.instance).to.be.an.instanceOf(FakePeer)
    record.instance.emit('signal', 'offer')
    await new Promise(r => setTimeout(r, 5))
    expect(newk.sent.some(m => m.action === 'rtc/signal' && m.data.signal === 'offer')).to.equal(true)
    await svc.signal('peer.addr', 'answer', { initiator: false })
    expect(svc.state('peer.addr').connected).to.equal(true)
    await svc.send('peer.addr', 'hi')
    expect(record.instance.sent).to.deep.equal(['hi'])
    await svc.close('peer.addr')
    expect(svc.has('peer.addr')).to.equal(false)
  })
})
