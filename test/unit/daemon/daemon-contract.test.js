// test/unit/daemon/daemon-contract.test.js
const { expect } = require('chai')
const DaemonController = require('../../../lib/daemon/controller')
const DaemonRegistry = require('../../../lib/daemon/registry')
const DaemonRuntime = require('../../../lib/daemon/runtime')
const { SimIpcWorld, SimController } = require('../../fakes/ipc/sim-ipc')

describe('DaemonContractSuite', () => {
  it('reuses a healthy daemon', async () => {
    const world = new SimIpcWorld()
    const a = new SimController(world)
    const b = new SimController(world)
    const first = await a.ensure()
    const second = await b.ensure()
    expect(first.daemonId).to.equal(second.daemonId)
    expect(world.daemons).to.have.length(1)
  })

  it('replaces stale metadata', async () => {
    const world = new SimIpcWorld()
    const daemon = world.startDaemon()
    await world.registry.write({ daemonId: daemon.daemonId, endpoint: daemon.endpoint, epoch: daemon.epoch })
    daemon.alive = false
    const controller = new SimController(world)
    const record = await controller.ensure()
    expect(record.daemonId).to.not.equal(daemon.daemonId)
  })

  it('controller and runtime support status and close', async () => {
    const registry = new DaemonRegistry()
    const runtime = new DaemonRuntime({ registry, transport: { connected: true, stop: async () => true } })
    const controller = new DaemonController({ registry, runtimeFactory: async () => runtime })
    const status = await controller.status()
    expect(status.ok).to.equal(true)
    const closed = await controller.close()
    expect(closed.ok).to.equal(true)
  })
})
