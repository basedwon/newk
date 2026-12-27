// lib/nkn/runtime-state.js
const { Events } = require('../utils')

class NknRuntimeState {
  constructor(opts = {}) {
    this.events = opts.events || new Events(opts)
    this.reset(opts)
  }
  reset(opts = {}) {
    this.value = {
      state: 'idle',
      started: false,
      stopped: false,
      connected: false,
      ready: false,
      sendable: false,
      identity: opts.identity || null,
      address: opts.address || null,
      currentRpc: null,
      numSubClients: opts.numSubClients || 1,
      readyCount: 0,
      minReady: opts.minReady || 1,
      round: 0,
      lastConnectAt: 0,
      lastDisconnectAt: 0,
      lastReadyAt: 0,
      lastError: null,
      connectProfile: null,
      rememberedNodes: [],
      metrics: {
        reconnects: 0,
        retries: 0,
        duplicateMessages: 0,
        replyReplays: 0,
        sendFailures: 0,
      },
    }
    return this.value
  }
  update(patch = {}, event = 'state') {
    this.value = {
      ...this.value,
      ...patch,
    }
    this.events.emit(event, this.snapshot())
    return this.value
  }
  transition(state, patch = {}) {
    const now = Date.now()
    const next = {
      ...patch,
      state,
    }
    if (state === 'starting') next.started = true
    if (state === 'connected') {
      next.connected = true
      next.lastConnectAt = now
    }
    if (state === 'degraded' && patch.sendable == null)
      next.sendable = this.value.sendable
    if (state === 'reconnecting') {
      next.connected = false
      next.ready = false
      next.sendable = false
      next.lastDisconnectAt = now
      next.metrics = {
        ...this.value.metrics,
        reconnects: this.value.metrics.reconnects + 1,
      }
    }
    if (state === 'stopping' || state === 'stopped') {
      next.connected = false
      next.ready = false
      next.sendable = false
      next.stopped = state === 'stopped'
      next.lastDisconnectAt = now
    }
    if (state === 'failed') {
      next.connected = false
      next.ready = false
      next.sendable = false
    }
    return this.update(next, 'state')
  }
  setReady(readyCount, minReady) {
    const ready = readyCount >= minReady
    const patch = {
      readyCount,
      minReady,
      ready,
      connected: ready,
      sendable: ready,
    }
    if (ready) patch.lastReadyAt = Date.now()
    return this.update(patch, ready ? 'ready' : 'readyCheck')
  }
  noteError(error) {
    return this.update({ lastError: error }, 'runtime:error')
  }
  noteRememberedNodes(nodes = []) {
    return this.update({ rememberedNodes: nodes }, 'state')
  }
  noteProfile(profile = null) {
    return this.update({ connectProfile: profile }, 'state')
  }
  incrementMetric(name, amount = 1) {
    const metrics = {
      ...this.value.metrics,
      [name]: (this.value.metrics[name] || 0) + amount,
    }
    return this.update({
      metrics,
    }, 'metrics')
  }
  snapshot() {
    return JSON.parse(JSON.stringify(this.value))
  }
}

module.exports = NknRuntimeState
