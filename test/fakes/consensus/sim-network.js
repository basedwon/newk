// test/fakes/consensus/sim-network.js

const { Events } = require('../../../lib/utils')

class SimClock {
  constructor(opts = {}) {
    this.time = opts.now || 0
    this.jobs = []
    this.sequence = 0
    this.deterministic = true
  }
  now() {
    return this.time
  }
  setTimeout(fn, delay = 0) {
    const job = {
      id: ++this.sequence,
      runAt: this.time + Math.max(0, delay),
      fn,
      cancelled: false,
    }
    this.jobs.push(job)
    this.jobs.sort((a, b) => a.runAt - b.runAt || a.id - b.id)
    return job
  }
  cancel(job) {
    if (job)
      job.cancelled = true
    return !!job
  }
  async runNext() {
    while (this.jobs.length) {
      const job = this.jobs.shift()
      if (job.cancelled)
        continue
      this.time = job.runAt
      await job.fn()
      return true
    }
    return false
  }
  async advance(ms = 0, opts = {}) {
    const target = this.time + Math.max(0, ms)
    const maxJobs = opts.maxJobs == null ? 10000 : opts.maxJobs
    let count = 0
    while (this.jobs.length && this.jobs[0].runAt <= target) {
      if (count >= maxJobs)
        throw new Error('sim_clock_advance_limit')
      await this.runNext()
      count += 1
    }
    this.time = target
    return count
  }
  async flush(opts = {}) {
    const maxJobs = opts.maxJobs == null ? 10000 : opts.maxJobs
    let count = 0
    while (this.jobs.length) {
      if (count >= maxJobs)
        throw new Error('sim_clock_flush_limit')
      await this.runNext()
      count += 1
    }
    return count
  }
}

class SimConsensusNode {
  constructor(opts = {}) {
    this.id = opts.id
    this.onMessage = opts.onMessage || (() => {})
    this.onCrash = opts.onCrash || (async () => {})
    this.onRestart = opts.onRestart || (async () => {})
    this.alive = true
  }
  receive(message) {
    if (this.alive)
      return this.onMessage(message)
  }
  async crash() {
    this.alive = false
    await this.onCrash()
  }
  async restart(opts = {}) {
    this.alive = false
    await this.onRestart(opts)
    this.alive = true
  }
}

class SimConsensusNetwork {
  constructor(opts = {}) {
    this.clock = opts.clock || new SimClock()
    this.seed = opts.seed == null ? 1 : opts.seed
    this.randomState = this.seed >>> 0
    this.events = new Events()
    this.nodes = new Map()
    this.partitions = new Set()
    this.behaviors = new Map()
    this.held = new Map()
    this.trace = []
    this.observer = opts.observer || null
    this.sequence = 0
  }
  addNode(node) {
    this.nodes.set(node.id, node)
    return node
  }
  observe(fn) {
    this.observer = fn
    return this
  }
  random() {
    this.randomState = (this.randomState + 0x6D2B79F5) >>> 0
    let value = this.randomState
    value = Math.imul(value ^ value >>> 15, value | 1)
    value ^= value + Math.imul(value ^ value >>> 7, value | 61)
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
  choice(values) {
    if (!Array.isArray(values) || !values.length)
      throw new Error('sim_choice_values_required')
    return values[Math.floor(this.random() * values.length)]
  }
  partition(left, right) {
    this.partitions.add(this.linkKey(left, right))
    this.partitions.add(this.linkKey(right, left))
    this.record('partition', { left, right })
  }
  heal(left, right) {
    this.partitions.delete(this.linkKey(left, right))
    this.partitions.delete(this.linkKey(right, left))
    this.record('heal', { left, right })
  }
  drop(from, to, count = 1) {
    return this.behave(from, to, { type: 'drop', count })
  }
  delay(from, to, delay, count = 1) {
    return this.behave(from, to, { type: 'delay', delay, count })
  }
  reorder(from, to, count = 1) {
    return this.behave(from, to, { type: 'reorder', count })
  }
  duplicate(from, to, count = 1) {
    return this.behave(from, to, { type: 'duplicate', count })
  }
  async crash(id) {
    const node = this.nodes.get(id)
    if (!node)
      throw new Error('sim_node_unknown')
    await node.crash()
    this.record('crash', { id })
  }
  async restart(id, opts = {}) {
    const node = this.nodes.get(id)
    if (!node)
      throw new Error('sim_node_unknown')
    await node.restart(opts)
    this.record('restart', { id })
  }
  send(from, to, payload, opts = {}) {
    const message = {
      id: opts.id || `${from}:${++this.sequence}`,
      from,
      to,
      payload,
      sentAt: this.clock.now(),
    }
    if (this.partitions.has(this.linkKey(from, to))) {
      this.record('drop', { message, reason: 'partition' })
      return message.id
    }
    const behavior = this.nextBehavior(from, to)
    if (behavior && behavior.type === 'drop') {
      this.record('drop', { message, reason: 'configured' })
      return message.id
    }
    if (behavior && behavior.type === 'reorder') {
      const key = this.linkKey(from, to)
      const held = this.held.get(key)
      if (!held) {
        this.held.set(key, message)
        this.record('hold', { message })
        return message.id
      }
      this.held.delete(key)
      this.deliver(message, 0)
      this.deliver(held, 0)
      return message.id
    }
    const delay = behavior && behavior.type === 'delay' ? behavior.delay : 0
    const copies = behavior && behavior.type === 'duplicate' ? 2 : 1
    for (let i = 0; i < copies; i++)
      this.deliver({ ...message, copy: i }, delay)
    return message.id
  }
  releaseHeld() {
    for (const message of this.held.values())
      this.deliver(message, 0)
    this.held.clear()
  }
  async flush(opts = {}) {
    this.releaseHeld()
    return this.clock.flush(opts)
  }
  behave(from, to, behavior) {
    const key = this.linkKey(from, to)
    const list = this.behaviors.get(key) || []
    for (let i = 0; i < behavior.count; i++)
      list.push({ ...behavior })
    this.behaviors.set(key, list)
    return this
  }
  nextBehavior(from, to) {
    const key = this.linkKey(from, to)
    const list = this.behaviors.get(key) || []
    const behavior = list.shift() || null
    this.behaviors.set(key, list)
    return behavior
  }
  deliver(message, delay) {
    this.clock.setTimeout(() => {
      const node = this.nodes.get(message.to)
      if (!node || !node.alive) {
        this.record('drop', { message, reason: 'offline' })
        return
      }
      this.record('deliver', { message })
      return node.receive(message)
    }, delay)
  }
  linkKey(from, to) {
    return `${from}->${to}`
  }
  record(type, data) {
    const event = { type, at: this.clock.now(), seed: this.seed, ...data }
    this.trace.push(event)
    this.events.emit(type, event)
    this.events.emit('trace', event)
    if (this.observer)
      this.observer(event)
    return event
  }
}

module.exports = {
  SimClock,
  SimConsensusNode,
  SimConsensusNetwork,
}
