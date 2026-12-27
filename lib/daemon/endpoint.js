// lib/daemon/endpoint.js
const DaemonResponse = require('./response')

class DaemonEndpoint {
  constructor(opts = {}) {
    this.runtime = opts.runtime || null
  }
  async request(req) {
    if (!this.runtime || this.runtime.state === 'dead')
      throw new Error('daemon_unavailable')
    return this.runtime.handle(req)
  }
  async ping() {
    if (!this.runtime || this.runtime.state !== 'running') return null
    return new DaemonResponse({
      reqId: 'ping',
      daemonId: this.runtime.daemonId,
      data: { ok: true, epoch: this.runtime.epoch },
    })
  }
}

module.exports = DaemonEndpoint
