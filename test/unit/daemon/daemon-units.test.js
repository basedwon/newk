// test/unit/daemon/daemon-units.test.js
const { expect } = require('chai')
const DaemonRequest = require('../../../lib/daemon/request')
const DaemonResponse = require('../../../lib/daemon/response')
const DaemonStatus = require('../../../lib/daemon/status')
const DaemonEndpoint = require('../../../lib/daemon/endpoint')
const DaemonRegistry = require('../../../lib/daemon/registry')
const DaemonRuntime = require('../../../lib/daemon/runtime')
const DaemonController = require('../../../lib/daemon/controller')

describe('DaemonRequest / DaemonResponse / DaemonStatus', () => {
  it('request assigns a reqId and defaults', () => {
    const req = new DaemonRequest({ cmd: 'send', controllerId: 'c1', payload: { to: 'x' } })
    expect(req.reqId).to.be.a('string').with.length.greaterThan(0)
    expect(req.cmd).to.equal('send')
    expect(req.payload).to.deep.equal({ to: 'x' })
    expect(new DaemonRequest().cmd).to.equal('status')
  })
  it('response defaults ok:true and carries error/code', () => {
    expect(new DaemonResponse({}).ok).to.equal(true)
    const err = new DaemonResponse({ ok: false, code: 'boom', error: new Error('x') })
    expect(err.ok).to.equal(false)
    expect(err.code).to.equal('boom')
    expect(err.error).to.be.an('error')
  })
  it('status carries transport snapshot and epoch', () => {
    const s = new DaemonStatus({ daemonId: 'd1', state: 'running', transport: { connected: true }, epoch: 3 })
    expect(s.state).to.equal('running')
    expect(s.transport.connected).to.equal(true)
    expect(s.epoch).to.equal(3)
  })
})

describe('DaemonRegistry', () => {
  it('write stamps updatedAt, read returns it, clear empties', async () => {
    const reg = new DaemonRegistry({ clock: { now: () => 123 } })
    await reg.write({ daemonId: 'd1', alive: true })
    const rec = await reg.read()
    expect(rec.daemonId).to.equal('d1')
    expect(rec.updatedAt).to.equal(123)
    await reg.clear()
    expect(await reg.read()).to.equal(null)
  })
  it('isStale flags missing or dead records', () => {
    const reg = new DaemonRegistry()
    expect(reg.isStale(null)).to.equal(true)
    expect(reg.isStale({ alive: false })).to.equal(true)
    expect(reg.isStale({ alive: true })).to.equal(false)
  })
})

describe('DaemonEndpoint', () => {
  it('delegates request to the runtime and ping returns daemon id', async () => {
    const runtime = {
      state: 'running',
      daemonId: 'd1',
      epoch: 2,
      handle: async req => new DaemonResponse({ reqId: req.reqId, daemonId: 'd1' }),
    }
    const ep = new DaemonEndpoint({ runtime })
    const res = await ep.request(new DaemonRequest({ cmd: 'status' }))
    expect(res.daemonId).to.equal('d1')
    const pong = await ep.ping()
    expect(pong.data).to.deep.equal({ ok: true, epoch: 2 })
  })
  it('throws / returns null when the runtime is dead', async () => {
    const ep = new DaemonEndpoint({ runtime: { state: 'dead' } })
    let err = null
    try { await ep.request(new DaemonRequest()) } catch (e) { err = e }
    expect(err.message).to.equal('daemon_unavailable')
    expect(await ep.ping()).to.equal(null)
  })
  it('does not report ready before the runtime is running', async () => {
    const ep = new DaemonEndpoint({
      runtime: { state: 'starting', daemonId: 'd1', epoch: 1 },
    })
    expect(await ep.ping()).to.equal(null)
  })
})

