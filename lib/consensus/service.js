// lib/consensus/service.js

const { Events } = require('../utils')
const { createEnvelope, validateEnvelope } = require('./protocol')
const Membership = require('./membership')

const STORE_VERSION = 3

class ConsensusService {
  constructor(opts = {}) {
    if (!opts.nodeId || !opts.groupId)
      throw new Error('consensus_node_and_group_required')
    this.nodeId = opts.nodeId
    this.groupId = opts.groupId
    this.clock = opts.clock || { now: () => Date.now(), deterministic: false }
    if (!this.clock || typeof this.clock.now !== 'function')
      throw new Error('consensus_clock_now_required')
    this.store = opts.store || null
    this.stateMachine = opts.stateMachine || null
    this.peer = opts.peer || null
    this.events = opts.events || new Events()
    this.proposals = new Map()
    this.applied = new Map()
    this.pendingApplications = new Map()
    this.applying = new Map()
    this.durableMutation = Promise.resolve()
    this.handlers = new Map()
    this.sequence = 0
    this.durable = createDurableState()
    this.status = {
      state: 'idle',
      nodeId: this.nodeId,
      groupId: this.groupId,
      started: false,
      committedMembership: null,
      membershipConfiguration: null,
      metrics: {
        proposals: 0,
        duplicateProposals: 0,
        committed: 0,
        messages: 0,
        rejectedMessages: 0,
      },
    }
  }
  async start() {
    if (this.status.started)
      return this.snapshot()
    if (this.store && typeof this.store.load === 'function') {
      const saved = await this.store.load(this.groupId)
      if (saved != null) {
        const needsMigration = saved.version !== STORE_VERSION
        const migrated = migrateDurableState(saved)
        this.restoreDurable(migrated)
        if (needsMigration) {
          migrated.revision += 1
          await this.persist(migrated)
          this.restoreDurable(migrated)
        }
      }
    }
    await this.restoreAndReplay()
    this.status.state = 'started'
    this.status.started = true
    this.emit('started')
    return this.snapshot()
  }
  async stop() {
    if (!this.status.started)
      return this.snapshot()
    this.status.state = 'stopped'
    this.status.started = false
    this.emit('stopped')
    return this.snapshot()
  }
  setCommittedMembership(members) {
    if (members == null) {
      this.status.committedMembership = null
      this.status.membershipConfiguration = null
    } else {
      const configuration = Membership.stable(members)
      this.status.committedMembership = Membership.voters(
        configuration,
      )
      this.status.membershipConfiguration = clone(
        configuration,
      )
    }
    this.emit('membership')
    return this.snapshot()
  }
  async ensureCommittedMembership(members) {
    this.requireStarted()
    const configuration = Membership.stable(members)
    if (this.durable.membership == null) {
      await this.updateDurable(next => {
        if (next.membership == null)
          next.membership = clone(configuration)
      })
    }
    this.syncMembershipStatus()
    return clone(this.durable.membership)
  }
  routeProtocol(type, handler) {
    if (!type || typeof handler !== 'function')
      throw new Error('consensus_protocol_handler_required')
    this.handlers.set(type, handler)
    return () => this.handlers.delete(type)
  }
  createEnvelope(type, payload, opts = {}) {
    return createEnvelope({
      type,
      payload,
      groupId: this.groupId,
      from: this.nodeId,
      to: opts.to,
      id: opts.id || `${this.nodeId}:${++this.sequence}`,
      correlationId: opts.correlationId,
      sentAt: opts.sentAt == null ? this.clock.now() : opts.sentAt,
    })
  }
  async sendProtocol(type, payload, opts = {}) {
    if (!this.peer || typeof this.peer.send !== 'function')
      throw new Error('consensus_peer_send_required')
    const envelope = this.createEnvelope(type, payload, opts)
    const result = await this.peer.send(envelope)
    return { envelope, result }
  }
  receive(envelope) {
    try {
      validateEnvelope(envelope)
      if (envelope.groupId !== this.groupId)
        throw new Error('consensus_group_mismatch')
    } catch (error) {
      this.increment('rejectedMessages')
      this.events.emit('rejected', { envelope, error })
      return { ok: false, error: error.message }
    }
    this.increment('messages')
    this.events.emit('message', envelope)
    return { ok: true, envelope }
  }
  async dispatch(envelope) {
    const received = this.receive(envelope)
    if (!received.ok)
      return received
    const handler = this.handlers.get(envelope.type)
    if (!handler)
      return this.reject(envelope, 'consensus_protocol_handler_unknown')
    return {
      ok: true,
      envelope,
      result: await handler(envelope.payload, envelope),
    }
  }
  async propose(command, opts = {}) {
    this.requireStarted()
    const idempotencyKey = opts.idempotencyKey || opts.proposalId
    if (!idempotencyKey || typeof idempotencyKey !== 'string')
      throw new Error('consensus_idempotency_key_required')
    return this.mutateDurable(async () => {
      const existing = this.proposals.get(idempotencyKey)
      if (existing) {
        this.validateProposalMatch(existing, command, opts)
        this.increment('duplicateProposals')
        this.events.emit('proposal:duplicate', existing)
        return proposalResult(existing, true)
      }
      const proposal = freeze({
        ok: true,
        status: 'pending',
        proposalId: opts.proposalId || idempotencyKey,
        idempotencyKey,
        command: clone(command),
        correlationId: opts.proposalId || idempotencyKey,
        submittedAt: this.clock.now(),
        result: null,
        resolvedAt: null,
      })
      const next = this.getDurableState()
      next.proposals.push(proposal)
      next.revision += 1
      await this.persist(next)
      this.restoreDurable(next)
      this.increment('proposals')
      this.events.emit('proposal', proposal)
      return proposalResult(proposal, false)
    })
  }
  async resolveProposal(idempotencyKey, result, opts = {}) {
    this.requireStarted()
    return this.mutateDurable(async () => {
      const proposal = this.proposals.get(idempotencyKey)
      if (!proposal)
        throw new Error('consensus_proposal_unknown')
      if (opts.correlationId && opts.correlationId !== proposal.proposalId)
        throw new Error('consensus_proposal_correlation_mismatch')
      if (proposal.status === 'resolved')
        return proposalResult(proposal, true)
      const resolved = freeze({
        ...proposal,
        status: 'resolved',
        result: clone(result),
        resolvedAt: this.clock.now(),
      })
      const next = this.getDurableState()
      next.proposals = next.proposals.map(item => {
        return item.idempotencyKey === idempotencyKey ? resolved : item
      })
      next.revision += 1
      await this.persist(next)
      this.restoreDurable(next)
      this.events.emit('proposal:resolved', resolved)
      return proposalResult(resolved, false)
    })
  }
  getDurableState() {
    return clone(this.durable)
  }
  async saveDurableState(state) {
    this.requireStarted()
    validateDurableState(state)
    return this.mutateDurable(async () => {
      if (state.revision !== this.durable.revision)
        throw new Error('consensus_durable_state_stale')
      const next = clone(state)
      next.revision += 1
      await this.persist(next)
      this.restoreDurable(next)
      return this.getDurableState()
    })
  }
  async updateDurable(mutator) {
    this.requireStarted()
    return this.mutateDurable(async () => {
      const next = this.getDurableState()
      const result = await mutator(next)
      next.revision += 1
      validateDurableState(next)
      await this.persist(next)
      this.restoreDurable(next)
      return result == null ? this.getDurableState() : result
    })
  }
  async appendProposal(command, opts = {}) {
    this.requireStarted()
    const idempotencyKey = opts.idempotencyKey || opts.proposalId
    if (!idempotencyKey || typeof idempotencyKey !== 'string' ||
      !Number.isInteger(opts.term) || opts.term < 1)
      throw new Error('consensus_idempotency_key_required')
    return this.updateDurable(next => {
      const existing = next.proposals.find(item => {
        return item.idempotencyKey === idempotencyKey
      })
      if (existing) {
        this.validateProposalMatch(existing, command, opts)
        this.increment('duplicateProposals')
        return proposalResult(existing, true)
      }
      const proposal = freeze({
        ok: true, status: 'pending', proposalId: opts.proposalId || idempotencyKey,
        idempotencyKey, command: clone(command),
        correlationId: opts.proposalId || idempotencyKey,
        submittedAt: this.clock.now(), result: null, resolvedAt: null,
      })
      const last = next.log[next.log.length - 1]
      next.proposals.push(proposal)
      next.log.push(freeze({
        index: last ? last.index + 1 : next.logBase.index + 1,
        term: opts.term,
        command: clone(command),
        proposalId: proposal.proposalId,
        idempotencyKey,
        correlationId: proposal.correlationId,
      }))
      this.increment('proposals')
      return proposalResult(proposal, false)
    })
  }
  async appendMembership(configuration, opts = {}) {
    this.requireStarted()
    if (!Number.isInteger(opts.term) || opts.term < 1)
      throw new Error('raft_membership_term_required')
    const normalized = Membership.normalizeConfiguration(
      configuration,
    )
    return this.updateDurable(next => {
      const last = next.log[next.log.length - 1]
      const entry = freeze({
        index: last
          ? last.index + 1
          : next.logBase.index + 1,
        term: opts.term,
        kind: 'membership',
        configuration: clone(normalized),
      })
      next.log.push(entry)
      return clone(entry)
    })
  }
  async appendEntries(entries, opts = {}) {
    this.requireStarted()
    return this.updateDurable(next => {
      let index = opts.prevLogIndex + 1
      for (const entry of entries) {
        if (entry.index !== index)
          throw new Error('consensus_log_entries_invalid')
        const existing = next.log.find(item => item.index === index)
        if (existing && !sameValue(existing, entry)) {
          if (index <= next.commitIndex)
            throw new Error('consensus_committed_log_conflict')
          const removed = next.log.filter(item => item.index >= index)
          next.log = next.log.filter(item => item.index < index)
          const keys = new Set(
            removed.map(item => item.idempotencyKey)
              .filter(Boolean),
          )
          next.proposals = next.proposals.filter(proposal => {
            return proposal.status === 'resolved' || !keys.has(
              proposal.idempotencyKey,
            )
          })
        }
        if (!next.log.find(item => item.index === index)) {
          next.log.push(freeze(clone(entry)))
          if (!isMembershipEntry(entry) &&
            !next.proposals.some(item => {
              return item.idempotencyKey === entry.idempotencyKey
            })) {
            next.proposals.push(freeze({
              ok: true, status: 'pending', proposalId: entry.proposalId,
              idempotencyKey: entry.idempotencyKey,
              correlationId: entry.correlationId,
              command: clone(entry.command), submittedAt: this.clock.now(),
              result: null, resolvedAt: null,
            }))
          }
        }
        index += 1
      }
      const tail = next.log[next.log.length - 1]
      next.commitIndex = Math.min(Math.max(next.commitIndex,
        opts.leaderCommit || 0), tail ? tail.index : next.logBase.index)
    })
  }
  async commitThrough(index) {
    this.requireStarted()
    return this.updateDurable(next => {
      const tail = next.log[next.log.length - 1]
      if (!Number.isInteger(index) || !tail || index > tail.index)
        throw new Error('consensus_commit_index_invalid')
      next.commitIndex = Math.max(next.commitIndex, index)
    })
  }
  async applyCommitted(entry) {
    this.requireStarted()
    if (!entry || entry.committed !== true ||
      !Number.isInteger(entry.index) ||
      entry.index < 1)
      throw new Error('consensus_committed_entry_required')
    if (isMembershipEntry(entry))
      return this.applyMembershipEntry(entry)
    const applied = this.applied.get(entry.index)
    if (applied)
      return clone(applied.result)
    const inFlight = this.applying.get(entry.index)
    if (inFlight)
      return inFlight
    if (this.pendingApplications.has(entry.index))
      return this.retryPendingApplication(entry.index)
    if (entry.index !== this.durable.appliedIndex + 1)
      throw new Error('consensus_committed_entry_out_of_order')
    if (!this.stateMachine || typeof this.stateMachine.apply !== 'function')
      throw new Error('consensus_state_machine_apply_required')
    const application = this.applyEntry(entry)
    this.applying.set(entry.index, application)
    try {
      return await application
    } finally {
      this.applying.delete(entry.index)
    }
  }
  async applyMembershipEntry(entry) {
    const applied = this.applied.get(entry.index)
    if (applied)
      return clone(applied.result)
    if (entry.index !== this.durable.appliedIndex + 1)
      throw new Error('consensus_committed_entry_out_of_order')
    const configuration = Membership.normalizeConfiguration(
      entry.configuration,
    )
    const result = {
      membership: clone(configuration),
    }
    await this.updateDurable(next => {
      next.membership = clone(configuration)
      next.appliedIndex = entry.index
      next.commitIndex = Math.max(
        next.commitIndex,
        entry.index,
      )
      next.applied.push(freeze({
        index: entry.index,
        result: clone(result),
      }))
    })
    this.increment('committed')
    this.events.emit('committed', {
      entry: clone(entry),
      result: clone(result),
    })
    return clone(result)
  }
  async applyEntry(entry) {
    const result = await this.stateMachine.apply(clone(entry.command), {
      groupId: this.groupId,
      nodeId: this.nodeId,
      index: entry.index,
    })
    const outcome = freeze({ index: entry.index, result: clone(result) })
    this.pendingApplications.set(entry.index, {
      entry: clone(entry),
      outcome,
    })
    return this.persistPendingApplication(entry.index)
  }
  async snapshotStateMachine() {
    this.requireStarted()
    if (!this.stateMachine || typeof this.stateMachine.snapshot !== 'function')
      throw new Error('consensus_state_machine_snapshot_required')
    const snapshot = clone(await this.stateMachine.snapshot())
    return this.updateDurable(next => { next.stateMachineSnapshot = snapshot })
      .then(() => clone(snapshot))
  }
  async compact() {
    this.requireStarted()
    if (!this.stateMachine || typeof this.stateMachine.snapshot !== 'function')
      throw new Error('consensus_state_machine_snapshot_required')
    const data = clone(await this.stateMachine.snapshot())
    return this.updateDurable(next => {
      const index = next.appliedIndex
      const entry = index === next.logBase.index ? null : next.log.find(item => {
        return item.index === index
      })
      if (index !== next.logBase.index && !entry)
        throw new Error('consensus_snapshot_frontier_invalid')
      next.logBase = { index, term: entry ? entry.term : next.logBase.term }
      next.snapshot = {
        index,
        term: next.logBase.term,
        data,
      }
      if (next.membership != null) {
        next.snapshot.membership = clone(
          next.membership,
        )
      }
      next.stateMachineSnapshot = data
      next.log = next.log.filter(item => item.index > index)
      next.applied = next.applied.filter(item => item.index > index)
    })
  }
  async installSnapshot(snapshot) {
    this.requireStarted()
    if (!validSnapshot(snapshot))
      throw new Error('consensus_snapshot_invalid')
    if (snapshot.index < this.durable.logBase.index)
      return this.getDurableState()
    const rollback = this.getDurableState()
    const installed = await this.updateDurable(next => {
      if (snapshot.index < next.logBase.index)
        return false
      next.logBase = { index: snapshot.index, term: snapshot.term }
      next.snapshot = clone(snapshot)
      next.stateMachineSnapshot = clone(snapshot.data)
      if (snapshot.membership != null) {
        next.membership = Membership.normalizeConfiguration(
          snapshot.membership,
        )
      }
      next.log = next.log.filter(entry => entry.index > snapshot.index)
      next.applied = next.applied.filter(entry => entry.index > snapshot.index)
      next.commitIndex = Math.max(next.commitIndex, snapshot.index)
      next.appliedIndex = snapshot.index
      return true
    })
    if (!installed)
      return this.getDurableState()
    try {
      await this.restoreStateMachine(snapshot.data)
      return this.getDurableState()
    } catch (error) {
      await this.updateDurable(next => {
        for (const key of Object.keys(rollback))
          if (key !== 'revision')
            next[key] = clone(rollback[key])
      })
      await this.restoreStateMachine(rollback.stateMachineSnapshot).catch(() => {})
      throw error
    }
  }
  async restoreStateMachine(snapshot = this.durable.stateMachineSnapshot) {
    if (!this.stateMachine || typeof this.stateMachine.restore !== 'function')
      throw new Error('consensus_state_machine_restore_required')
    await this.stateMachine.restore(clone(snapshot))
  }
  async restoreAndReplay() {
    if (this.durable.snapshot) {
      if (!this.stateMachine ||
        typeof this.stateMachine.restore !== 'function')
        throw new Error(
          'consensus_state_machine_restore_required',
        )
      await this.restoreStateMachine(
        this.durable.snapshot.data,
      )
    }
    if (this.durable.commitIndex <=
      this.durable.logBase.index)
      return
    this.status.started = true
    try {
      for (
        let index = this.durable.logBase.index + 1;
        index <= this.durable.commitIndex;
        index++
      ) {
        const entry = this.durable.log.find(item => {
          return item.index === index
        })
        if (!entry)
          throw new Error('consensus_store_state_invalid')
        if (isMembershipEntry(entry)) {
          if (index > this.durable.appliedIndex) {
            await this.applyCommitted({
              ...entry,
              committed: true,
            })
          }
          continue
        }
        if (!this.stateMachine ||
          typeof this.stateMachine.apply !== 'function')
          throw new Error(
            'consensus_state_machine_apply_required',
          )
        if (index <= this.durable.appliedIndex) {
          await this.stateMachine.apply(
            clone(entry.command),
            {
              groupId: this.groupId,
              nodeId: this.nodeId,
              index,
            },
          )
        } else {
          await this.applyCommitted({
            ...entry,
            committed: true,
          })
        }
      }
    } finally {
      this.status.started = false
    }
  }
  snapshot() {
    return clone(this.status)
  }
  async retryPendingApplication(index) {
    const pending = this.pendingApplications.get(index)
    if (!pending)
      return clone(this.applied.get(index).result)
    const existing = this.applying.get(index)
    if (existing)
      return existing
    const retry = this.persistPendingApplication(index)
    this.applying.set(index, retry)
    try {
      return await retry
    } finally {
      this.applying.delete(index)
    }
  }
  async persistPendingApplication(index) {
    return this.mutateDurable(async () => {
      const pending = this.pendingApplications.get(index)
      if (!pending)
        return clone(this.applied.get(index).result)
      const existing = this.applied.get(index)
      if (existing)
        return clone(existing.result)
      if (index !== this.durable.appliedIndex + 1)
        throw new Error('consensus_committed_entry_out_of_order')
      const next = this.getDurableState()
      next.appliedIndex = index
      next.commitIndex = Math.max(next.commitIndex, index)
      next.applied.push(pending.outcome)
      const entry = next.log.find(item => item.index === index)
      if (entry && entry.idempotencyKey) {
        next.proposals = next.proposals.map(proposal => {
          if (proposal.idempotencyKey !== entry.idempotencyKey ||
            proposal.status === 'resolved')
            return proposal
          return freeze({
            ...proposal,
            status: 'resolved',
            result: clone(pending.outcome.result),
            resolvedAt: this.clock.now(),
          })
        })
      }
      next.revision += 1
      await this.persist(next)
      this.restoreDurable(next)
      this.pendingApplications.delete(index)
      this.increment('committed')
      this.events.emit('committed', {
        entry: clone(pending.entry),
        result: clone(pending.outcome.result),
      })
      return clone(pending.outcome.result)
    })
  }
  async mutateDurable(fn) {
    const previous = this.durableMutation
    let release
    this.durableMutation = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }
  requireStarted() {
    if (!this.status.started)
      throw new Error('consensus_not_started')
  }
  async persist(state = this.durable) {
    if (!this.store || typeof this.store.save !== 'function')
      return
    const expectedRevision = state.revision - 1
    try {
      await this.store.save(this.groupId, clone(state), expectedRevision)
    } catch (error) {
      if (error.message !== 'consensus_store_revision_stale')
        throw error
      await this.reloadDurable()
      throw new Error('consensus_durable_state_stale')
    }
  }
  async reloadDurable() {
    if (!this.store || typeof this.store.load !== 'function')
      return
    const saved = await this.store.load(this.groupId)
    if (saved != null)
      this.restoreDurable(saved)
  }
  restoreDurable(saved) {
    validateDurableState(saved)
    this.durable = clone(saved)
    this.proposals.clear()
    this.applied.clear()
    this.pendingApplications.clear()
    for (const proposal of saved.proposals)
      this.proposals.set(proposal.idempotencyKey, freeze(clone(proposal)))
    for (const outcome of saved.applied)
      this.applied.set(outcome.index, freeze(clone(outcome)))
    this.syncMembershipStatus()
  }
  syncMembershipStatus() {
    const configuration = this.durable.membership
    this.status.membershipConfiguration =
      configuration == null
        ? null
        : clone(configuration)
    this.status.committedMembership =
      configuration == null
        ? null
        : Membership.voters(configuration)
  }
  validateProposalMatch(proposal, command, opts) {
    if (opts.proposalId && opts.proposalId !== proposal.proposalId ||
      !sameValue(command, proposal.command))
      throw new Error('consensus_idempotency_collision')
  }
  reject(envelope, message) {
    this.increment('rejectedMessages')
    const error = new Error(message)
    this.events.emit('rejected', { envelope, error })
    return { ok: false, error: message }
  }
  increment(name) {
    this.status.metrics[name] += 1
    this.events.emit('metrics', this.snapshot())
  }
  emit(name) {
    this.events.emit(name, this.snapshot())
    this.events.emit('status', this.snapshot())
  }
}

