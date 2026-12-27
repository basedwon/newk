// lib/services/consensus-service.js

const ConsensusService = require(
  '../consensus/service',
)
const MemoryConsensusStore = require(
  '../consensus/memory-store',
)
const RaftNode = require(
  '../consensus/raft-node',
)

const ROUTE = 'consensus/v1/protocol'

class ConsensusHostService {
  constructor(opts = {}) {
    this.opts = { ...opts }
    this.newk = opts.newk || null
    this.identity = opts.identity || null
    this.clock = opts.clock || null
    this.storeFactory =
      opts.storeFactory || null
    this.groups = new Map()
    this.pendingProtocol = new Set()
    this.started = false
    this.routesBound = false
    this.unroute = null
  }
  async init(opts = {}) {
    this.opts = {
      ...this.opts,
      ...opts,
    }
    if (opts.newk)
      this.newk = opts.newk
    if (opts.identity)
      this.identity = opts.identity
    if (opts.clock)
      this.clock = opts.clock
    if (opts.storeFactory)
      this.storeFactory = opts.storeFactory
    this.bindRoutes()
    return this
  }
  attach(newk) {
    if (newk)
      this.newk = newk
    const self = this

    const consensus = async function (
      groupId,
      command,
      opts = {},
    ) {
      return self.propose(
        groupId,
        command,
        opts,
      )
    }

    consensus.host = this.host.bind(this)
    consensus.close = this.close.bind(this)
    consensus.propose =
      this.propose.bind(this)
    consensus.read = this.read.bind(this)
    consensus.status = this.status.bind(this)
    consensus.groups =
      this.listGroups.bind(this)
    consensus.leader =
      this.leader.bind(this)
    consensus.membership =
      this.membership.bind(this)
    consensus.addNode =
      this.addNode.bind(this)
    consensus.removeNode =
      this.removeNode.bind(this)
    consensus.changeMembership =
      this.changeMembership.bind(this)
    consensus.transferLeadership =
      this.transferLeadership.bind(this)
    consensus.compact =
      this.compact.bind(this)

    newk.consensus = consensus
    return this
  }
  bindRoutes() {
    if (
      !this.newk ||
      this.routesBound
    ) {
      return this
    }

    this.unroute = this.newk.route(
      ROUTE,
      async (data, msg, ctx) => {
        return this.acceptProtocol(
          data,
          ctx,
        )
      },
    )
    this.routesBound = true
    return this
  }
  async start() {
    if (this.started)
      return this
    const started = []
    try {
      for (const record of this.groups.values()) {
        await record.raft.start()
        started.push(record)
      }
      this.started = true
      return this
    } catch (error) {
      for (const record of started.reverse()) {
        try {
          await record.raft.stop()
        } catch (stopError) {}
      }
      this.started = false
      throw error
    }
  }
  async stop() {
    if (!this.started)
      return this
    for (const record of this.groups.values())
      await record.raft.stop()
    this.started = false
    return this
  }
  selfId() {
    if (
      !this.identity ||
      typeof this.identity.getAddr !==
        'function'
    ) {
      throw new Error(
        'Newk consensus identity required',
      )
    }
    return this.identity.getAddr()
  }
  normalizeGroupId(value) {
    const groupId = String(value || '')
      .trim()
    if (!groupId)
      throw new Error(
        'Newk consensus group id required',
      )
    return groupId
  }
  createStore(groupId, opts = {}) {
    if (opts.store)
      return opts.store
    if (this.storeFactory) {
      const store = this.storeFactory({
        groupId,
        nodeId: this.selfId(),
        newk: this.newk,
      })
      if (store)
        return store
    }
    return new MemoryConsensusStore()
  }
  createPeer() {
    return {
      send: async envelope => {
        return this.sendProtocol(envelope)
      },
    }
  }
  raftOpts(
    service,
    membership,
    opts = {},
  ) {
    const names = [
      'electionTimeoutMin',
      'electionTimeoutMax',
      'heartbeatInterval',
      'readTimeoutMs',
      'random',
      'beforeVoteSave',
      'afterVoteSave',
    ]
    const out = {
      service,
      membership,
    }
    const clock =
      opts.clock || this.clock
    if (clock)
      out.clock = clock
    for (const name of names) {
      if (opts[name] != null)
        out[name] = opts[name]
    }
    return out
  }
  async host(groupId, opts = {}) {
    groupId =
      this.normalizeGroupId(groupId)
    if (this.groups.has(groupId))
      throw new Error(
        'Newk consensus group already hosted',
      )
    if (
      !Array.isArray(opts.membership) ||
      !opts.membership.length
    ) {
      throw new Error(
        'Newk consensus membership required',
      )
    }
    if (
      !opts.stateMachine ||
      typeof opts.stateMachine !==
        'object'
    ) {
      throw new Error(
        'Newk consensus state machine required',
      )
    }

    const clock =
      opts.clock || this.clock
    const service =
      new ConsensusService({
        nodeId: this.selfId(),
        groupId,
        clock,
        store:
          this.createStore(
            groupId,
            opts,
          ),
        stateMachine:
          opts.stateMachine,
        peer: this.createPeer(),
      })
    const raft = new RaftNode(
      this.raftOpts(
        service,
        opts.membership,
        {
          ...this.opts,
          ...opts,
          clock,
        },
      ),
    )
    const record = {
      groupId,
      raft,
      service,
      stateMachine:
        opts.stateMachine,
    }
    this.groups.set(groupId, record)

    try {
      if (this.started)
        await raft.start()
    } catch (error) {
      this.groups.delete(groupId)
      throw error
    }

    return this.groupStatus(record)
  }
  async close(groupId) {
    const record = this.group(groupId)
    await record.raft.stop()
    this.groups.delete(record.groupId)
    return true
  }
  group(groupId) {
    groupId =
      this.normalizeGroupId(groupId)
    const record = this.groups.get(groupId)
    if (!record) {
      throw new Error(
        `Newk consensus group not hosted: ${groupId}`,
      )
    }
    return record
  }
  sendProtocol(envelope) {
    if (
      !envelope ||
      !envelope.to
    ) {
      throw new Error(
        'Newk consensus protocol recipient required',
      )
    }

    const delivery = Promise.resolve()
      .then(() => {
        return this.newk.cast(
          envelope.to,
          ROUTE,
          envelope,
          {
            meta: {
              consensus: true,
              groupId: envelope.groupId,
            },
          },
        )
      })
    this.pendingProtocol.add(delivery)
    delivery.catch(error => {
      if (
        this.newk &&
        this.newk.events &&
        typeof this.newk.events.emit ===
          'function'
      ) {
        this.newk.events.emit(
          'consensus:error',
          error,
          {
            groupId: envelope.groupId,
            to: envelope.to,
            type: envelope.type,
          },
          this,
        )
      }
    }).finally(() => {
      this.pendingProtocol.delete(delivery)
    })

    return {
      ok: true,
      queued: true,
    }
  }
  async flush() {
    while (this.pendingProtocol.size) {
      await Promise.allSettled(
        [...this.pendingProtocol],
      )
    }
    return true
  }
  async acceptProtocol(
    envelope,
    ctx = {},
  ) {
    if (
      !envelope ||
      typeof envelope !== 'object'
    ) {
      throw new Error(
        'Newk consensus protocol envelope required',
      )
    }
    if (
      !ctx.src ||
      envelope.from !== ctx.src
    ) {
      throw new Error(
        'Newk consensus protocol source mismatch',
      )
    }
    const record = this.group(
      envelope.groupId,
    )
    return record.service.dispatch(envelope)
  }
  async propose(
    groupId,
    command,
    opts = {},
  ) {
    return this.group(groupId)
      .raft.propose(command, opts)
  }
  async read(
    groupId,
    query,
    opts = {},
  ) {
    return this.group(groupId)
      .raft.read(query, opts)
  }
  async addNode(groupId, nodeId) {
    return this.group(groupId)
      .raft.addNode(nodeId)
  }
  async removeNode(groupId, nodeId) {
    return this.group(groupId)
      .raft.removeNode(nodeId)
  }
  async changeMembership(
    groupId,
    members,
  ) {
    return this.group(groupId)
      .raft.changeMembership(members)
  }
  async transferLeadership(
    groupId,
    target,
  ) {
    return this.group(groupId)
      .raft.transferLeadership(target)
  }
  async compact(groupId) {
    return this.group(groupId)
      .raft.compact()
  }
  leader(groupId) {
    return this.group(groupId)
      .raft.snapshot().leaderId
  }
  membership(groupId) {
    return this.group(groupId)
      .service.getDurableState()
      .membership
  }
  groupStatus(record) {
    return {
      groupId: record.groupId,
      nodeId: record.service.nodeId,
      raft: record.raft.snapshot(),
      service: record.service.snapshot(),
    }
  }
  status(groupId = null) {
    if (groupId)
      return this.groupStatus(
        this.group(groupId),
      )
    return this.listGroups()
  }
  listGroups() {
    return [...this.groups.values()]
      .map(record => {
        return this.groupStatus(record)
      })
      .sort((left, right) => {
        return left.groupId
          .localeCompare(right.groupId)
      })
  }
}

ConsensusHostService.ROUTE = ROUTE

module.exports = ConsensusHostService
