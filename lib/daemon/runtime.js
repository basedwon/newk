// lib/daemon/runtime.js

const DaemonEndpoint = require('./endpoint')
const DaemonResponse = require('./response')
const DaemonStatus = require('./status')

class DaemonRuntime {
  constructor(opts = {}) {
    this.transport = opts.transport || null
    this.daemonId = opts.daemonId || `daemon-${Date.now()}`
    this.identity = opts.identity || null
    this.registry = opts.registry || null
    this.clock = opts.clock || { now: () => Date.now() }
    this.state = 'idle'
    this.epoch = opts.epoch || 1
    this.endpoint = opts.endpoint || new DaemonEndpoint({ runtime: this })
    this.startPromise = null
    this.stopPromise = null
    this.stopRequested = false
  }
  async start() {
    if (this.stopPromise) await this.stopPromise
    if (this.startPromise) return this.startPromise
    if (this.state === 'running') return this

    this.stopRequested = false
    this.state = 'starting'
    this.startPromise = (async () => {
      let transportStarted = false
      try {
        if (this.transport && this.transport.start) {
          await this.transport.start()
          transportStarted = true
        }
        if (this.stopRequested) return this

        this.state = 'running'
        if (this.registry) {
          await this.registry.write({
            daemonId: this.daemonId,
            epoch: this.epoch,
            endpoint: this.endpoint,
            alive: true,
          })
        }
        return this
      } catch (err) {
        if (transportStarted && this.transport && this.transport.stop) {
          try {
            await this.transport.stop()
          } catch (stopErr) {}
        }
        if (!this.stopRequested) this.state = 'idle'
        throw err
      }
    })()
    try {
      return await this.startPromise
    } finally {
      this.startPromise = null
    }
  }
  async stop() {
    if (this.stopPromise) return this.stopPromise

    if (this.state === 'stopped') return true
    this.stopRequested = true
    this.state = 'stopping'
    const starting = this.startPromise
    this.stopPromise = (async () => {
      if (this.transport && this.transport.stop) await this.transport.stop()
      if (starting) {
        try {
          await starting
        } catch (err) {}
      }
      if (this.registry) {
        const record = await this.registry.read()
        if (record && record.endpoint === this.endpoint)
          await this.registry.clear()
      }
      this.state = 'stopped'
      return true
    })()
    try {
      return await this.stopPromise
    } finally {
      this.stopPromise = null
    }
  }
  async status() {
    const transport = this.transport && this.transport.getStatus
      ? this.transport.getStatus()
      : { connected: !!(this.transport && this.transport.connected) }
    return new DaemonStatus({
      daemonId: this.daemonId,
      identity: this.identity,
      state: this.state,
      transport,
      endpoint: this.endpoint,
      epoch: this.epoch,
      updatedAt: this.clock.now(),
    })
  }
  async handle(req) {
    if (this.state !== 'running')
      return new DaemonResponse({ reqId: req.reqId, ok: false, code: 'daemon_not_running', daemonId: this.daemonId })
    try {
      if (req.cmd === 'status')
        return new DaemonResponse({ reqId: req.reqId, daemonId: this.daemonId, data: await this.status() })
      if (req.cmd === 'send') {
        const { to, action, data, opts } = req.payload
        const out = await this.transport.send(to, action || data, opts || {})
        return new DaemonResponse({ reqId: req.reqId, daemonId: this.daemonId, data: out })
      }
      if (req.cmd === 'cast') {
        const { to, action, data, opts } = req.payload
        const out = await this.transport.cast(to, action || data, opts || {})
        return new DaemonResponse({ reqId: req.reqId, daemonId: this.daemonId, data: out })
      }
      if (req.cmd === 'close') {
        await this.stop()
        return new DaemonResponse({ reqId: req.reqId, daemonId: this.daemonId, data: { ok: true } })
      }
      return new DaemonResponse({ reqId: req.reqId, ok: false, code: 'unknown_cmd', daemonId: this.daemonId })
    } catch (err) {
      return new DaemonResponse({ reqId: req.reqId, ok: false, error: err, code: err.code || 'daemon_error', daemonId: this.daemonId })
    }
  }
}

module.exports = DaemonRuntime