function createDurableState() {
  return {
    version: STORE_VERSION,
    revision: 0,
    term: 0,
    votedFor: null,
    membership: null,
    logBase: { index: 0, term: 0 },
    log: [],
    snapshot: null,
    commitIndex: 0,
    appliedIndex: 0,
    applied: [],
    proposals: [],
    stateMachineSnapshot: null,
  }
}

function validateDurableState(state) {
  const fields = [
    'version', 'revision', 'term', 'votedFor', 'membership',
    'logBase', 'log', 'snapshot',
    'commitIndex', 'appliedIndex', 'applied', 'proposals',
    'stateMachineSnapshot',
  ]
  if (!isObject(state) || fields.some(field => !has(state, field)) ||
    state.version !== STORE_VERSION || !Number.isInteger(state.revision) ||
    state.revision < 0 || !Number.isInteger(state.term) || state.term < 0 ||
    !(state.votedFor == null ||
      typeof state.votedFor === 'string') ||
    !(state.membership == null ||
      Membership.isConfiguration(state.membership)) ||
    !validLogBase(state.logBase) ||
    !Array.isArray(state.log) ||
    !Array.isArray(state.proposals) || !Array.isArray(state.applied) ||
    !Number.isInteger(state.commitIndex) || !Number.isInteger(state.appliedIndex) ||
    state.commitIndex < state.logBase.index ||
    state.appliedIndex < state.logBase.index ||
    state.appliedIndex > state.commitIndex ||
    !validSnapshotState(state.snapshot, state.logBase, state.stateMachineSnapshot))
    throw new Error('consensus_store_state_invalid')
  let previousLog = { index: state.logBase.index, term: state.logBase.term }
  for (let index = 0; index < state.log.length; index++) {
    const entry = state.log[index]
    if (!validLogEntry(entry) || entry.index !== previousLog.index + 1 ||
      entry.term < previousLog.term)
      throw new Error('consensus_store_state_invalid')
    previousLog = entry
  }
  if (state.commitIndex > previousLog.index && (state.log.length ||
    state.logBase.index > 0))
    throw new Error('consensus_store_state_invalid')
  const keys = new Set()
  for (const proposal of state.proposals) {
    if (!validProposal(proposal) || keys.has(proposal.idempotencyKey))
      throw new Error('consensus_store_state_invalid')
    keys.add(proposal.idempotencyKey)
  }
  if (state.applied.length !== state.appliedIndex - state.logBase.index)
    throw new Error('consensus_store_state_invalid')
  for (let index = 0; index < state.applied.length; index++) {
    const outcome = state.applied[index]
    if (!isObject(outcome) || outcome.index !== state.logBase.index + index + 1 ||
      !has(outcome, 'result'))
      throw new Error('consensus_store_state_invalid')
  }
}

