// test/fakes/nkn/sim-network.js
const { Events } = require('../../../lib/utils')

class SimClock {
  constructor() {
    this.time = 0
    this.jobs = []
  }
  now() {
    return this.time
  }
  setTimeout(fn, delay = 0) {
    const runAt = this.time + delay
    this.jobs.push({ runAt, fn })
    this.jobs.sort((a, b) => a.runAt - b.runAt)
  }
  async tick(ms = 0) {
    const target = this.time + ms
    while (this.jobs.length && this.jobs[0].runAt <= target) {
      const job = this.jobs.shift()
      this.time = job.runAt
      await job.fn()
    }
    this.time = target
  }
  async flush() {
    while (this.jobs.length) await this.tick(this.jobs[0].runAt - this.time)
  }
}

class SimRpcNode {
  constructor(opts = {}) {
    this.rpcAddr = opts.rpcAddr
    this.wsAddr = opts.wsAddr || `${opts.rpcAddr.replace('http', 'ws')}/ws`
    this.addr = opts.addr || opts.rpcAddr
    this.connectDelay = opts.connectDelay || 0
    this.failConnect = !!opts.failConnect
    this.readyPlan = opts.readyPlan || [0]
    this.sendFailures = opts.sendFailures || []
  }
}

class SimPeer {
  constructor(opts = {}) {
    this.addr = opts.addr
    this.onReceive = opts.onReceive || (async msg => ({ ok: true, echo: msg.payload }))
  }
  async receive(msg) {
    return this.onReceive(msg)
  }
}

class SimSubClient {
  constructor(opts = {}) {
    this.id = opts.id
    this.ready = false
    this.handlers = { connect: [], connectFailed: [], wsError: [] }
  }
  onConnect(fn) { this.handlers.connect.push(fn) }
  onConnectFailed(fn) { this.handlers.connectFailed.push(fn) }
  onWsError(fn) { this.handlers.wsError.push(fn) }
  emit(name, ...args) { for (const fn of this.handlers[name]) fn(...args) }
}

class SimClient {
  constructor(opts = {}) {
    this.network = opts.simNetwork
    this.clock = opts.clock || this.network.clock
    this.rpcServerAddr = opts.rpcServerAddr
    this.numSubClients = opts.numSubClients || 1
    this.addr = `${opts.identifier || 'anon'}.${opts.seed || 'seed'}`
    this.handlers = { message: [], connect: [], connectFailed: [], wsError: [] }
    this.clients = {}
    this.ready = new Set()
    this.closed = false
    for (let i = 0; i < this.numSubClients; i++) {
      const id = `sub-${i}`
      this.clients[id] = new SimSubClient({ id })
    }
    this.network.attachClient(this)
  }
  onMessage(fn) { this.handlers.message.push(fn) }
  onConnect(fn) { this.handlers.connect.push(fn) }
  onConnectFailed(fn) { this.handlers.connectFailed.push(fn) }
  onWsError(fn) { this.handlers.wsError.push(fn) }
  emit(name, ...args) { for (const fn of this.handlers[name]) fn(...args) }
  readyClientIDs() { return Array.from(this.ready) }
  getReadyCount() { return this.ready.size }
  async send(dest, payload, opts = {}) {
    return this.network.send(this, dest, payload, opts)
  }
  async close() {
    this.closed = true
    this.network.detachClient(this)
  }
}

class SimNknStore {
  constructor() {
    this.profile = null
    this.nodes = {}
  }
}

class SimNetwork {
  constructor(opts = {}) {
    this.clock = opts.clock || new SimClock()
    this.events = new Events()
    this.nodes = new Map()
    this.peers = new Map()
    this.clients = new Set()
    this.sendBehaviors = new Map()
  }
  addNode(node) {
    this.nodes.set(node.rpcAddr, node)
    return node
  }
  addPeer(peer) {
    this.peers.set(peer.addr, peer)
    return peer
  }
  attachClient(client) {
    this.clients.add(client)
    const node = this.nodes.get(client.rpcServerAddr)
    if (!node || node.failConnect) {
      this.clock.setTimeout(async () => client.emit('connectFailed', new Error('connect_failed')), node ? node.connectDelay : 0)
      return
    }
    this.clock.setTimeout(async () => {
      client.emit('connect', { node })
      const ids = Object.keys(client.clients)
      for (let i = 0; i < ids.length; i++) {
        const delay = node.readyPlan[i] != null ? node.readyPlan[i] : node.readyPlan[node.readyPlan.length - 1] || 0
        this.clock.setTimeout(async () => {
          client.ready.add(ids[i])
          client.clients[ids[i]].emit('connect', { node })
        }, delay)
      }
      if (!ids.length) client.ready.add('single')
    }, node.connectDelay)
  }
  detachClient(client) {
    this.clients.delete(client)
  }
  setSendBehavior(key, value) {
    this.sendBehaviors.set(key, Array.isArray(value) ? [...value] : [value])
  }
  async send(client, dest, payload, opts = {}) {
    const key = `${client.addr}->${dest}`
    const steps = this.sendBehaviors.get(key) || []
    const behavior = steps.length ? steps.shift() : null
    this.sendBehaviors.set(key, steps)
    if (behavior === 'timeout') throw new Error('timeout')
    const peer = this.peers.get(dest)
    if (!peer) throw new Error('offline')
    const meta = opts.meta || {}
    const deliveries = behavior === 'duplicate' ? 2 : 1
    let result = null
    for (let i = 0; i < deliveries; i++) {
      result = await peer.receive({ src: client.addr, dst: dest, payload, meta })
    }
    if (behavior === 'reply_loss') throw new Error('reply_lost')
    return result
  }
}

module.exports = {
  SimClock,
  SimNetwork,
  SimRpcNode,
  SimPeer,
  SimClient,
  SimSubClient,
  SimNknStore,
}
