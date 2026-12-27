// lib/browser/coordinator.js
const { Crypto } = require('../utils')
const BrowserElection = require('./election')
const BrowserHeartbeat = require('./heartbeat')
const BrowserLeader = require('./leader')
const BrowserFollower = require('./follower')
const BrowserSurfaceState = require('./surface-state')

class BrowserCoordinator {
  constructor(opts = {}) {
    this.channel = opts.channel
    this.sharedState = opts.sharedState
    this.transport = opts.transport || null
    this.clock = opts.clock || { now: () => Date.now() }
    this.surface = new BrowserSurfaceState({
      surfaceId: opts.surfaceId || Crypto.hash(`surface:${Date.now()}:${Math.random()}`).slice(0, 8),
      startedAt: this.clock.now(),
    })
    this.election = opts.election || new BrowserElection()
    this.heartbeat = opts.heartbeat || new BrowserHeartbeat(opts)
    this.proxyTimeoutMs = opts.proxyTimeoutMs === undefined
      ? this.heartbeat.timeoutMs
      : opts.proxyTimeoutMs
    this.setTimeout = opts.setTimeout || setTimeout
    this.clearTimeout = opts.clearTimeout || clearTimeout
    this.pending = new Map()
    this.leader = new BrowserLeader({ coordinator: this })
    this.follower = new BrowserFollower({ coordinator: this })
    this.transportHandler = opts.transportHandler || (async msg => ({ ok: true, echo: msg.payload }))
    this.unsub = null
  }
  start() {
    if (this.unsub) return this
    this.unsub = this.channel.subscribe(this.onMessage.bind(this))
    this.channel.post({ type: 'hello', surface: this.surface })
    this.evaluateRole()
    return this
  }
  stop() {
    if (this.surface.role === 'closed') return
    this.surface.role = 'closed'
    this.channel.post({
      type: 'close',
      surfaceId: this.surface.surfaceId,
      epoch: this.surface.leaderEpoch,
    })
    this.settleAll('coordinator_stopped')
    if (this.unsub) this.unsub()
    this.unsub = null
  }
  settlePending(reqId, response) {
    const pending = this.pending.get(reqId)
    if (!pending) return false
    this.pending.delete(reqId)
    this.clearTimeout(pending.timer)
    pending.resolve(response)
    return true
  }
  settleAll(code) {
    for (const reqId of [...this.pending.keys()]) {
      this.settlePending(reqId, {
        type: 'proxy:response',
        reqId,
        ok: false,
        code,
        epoch: this.surface.leaderEpoch,
        leaderId: this.surface.leaderId,
      })
    }
  }
  settleHandoff() {
    for (const [reqId, pending] of this.pending) {
      if (pending.leaderId !== this.surface.leaderId ||
          pending.epoch !== this.surface.leaderEpoch) {
        this.settlePending(reqId, {
          type: 'proxy:response',
          reqId,
          ok: false,
          code: 'leader_changed',
          epoch: this.surface.leaderEpoch,
          leaderId: this.surface.leaderId,
        })
      }
    }
  }
  heartbeatTick() {
    if (this.surface.role === 'leader') {
      this.surface.leaderHeartbeatAt = this.clock.now()
      this.channel.post({ type: 'heartbeat', surfaceId: this.surface.surfaceId, epoch: this.surface.leaderEpoch })
      this.sharedState.write({ leaderId: this.surface.surfaceId, epoch: this.surface.leaderEpoch, beatAt: this.surface.leaderHeartbeatAt })
      return
    }
    if (this.heartbeat.isExpired(this.surface.leaderHeartbeatAt, this.clock.now()))
      this.evaluateRole(true)
  }
  evaluateRole(forceElection = false) {
    const shared = this.sharedState.read() || {}
    const known = Object.values(this.surface.knownSurfaces)
    const leader = this.election.pickLeader([...known, this.surface])
    const staleShared = shared.leaderId && this.heartbeat.isExpired(shared.beatAt, this.clock.now())
    if (!forceElection && shared.leaderId && !staleShared && shared.leaderId !== this.surface.surfaceId) {
      this.surface.role = 'follower'
      this.surface.leaderId = shared.leaderId
      this.surface.leaderEpoch = shared.epoch || this.surface.leaderEpoch || 1
      this.settleHandoff()
      return this.surface.role
    }
    if (!leader || forceElection || staleShared || leader.surfaceId === this.surface.surfaceId) {
      this.surface.role = 'leader'
      this.surface.leaderId = this.surface.surfaceId
      this.surface.leaderEpoch = Math.max(this.surface.leaderEpoch + 1, shared.epoch || 0, 1)
      this.sharedState.write({ leaderId: this.surface.surfaceId, epoch: this.surface.leaderEpoch, beatAt: this.clock.now() })
      this.settleHandoff()
      return this.surface.role
    }
    this.surface.role = 'follower'
    this.surface.leaderId = leader.surfaceId
    this.surface.leaderEpoch = shared.epoch || this.surface.leaderEpoch || 1
    this.settleHandoff()
    return this.surface.role
  }
  async onMessage(message) {
    if (!message || message.surfaceId === this.surface.surfaceId) return
    if (message.type === 'hello') {
      this.surface.knownSurfaces[message.surface.surfaceId] = message.surface
      this.evaluateRole()
      return
    }
    if (message.type === 'heartbeat') {
      if (message.epoch < this.surface.leaderEpoch) return
      this.surface.leaderId = message.surfaceId
      this.surface.leaderEpoch = message.epoch
      this.surface.leaderHeartbeatAt = this.clock.now()
      if (this.surface.surfaceId !== message.surfaceId)
        this.surface.role = 'follower'
      this.settleHandoff()
      return
    }
    if (message.type === 'close') {
      delete this.surface.knownSurfaces[message.surfaceId]
      if (this.surface.leaderId === message.surfaceId) this.evaluateRole(true)
      return
    }
    if (message.type === 'proxy:request' && this.surface.role === 'leader') {
      if (message.leaderId !== this.surface.surfaceId ||
          message.epoch !== this.surface.leaderEpoch)
        return
      const response = await this.handleLeaderRequest(message)
      if (this.surface.role === 'leader' &&
          response.epoch === this.surface.leaderEpoch)
        this.channel.post(response)
      return
    }
    if (message.type === 'proxy:response') {
      const pending = this.pending.get(message.reqId)
      if (!pending || message.epoch !== pending.epoch ||
          message.leaderId !== pending.leaderId)
        return
      this.settlePending(message.reqId, message)
    }
  }
  async handleLeaderRequest(message) {
    const response = {
      type: 'proxy:response',
      reqId: message.reqId,
      epoch: this.surface.leaderEpoch,
      leaderId: this.surface.surfaceId,
    }
    try {
      const data = await this.transportHandler(message)
      return { ...response, ok: true, data }
    } catch (err) {
      return { ...response, ok: false, code: err?.code || 'proxy_error' }
    }
  }
  async sendProxyRequest(cmd, payload = {}) {
    if (this.surface.role === 'leader')
      return this.handleLeaderRequest({ reqId: Crypto.hash(`${cmd}:${Date.now()}`), payload, cmd })
    const reqId = Crypto.hash(`${this.surface.surfaceId}:${cmd}:${Date.now()}:${Math.random()}`)
    return new Promise(resolve => {
      const pending = {
        resolve,
        epoch: this.surface.leaderEpoch,
        leaderId: this.surface.leaderId,
        timer: null,
      }
      pending.timer = this.setTimeout(() => {
        this.settlePending(reqId, {
          type: 'proxy:response',
          reqId,
          ok: false,
          code: 'proxy_timeout',
          epoch: pending.epoch,
          leaderId: pending.leaderId,
        })
      }, this.proxyTimeoutMs)
      this.pending.set(reqId, pending)
      this.channel.post({
        type: 'proxy:request',
        reqId,
        cmd,
        payload,
        sourceId: this.surface.surfaceId,
        leaderId: pending.leaderId,
        epoch: pending.epoch,
      })
    })
  }
}

module.exports = BrowserCoordinator