function migrateDurableState(state) {
  if (!state || ![1, 2, 3].includes(state.version))
    return state
  const migrated = clone(state)
  if (migrated.version === 1) {
    migrated.version = 2
    if (migrated.snapshot &&
      Number.isInteger(migrated.snapshot.index)) {
      const baseIndex = migrated.snapshot.index
      const baseTerm = migrated.snapshot.term
      migrated.logBase = {
        index: baseIndex,
        term: baseTerm,
      }
      migrated.stateMachineSnapshot = clone(
        migrated.snapshot.data,
      )
      migrated.log = (migrated.log || []).filter(entry => {
        return entry.index > baseIndex
      })
      const keptKeys = new Set(
        migrated.log.map(entry => {
          return entry.idempotencyKey
        }),
      )
      migrated.proposals = (
        migrated.proposals || []
      ).filter(proposal => {
        return proposal.status === 'resolved' ||
          keptKeys.has(proposal.idempotencyKey)
      })
      migrated.appliedIndex = baseIndex
      migrated.applied = []
    } else {
      migrated.logBase = {
        index: 0,
        term: 0,
      }
      migrated.snapshot = null
      migrated.stateMachineSnapshot = null
    }
    migrated.commitIndex = Math.max(
      migrated.commitIndex || 0,
      migrated.logBase.index,
    )
    migrated.appliedIndex = Math.max(
      migrated.appliedIndex || 0,
      migrated.logBase.index,
    )
    if (migrated.appliedIndex >
      migrated.commitIndex) {
      migrated.commitIndex =
        migrated.appliedIndex
    }
  }
  if (migrated.version === 2) {
    migrated.version = STORE_VERSION
    migrated.membership = null
  }
  return migrated
}
function validLogBase(base) {
  return isObject(base) && Number.isInteger(base.index) && base.index >= 0 &&
    Number.isInteger(base.term) && base.term >= 0
}

