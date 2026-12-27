// test/fakes/ipc/sim-ipc.js
const DaemonRequest = require('../../../lib/daemon/request')
const DaemonResponse = require('../../../lib/daemon/response')

class SimRegistry {
  constructor() {
    this.record = null
  }
  async read() { return this.record }
  async write(record) { this.record = record; return record }
  async clear() { this.record = null }
}

class SimEndpoint {
  constructor(daemon) {
    this.daemon = daemon
  }
  async ping() {
    if (!this.daemon.alive) throw new Error('dead')
    return new DaemonResponse({ reqId: 'ping', daemonId: this.daemon.daemonId, data: { ok: true }, meta: { epoch: this.daemon.epoch } })
  }
  async request(req) {
    if (!this.daemon.alive) throw new Error('dead')
    return this.daemon.handle(req)
  }
}

class SimDaemon {
  constructor(world, opts = {}) {
    this.world = world
    this.daemonId = opts.daemonId || `daemon-${world.nextId++}`
    this.epoch = opts.epoch || world.nextEpoch++
    this.alive = true
    this.state = 'running'
    this.endpoint = new SimEndpoint(this)
  }
  async handle(req) {
    if (this.world.behavior === 'timeout') return new Promise(() => {})
    if (this.world.behavior === 'crash') {
      this.alive = false
      throw new Error('crashed')
    }
    return new DaemonResponse({ reqId: req.reqId, daemonId: this.daemonId, data: { cmd: req.cmd, epoch: this.epoch }, meta: { epoch: this.epoch } })
  }
}

class SimController {
  constructor(world, opts = {}) {
    this.world = world
    this.controllerId = opts.controllerId || `controller-${world.nextId++}`
    this.epoch = 0
  }
  async ensure() {
    const record = await this.world.registry.read()
    if (record) {
      try {
        const pong = await record.endpoint.ping()
        this.epoch = pong.meta.epoch
        return record
      } catch (err) {}
    }
    const daemon = this.world.startDaemon()
    await this.world.registry.write({ daemonId: daemon.daemonId, endpoint: daemon.endpoint, epoch: daemon.epoch })
    this.epoch = daemon.epoch
    return this.world.registry.read()
  }
  async request(cmd) {
    const record = await this.ensure()
    const req = new DaemonRequest({ cmd, controllerId: this.controllerId })
    const res = await record.endpoint.request(req)
    if (res.meta.epoch < this.epoch) throw new Error('stale_response')
    return res
  }
}

class SimIpcWorld {
  constructor() {
    this.registry = new SimRegistry()
    this.daemons = []
    this.nextId = 1
    this.nextEpoch = 1
    this.behavior = null
  }
  startDaemon(opts = {}) {
    const daemon = new SimDaemon(this, opts)
    this.daemons.push(daemon)
    return daemon
  }
}

module.exports = {
  SimIpcWorld,
  SimDaemon,
  SimController,
  SimEndpoint,
  SimRegistry,
}
