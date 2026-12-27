// lib/daemon/controller.js
const DaemonRequest = require('./request')
const DaemonRuntime = require('./runtime')

const inFlightEnsures = new WeakMap()

class DaemonController {
  constructor(opts = {}) {
    this.registry = opts.registry
    this.runtimeFactory = opts.runtimeFactory || (async () => new DaemonRuntime(opts))
    this.controllerId = opts.controllerId || `controller-${Date.now()}`
    this.timeoutMs = opts.timeoutMs || 1000
    this.epoch = 0
  }
  async ensure() {
    let pending = inFlightEnsures.get(this.registry)
    if (!pending) {
      pending = this.ensureRecord()
      inFlightEnsures.set(this.registry, pending)
      pending.finally(() => {
        if (inFlightEnsures.get(this.registry) === pending)
          inFlightEnsures.delete(this.registry)
      }).catch(() => {})
    }

    const record = await pending
    this.epoch = record.epoch || 0
    return record
  }
  async ensureRecord() {
    let record = await this.registry.read()
    const stale = this.registry.isStale && this.registry.isStale(record)
    if (record && record.endpoint && !stale) {
      const pong = await record.endpoint.ping().catch(() => null)
      if (pong && pong.daemonId === record.daemonId)
        return record
    }

    const runtime = await this.runtimeFactory()
    await runtime.start()
    record = await this.registry.read()
    return record
  }
  async request(cmd, payload = {}, opts = {}) {
    const record = await this.ensure()
    const req = new DaemonRequest({
      cmd,
      payload,
      controllerId: this.controllerId,
      timeoutMs: opts.timeoutMs || this.timeoutMs,
      meta: { epoch: this.epoch },
    })
    const res = await record.endpoint.request(req)
    if (res.meta && res.meta.epoch && res.meta.epoch < this.epoch)
      throw new Error('stale_response')
    return res
  }
  async status(opts = {}) {
    return this.request('status', {}, opts)
  }
  async send(payload, opts = {}) {
    return this.request('send', payload, opts)
  }
  async cast(payload, opts = {}) {
    return this.request('cast', payload, opts)
  }
  async close(opts = {}) {
    return this.request('close', {}, opts)
  }
}

module.exports = DaemonController