function validSnapshot(snapshot) {
  return isObject(snapshot) &&
    Number.isInteger(snapshot.index) &&
    snapshot.index >= 0 &&
    Number.isInteger(snapshot.term) &&
    snapshot.term >= 0 &&
    has(snapshot, 'data') &&
    (!has(snapshot, 'membership') ||
      snapshot.membership == null ||
      Membership.isConfiguration(
        snapshot.membership,
      ))
}

function validSnapshotState(snapshot, base, stateMachineSnapshot) {
  if (snapshot == null)
    return base.index === 0 && base.term === 0
  return validSnapshot(snapshot) && snapshot.index === base.index &&
    snapshot.term === base.term && sameValue(snapshot.data, stateMachineSnapshot)
}

function validLogEntry(entry) {
  if (!isObject(entry) ||
    !Number.isInteger(entry.index) ||
    entry.index < 1 ||
    !Number.isInteger(entry.term) ||
    entry.term < 0)
    return false
  if (isMembershipEntry(entry))
    return true
  if (!has(entry, 'command'))
    return true
  return typeof entry.proposalId === 'string' &&
    typeof entry.idempotencyKey === 'string' &&
    entry.correlationId === entry.proposalId
}

function isMembershipEntry(entry) {
  return isObject(entry) &&
    entry.kind === 'membership' &&
    Membership.isConfiguration(
      entry.configuration,
    )
}

function validProposal(proposal) {
  if (!isObject(proposal) || proposal.ok !== true ||
    typeof proposal.idempotencyKey !== 'string' ||
    typeof proposal.proposalId !== 'string' ||
    typeof proposal.correlationId !== 'string' ||
    proposal.correlationId !== proposal.proposalId ||
    !has(proposal, 'command') || !Number.isFinite(proposal.submittedAt) ||
    !has(proposal, 'result') || !has(proposal, 'resolvedAt'))
    return false
  if (proposal.status === 'pending')
    return proposal.result === null && proposal.resolvedAt === null
  return proposal.status === 'resolved' && Number.isFinite(proposal.resolvedAt)
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function has(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function proposalResult(proposal, duplicate) {
  return freeze({
    ...clone(proposal),
    correlationId: proposal.proposalId,
    duplicate,
  })
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value))
}

function freeze(value) {
  if (!value || typeof value !== 'object')
    return value
  Object.freeze(value)
  for (const child of Object.values(value))
    freeze(child)
  return value
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

module.exports = ConsensusService