describe('DaemonRuntime.handle', () => {
  function runtime(transport = {}) {
    const reg = new DaemonRegistry()
    return new DaemonRuntime({ registry: reg, transport })
  }
  it('rejects work before running', async () => {
    const rt = runtime()
    const res = await rt.handle(new DaemonRequest({ cmd: 'status' }))
    expect(res.ok).to.equal(false)
    expect(res.code).to.equal('daemon_not_running')
  })
  it('answers status with a DaemonStatus payload', async () => {
    const rt = runtime({ connected: true })
    await rt.start()
    const res = await rt.handle(new DaemonRequest({ cmd: 'status' }))
    expect(res.ok).to.equal(true)
    expect(res.data).to.be.instanceOf(DaemonStatus)
  })
  it('delegates send/cast to the transport', async () => {
    const calls = []
    const rt = runtime({
      send: async (to, action, opts) => { calls.push(['send', to]); return { ok: true } },
      cast: async (to, action, opts) => { calls.push(['cast', to]); return true },
    })
    await rt.start()
    const sent = await rt.handle(new DaemonRequest({ cmd: 'send', payload: { to: 'bob', action: 'a' } }))
    expect(sent.data).to.deep.equal({ ok: true })
    const cast = await rt.handle(new DaemonRequest({ cmd: 'cast', payload: { to: 'bob', action: 'a' } }))
    expect(cast.data).to.equal(true)
    expect(calls).to.deep.equal([['send', 'bob'], ['cast', 'bob']])
  })
  it('rejects unknown commands', async () => {
    const rt = runtime()
    await rt.start()
    const res = await rt.handle(new DaemonRequest({ cmd: 'frobnicate' }))
    expect(res.ok).to.equal(false)
    expect(res.code).to.equal('unknown_cmd')
  })
  it('close stops the transport and clears the registry', async () => {
    let stopped = false
    const rt = runtime({ stop: async () => { stopped = true } })
    await rt.start()
    const res = await rt.handle(new DaemonRequest({ cmd: 'close' }))
    expect(res.data).to.deep.equal({ ok: true })
    expect(stopped).to.equal(true)
    expect(await rt.registry.read()).to.equal(null)
  })
  it('normalizes thrown transport errors into a failure response', async () => {
    const rt = runtime({ send: async () => { const e = new Error('nope'); e.code = 'xfail'; throw e } })
    await rt.start()
    const res = await rt.handle(new DaemonRequest({ cmd: 'send', payload: { to: 'b' } }))
    expect(res.ok).to.equal(false)
    expect(res.code).to.equal('xfail')
  })
  it('start writes the daemon record to the registry', async () => {
    const rt = runtime({ connected: true })
    await rt.start()
    const rec = await rt.registry.read()
    expect(rec.daemonId).to.equal(rt.daemonId)
    expect(rec.alive).to.equal(true)
  })
  it('waits for transport start before publishing a ready record', async () => {
    let release
    let starts = 0
    const ready = new Promise(resolve => { release = resolve })
    const rt = runtime({
      start: async () => {
        starts += 1
        await ready
      },
    })

    const first = rt.start()
    const second = rt.start()
    expect(rt.state).to.equal('starting')
    expect(starts).to.equal(1)
    expect(await rt.registry.read()).to.equal(null)

    release()
    await Promise.all([first, second])
    expect(rt.state).to.equal('running')
    expect(await rt.endpoint.ping()).to.not.equal(null)
    expect((await rt.registry.read()).daemonId).to.equal(rt.daemonId)
  })
  it('stops a start in progress without publishing the runtime', async () => {
    let release
    let stopped = false
    const ready = new Promise(resolve => { release = resolve })
    const rt = runtime({
      start: async () => ready,
      async stop () {
        stopped = true
        release()
      },
    })

    const starting = rt.start()
    const stopping = rt.stop()
    await Promise.all([starting, stopping])

    expect(rt.state).to.equal('stopped')
    expect(stopped).to.equal(true)
    expect(await rt.registry.read()).to.equal(null)
  })
})

describe('DaemonController', () => {
  it('starts a daemon via factory then reuses the healthy one', async () => {
    const registry = new DaemonRegistry()
    let built = 0
    const runtimeFactory = async () => {
      built += 1
      return new DaemonRuntime({ registry, transport: { connected: true } })
    }
    const a = new DaemonController({ registry, runtimeFactory })
    const r1 = await a.ensure()
    const r2 = await a.ensure()
    expect(r1.daemonId).to.equal(r2.daemonId)
    expect(built).to.equal(1)
  })
  it('coalesces concurrent starts sharing one registry object', async () => {
    const registry = new DaemonRegistry()
    let built = 0
    const runtimeFactory = async () => {
      built += 1
      return new DaemonRuntime({
        daemonId: `daemon-${built}`,
        registry,
        transport: { connected: true },
      })
    }
    const a = new DaemonController({ registry, runtimeFactory })
    const b = new DaemonController({ registry, runtimeFactory })
    const [first, second] = await Promise.all([a.ensure(), b.ensure()])

    expect(first.daemonId).to.equal(second.daemonId)
    expect(built).to.equal(1)
  })
  it('does not extend an in-memory registry into an OS singleton', async () => {
    const firstRegistry = new DaemonRegistry()
    const secondRegistry = new DaemonRegistry()
    let built = 0
    function runtimeFactory(registry) {
      return async () => {
        built += 1
        return new DaemonRuntime({
          daemonId: `daemon-${built}`,
          registry,
          transport: { connected: true },
        })
      }
    }
    const first = new DaemonController({
      registry: firstRegistry,
      runtimeFactory: runtimeFactory(firstRegistry),
    })
    const second = new DaemonController({
      registry: secondRegistry,
      runtimeFactory: runtimeFactory(secondRegistry),
    })
    const [firstRecord, secondRecord] = await Promise.all([
      first.ensure(),
      second.ensure(),
    ])

    expect(firstRecord.daemonId).to.not.equal(secondRecord.daemonId)
    expect(built).to.equal(2)
  })
  it('status and close round-trip through the runtime', async () => {
    const registry = new DaemonRegistry()
    const runtime = new DaemonRuntime({ registry, transport: { connected: true, stop: async () => true } })
    const controller = new DaemonController({ registry, runtimeFactory: async () => runtime })
    const status = await controller.status()
    expect(status.ok).to.equal(true)
    const closed = await controller.close()
    expect(closed.ok).to.equal(true)
  })
})
