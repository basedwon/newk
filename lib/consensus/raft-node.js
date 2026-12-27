// lib/consensus/raft-node.js

const Membership = require('./membership')

class RaftNode {
  constructor(opts = {}) {
    if (!opts.service)
      throw new Error('raft_service_required')
    this.service = opts.service
    this.nodeId = this.service.nodeId
    this.bootstrapMembership = Membership.stable(
      opts.membership,
    )
    this.configuration = this.bootstrapMembership
    this.membership = Membership.voters(
      this.configuration,
    )
    this.clock = opts.clock || this.service.clock
    this.random = opts.random || Math.random
    this.electionTimeoutMin = opts.electionTimeoutMin == null ? 150 :
      opts.electionTimeoutMin
    this.electionTimeoutMax = opts.electionTimeoutMax == null ? 300 :
      opts.electionTimeoutMax
    this.heartbeatInterval = opts.heartbeatInterval == null ? 50 :
      opts.heartbeatInterval
    if (this.electionTimeoutMin <= 0 ||
      this.electionTimeoutMax < this.electionTimeoutMin ||
      this.heartbeatInterval <= 0)
      throw new Error('raft_timeout_invalid')
    this.beforeVoteSave = opts.beforeVoteSave || null
    this.afterVoteSave = opts.afterVoteSave || null
    this.role = 'follower'
    this.started = false
    this.votes = new Set()
    this.nextIndex = new Map()
    this.matchIndex = new Map()
    this.attempts = new Map()
    this.electionTimer = null
    this.heartbeatTimer = null
    this.timerGeneration = 0
    this.transitionTail = Promise.resolve()
    this.unroutes = []
    this.reads = new Map()
    this.readSequence = 0
    this.readTimeoutMs = opts.readTimeoutMs == null
      ? 1000
      : opts.readTimeoutMs
    this.leaderId = null
    this.lastContact = new Map()
    this.lastLeaderContact = null
    this.transferTarget = null
  }
  async start() {
    if (this.started)
      return this.snapshot()
    await this.service.start()
    try {
      await this.service.ensureCommittedMembership(
        this.bootstrapMembership.members,
      )
      this.refreshConfiguration()
    } catch (error) {
      await this.service.stop()
      throw error
    }
    this.unroutes = [
      this.service.routeProtocol(
        'vote-request',
        (payload, envelope) => {
          return this.handleVoteRequest(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'vote-response',
        (payload, envelope) => {
          return this.handleVoteResponse(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'append-entries',
        (payload, envelope) => {
          return this.handleAppendEntries(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'append-response',
        (payload, envelope) => {
          return this.handleAppendResponse(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'install-snapshot',
        (payload, envelope) => {
          return this.handleInstallSnapshot(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'read-index',
        (payload, envelope) => {
          return this.handleReadIndex(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'read-index-response',
        (payload, envelope) => {
          return this.handleReadIndexResponse(
            payload,
            envelope,
          )
        },
      ),
      this.service.routeProtocol(
        'timeout-now',
        (payload, envelope) => {
          return this.handleTimeoutNow(
            payload,
            envelope,
          )
        },
      ),
    ]
    this.started = true
    this.becomeFollower()
    return this.snapshot()
  }
  async stop() {
    if (!this.started)
      return this.snapshot()
    this.started = false
    this.role = 'follower'
    this.leaderId = null
    this.votes.clear()
    this.cancelTimers()
    this.cancelReads('raft_stopped')
    this.transferTarget = null
    this.unroute()
    await this.service.stop()
    return this.snapshot()
  }
  crash() {
    if (!this.started)
      return this.snapshot()
    this.started = false
    this.role = 'follower'
    this.leaderId = null
    this.votes.clear()
    this.cancelTimers()
    this.cancelReads('raft_crashed')
    this.transferTarget = null
    this.unroute()
    return this.snapshot()
  }
  snapshot() {
    const durable = this.service.getDurableState()
    const health = this.quorumHealth()
    return {
      role: this.role,
      started: this.started,
      term: durable.term,
      votedFor: durable.votedFor,
      leaderId: this.leaderId,
      membership: [...this.membership],
      configuration:
        Membership.normalizeConfiguration(
          this.configuration,
        ),
      votes: [...this.votes].sort(),
      nextIndex: Object.fromEntries(
        this.nextIndex,
      ),
      matchIndex: Object.fromEntries(
        this.matchIndex,
      ),
      commitIndex: durable.commitIndex,
      appliedIndex: durable.appliedIndex,
      operationalState: health.state,
      quorum: health.quorum,
      metrics: {
        term: durable.term,
        leader: this.leaderId,
        commitIndex: durable.commitIndex,
        appliedIndex: durable.appliedIndex,
        peerMatchIndexes: Object.fromEntries(
          this.matchIndex,
        ),
        snapshotFrontier: durable.logBase.index,
      },
    }
  }
  async propose(command, opts = {}) {
    return this.transition(async () => {
      if (!this.started || this.role !== 'leader')
        throw new Error('raft_not_leader')
      if (this.membershipChangeInProgress())
        throw new Error(
          'raft_membership_change_in_progress',
        )
      if (this.transferTarget)
        throw new Error(
          'raft_leader_transfer_in_progress',
        )
      const proposal = await this.service
        .appendProposal(command, {
          ...opts,
          term: this.term(),
        })
      const entry = this.entryForProposal(
        proposal.idempotencyKey,
      )
      this.matchIndex.set(
        this.nodeId,
        entry.index,
      )
      if (this.hasQuorum(
        new Set([this.nodeId]),
      )) {
        await this.advanceCommit()
      } else {
        await this.replicateAll()
      }
      return proposal
    })
  }
  async changeMembership(members) {
    return this.transition(async () => {
      if (!this.started || this.role !== 'leader')
        throw new Error('raft_not_leader')
      if (this.membershipChangeInProgress())
        throw new Error(
          'raft_membership_change_in_progress',
        )
      const durable = this.service.getDurableState()
      if (durable.commitIndex !==
        this.logTail().index ||
        durable.appliedIndex !==
        durable.commitIndex) {
        throw new Error(
          'raft_membership_log_not_settled',
        )
      }
      const current = this.committedConfiguration()
      if (current.phase !== 'stable')
        throw new Error(
          'raft_membership_change_in_progress',
        )
      const next = Membership.stable(members)
      if (Membership.sameConfiguration(
        current,
        next,
      )) {
        return {
          status: 'stable',
          configuration: next,
        }
      }
      const joint = Membership.joint(
        current.members,
        next.members,
      )
      const entry = await this.service
        .appendMembership(joint, {
          term: this.term(),
        })
      this.refreshConfiguration()
      this.matchIndex.set(
        this.nodeId,
        entry.index,
      )
      this.syncReplicationPeers()
      await this.replicateAll()
      if (this.hasReplicationQuorum(
        entry.index,
      )) {
        await this.advanceCommit()
      }
      return {
        status: 'joint',
        index: entry.index,
        configuration: joint,
      }
    })
  }
  async addNode(nodeId) {
    const current = this.committedConfiguration()
    if (current.phase !== 'stable')
      throw new Error(
        'raft_membership_change_in_progress',
      )
    return this.changeMembership([
      ...current.members,
      nodeId,
    ])
  }
  async removeNode(nodeId) {
    const current = this.committedConfiguration()
    if (current.phase !== 'stable')
      throw new Error(
        'raft_membership_change_in_progress',
      )
    if (!current.members.includes(nodeId))
      throw new Error('raft_member_unknown')
    const next = current.members.filter(member => {
      return member !== nodeId
    })
    if (!next.length)
      throw new Error(
        'raft_membership_cannot_be_empty',
      )
    return this.changeMembership(next)
  }
  async transferLeadership(target) {
    return this.transition(async () => {
      if (!this.started || this.role !== 'leader')
        throw new Error('raft_not_leader')
      if (this.membershipChangeInProgress())
        throw new Error(
          'raft_membership_change_in_progress',
        )
      if (!this.membership.includes(target) ||
        target === this.nodeId) {
        throw new Error(
          'raft_leader_transfer_target_invalid',
        )
      }
      if ((this.matchIndex.get(target) || 0) <
        this.logTail().index) {
        await this.sendAppend(target)
        throw new Error(
          'raft_leader_transfer_target_lagging',
        )
      }
      this.transferTarget = target
      await this.service.sendProtocol(
        'timeout-now',
        {
          term: this.term(),
        },
        {
          to: target,
          correlationId:
            `transfer:${this.term()}:${target}`,
        },
      )
      return {
        status: 'transferring',
        target,
        term: this.term(),
      }
    })
  }
  async handleVoteRequest(payload, envelope) {
    return this.transition(() => this.handleVoteRequestNow(payload, envelope))
  }
  async handleVoteResponse(payload, envelope) {
    return this.transition(() => this.handleVoteResponseNow(payload, envelope))
  }
  async handleAppendEntries(payload, envelope) {
    return this.transition(() => this.handleAppendEntriesNow(payload, envelope))
  }
  async handleAppendResponse(payload, envelope) {
    return this.transition(() => {
      return this.handleAppendResponseNow(
        payload,
        envelope,
      )
    })
  }
  async handleTimeoutNow(payload, envelope) {
    return this.transition(async () => {
      if (!this.started ||
        !this.isCommittedEnvelope(envelope) ||
        !validTerm(payload) ||
        payload.term < this.term() ||
        envelope.from !== this.leaderId ||
        !this.isVoter(this.nodeId)) {
        return { ignored: true }
      }
      if (payload.term > this.term())
        await this.updateTerm(payload.term)
      this.becomeFollower()
      await this.startElectionNow()
      return this.snapshot()
    })
  }
  async startElection() {
    return this.transition(() => this.startElectionNow())
  }
  async read(query, opts = {}) {
    if (!opts || !['stale', 'linearizable'].includes(opts.consistency))
      throw new Error('raft_read_consistency_required')
    if (!this.started)
      throw new Error('raft_not_started')
    if (opts.consistency === 'stale')
      return this.readStateMachine(query, 'stale', this.service.getDurableState()
        .appliedIndex)
    return this.readLinearizable(query)
  }
  async readLinearizable(query) {
    if (this.role !== 'leader')
      throw new Error('raft_not_leader')
    const term = this.term()
    const readId = `${this.nodeId}:read:${++this.readSequence}`
    const read = { term, confirmed: new Set([this.nodeId]) }
    this.reads.set(readId, read)
    try {
      if (!this.hasQuorum(
        new Set([this.nodeId]),
      )) {
        const confirmation = this.waitForRead(
          readId,
        )
        await Promise.all(this.membership
          .filter(peer => peer !== this.nodeId)
          .map(peer => this.service.sendProtocol('read-index', { term, readId }, {
            to: peer, correlationId: readId,
          }).catch(() => {})))
        await confirmation
      }
      if (!this.started || this.role !== 'leader' || this.term() !== term)
        throw new Error('raft_read_stepdown')
      await this.applyCommitted()
      return this.readStateMachine(query, 'linearizable', this.service
        .getDurableState().commitIndex)
    } finally {
      const current = this.reads.get(readId)
      if (current)
        this.cancelTimer(current.timer)
      this.reads.delete(readId)
    }
  }
  async readStateMachine(query, consistency, index) {
    if (!this.service.stateMachine || typeof this.service.stateMachine.read !== 'function')
      throw new Error('raft_state_machine_read_required')
    return {
      consistency,
      index,
      result: await this.service.stateMachine.read(query, {
        groupId: this.service.groupId,
        nodeId: this.nodeId,
        index,
        consistency,
      }),
    }
  }
  waitForRead(readId) {
    return new Promise((resolve, reject) => {
      const read = this.reads.get(readId)
      read.resolve = resolve
      read.reject = reject
      read.timer = this.setTimer(() => {
        reject(new Error('raft_read_no_quorum'))
      }, this.readTimeoutMs)
    })
  }
  async handleReadIndex(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) || !payload ||
      !integer(payload.term) || typeof payload.readId !== 'string')
      return { ok: false, term: this.term() }
    if (payload.term < this.term())
      return this.replyReadIndex(envelope.from, payload.readId, false)
    if (payload.term > this.term())
      await this.updateTerm(payload.term)
    this.becomeFollower()
    this.observeLeader(envelope.from)
    return this.replyReadIndex(
      envelope.from,
      payload.readId,
      true,
    )
  }
  async handleReadIndexResponse(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) || !payload ||
      !integer(payload.term) || typeof payload.readId !== 'string' ||
      typeof payload.confirmed !== 'boolean')
      return { ignored: true }
    if (payload.term > this.term()) {
      await this.updateTerm(payload.term)
      return { steppedDown: true }
    }
    const read = this.reads.get(payload.readId)
    if (!read ||
      !payload.confirmed ||
      this.role !== 'leader' ||
      payload.term !== read.term ||
      this.term() !== read.term)
      return { ignored: true }
    this.contactPeer(envelope.from)
    read.confirmed.add(envelope.from)
    if (this.hasQuorum(read.confirmed)) {
      this.cancelTimer(read.timer)
      read.resolve()
    }
    return { ok: true }
  }
  async replyReadIndex(to, readId, confirmed) {
    const payload = { term: this.term(), readId, confirmed }
    if (this.started)
      await this.service.sendProtocol('read-index-response', payload, {
        to, correlationId: readId,
      })
    return payload
  }
  async handleInstallSnapshot(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) || !payload ||
      !integer(payload.term) || !payload.snapshot)
      return { success: false, term: this.term() }
    if (payload.term < this.term())
      return this.replySnapshot(envelope.from, false, {}, envelope)
    if (payload.term > this.term())
      await this.updateTerm(payload.term)
    this.becomeFollower()
    this.observeLeader(envelope.from)
    try {
      await this.service.installSnapshot(
        payload.snapshot,
      )
      this.refreshConfiguration()
      this.resetFollowerTimer()
      return this.replySnapshot(envelope.from, true, {
        matchIndex: payload.snapshot.index,
      }, envelope)
    } catch (error) {
      return this.replySnapshot(envelope.from, false, {}, envelope)
    }
  }
  async handleVoteRequestNow(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) ||
      !validVoteRequest(payload))
      return { granted: false, term: this.term() }
    if (payload.term < this.term())
      return this.replyVote(envelope.from, false)
    if (payload.term > this.term())
      await this.updateTerm(payload.term)
    if (!this.isVoter(this.nodeId))
      return this.replyVote(envelope.from, false)
    const granted = (this.service.getDurableState().votedFor == null ||
      this.service.getDurableState().votedFor === envelope.from) &&
      this.isLogUpToDate(payload)
    if (granted && !await this.saveVote(envelope.from))
      return { granted: false, term: this.term() }
    if (granted)
      this.becomeFollower()
    return this.replyVote(envelope.from, granted)
  }
  async handleVoteResponseNow(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) ||
      !validVoteResponse(payload))
      return { ignored: true }
    if (payload.term > this.term()) {
      await this.updateTerm(payload.term)
      return { steppedDown: true }
    }
    if (payload.term !== this.term() ||
      this.role !== 'candidate' ||
      !payload.granted)
      return { ignored: true }
    this.contactPeer(envelope.from)
    this.votes.add(envelope.from)
    if (this.hasQuorum(this.votes))
      await this.becomeLeader()
    return this.snapshot()
  }
  async handleAppendEntriesNow(payload, envelope) {
    payload = normalizeAppendEntries(payload)
    if (!this.started || !this.isCommittedEnvelope(envelope) ||
      !validAppendEntries(payload))
      return { success: false, term: this.term() }
    if (payload.term < this.term())
      return this.replyAppend(envelope.from, false, {})
    if (payload.term > this.term())
      await this.updateTerm(payload.term)
    else if (this.role !== 'follower')
      this.becomeFollower()
    this.observeLeader(envelope.from)
    const check = this.checkPrefix(payload)
    if (!check.success)
      return this.replyAppend(envelope.from, false, check, envelope)
    try {
      await this.service.appendEntries(payload.entries, {
        prevLogIndex: payload.prevLogIndex,
        leaderCommit: payload.leaderCommit,
      })
    } catch (error) {
      return this.replyAppend(envelope.from, false, {}, envelope)
    }
    this.refreshConfiguration()
    this.resetFollowerTimer()
    await this.applyCommitted()
    const matchIndex = payload.prevLogIndex + payload.entries.length
    return this.replyAppend(envelope.from, true, { matchIndex }, envelope)
  }
  async handleAppendResponseNow(payload, envelope) {
    if (!this.started || !this.isCommittedEnvelope(envelope) ||
      !validAppendResponse(payload))
      return { ignored: true }
    if (payload.term > this.term()) {
      await this.updateTerm(payload.term)
      return { steppedDown: true }
    }
    const sent = this.attempts.get(envelope.from)
    if (this.role !== 'leader' ||
      payload.term !== this.term() ||
      !sent ||
      sent.term !== this.term() ||
      payload.attempt !== sent.attempt)
      return { ignored: true }
    this.contactPeer(envelope.from)
    if (payload.success) {
      if (payload.matchIndex !== sent.matchIndex ||
        payload.matchIndex > this.logTail().index)
        return { ignored: true }
      this.matchIndex.set(envelope.from, payload.matchIndex)
      this.nextIndex.set(envelope.from, payload.matchIndex + 1)
      await this.advanceCommit()
      if (this.nextIndex.get(envelope.from) <= this.logTail().index)
        await this.sendAppend(envelope.from)
    } else {
      const matched = payload.conflictTerm == null ? 0 :
        this.lastIndexForTerm(payload.conflictTerm)
      const next = matched ? matched + 1 : payload.conflictIndex
      this.nextIndex.set(envelope.from, Math.min(this.logTail().index + 1,
        Math.max(1, next || 1)))
      await this.sendAppend(envelope.from)
    }
    return this.snapshot()
  }
  async startElectionNow() {
    if (!this.started ||
      this.role === 'leader' ||
      !this.isVoter(this.nodeId))
      return this.snapshot()
    const term = this.term() + 1
    if (!await this.saveVote(
      this.nodeId,
      term,
    ))
      return this.snapshot()
    this.role = 'candidate'
    this.leaderId = null
    this.votes = new Set([this.nodeId])
    this.resetElectionTimer()
    if (this.hasQuorum(this.votes)) {
      await this.becomeLeader()
      return this.snapshot()
    }
    const tail = this.logTail()
    await Promise.all(this.membership
      .filter(peer => peer !== this.nodeId)
      .map(peer => {
        return this.service.sendProtocol(
          'vote-request',
          {
            term: this.term(),
            lastLogIndex: tail.index,
            lastLogTerm: tail.term,
          },
          {
            to: peer,
          },
        ).catch(() => {})
      }))
    return this.snapshot()
  }
  async becomeLeader() {
    if (!this.started ||
      !this.isVoter(this.nodeId))
      return
    this.role = 'leader'
    this.leaderId = this.nodeId
    this.transferTarget = null
    this.cancelElectionTimer()
    const last = this.logTail().index
    this.nextIndex.clear()
    this.matchIndex.clear()
    this.attempts.clear()
    this.lastContact.clear()
    this.matchIndex.set(this.nodeId, last)
    this.contactPeer(this.nodeId)
    for (const peer of this.membership) {
      if (peer !== this.nodeId) {
        this.nextIndex.set(peer, last + 1)
        this.matchIndex.set(peer, 0)
      }
    }
    await this.continueMembershipChange()
    await this.replicateAll()
    this.resetHeartbeatTimer()
  }
  becomeFollower() {
    if (!this.started)
      return
    const wasLeader = this.role === 'leader'
    this.role = 'follower'
    this.leaderId = null
    this.votes.clear()
    this.transferTarget = null
    this.cancelHeartbeatTimer()
    if (wasLeader)
      this.cancelReads('raft_read_stepdown')
    this.resetFollowerTimer()
  }
  async updateTerm(term) {
    await this.service.updateDurable(next => {
      if (term > next.term) {
        next.term = term
        next.votedFor = null
      }
    })
    this.becomeFollower()
  }
  async saveVote(nodeId, term = this.term()) {
    if (this.beforeVoteSave)
      await this.beforeVoteSave({ nodeId, term, raft: this })
    if (!this.started)
      return false
    await this.service.updateDurable(next => {
      if (term < next.term)
        return
      next.term = term
      next.votedFor = nodeId
    })
    if (this.afterVoteSave)
      await this.afterVoteSave({ nodeId, term, raft: this })
    return this.started && this.term() === term &&
      this.service.getDurableState().votedFor === nodeId
  }
  async sendHeartbeats() {
    return this.transition(() => this.sendHeartbeatsNow())
  }
  async sendHeartbeatsNow() {
    if (!this.started || this.role !== 'leader')
      return
    await this.replicateAll()
  }
  async replicateAll() {
    await Promise.all(this.membership
      .filter(peer => peer !== this.nodeId)
      .map(peer => {
        return this.sendAppend(peer)
          .catch(() => {})
      }))
  }
  async sendAppend(peer) {
    if (!this.started || this.role !== 'leader')
      return
    const base = this.logBase()
    const next = this.nextIndex.get(peer) || base.index + 1
    if (next <= base.index)
      return this.sendSnapshot(peer)
    const log = this.service.getDurableState().log
    const prev = next - 1 === base.index ? base : log.find(entry => {
      return entry.index === next - 1
    })
    const previous = this.attempts.get(peer)
    const attempt = (previous ? previous.attempt : 0) + 1
    const entries = log.filter(entry => entry.index >= next)
    this.attempts.set(peer, {
      attempt,
      term: this.term(),
      prevLogIndex: next - 1,
      matchIndex: next - 1 + entries.length,
    })
    await this.service.sendProtocol('append-entries', {
      term: this.term(),
      prevLogIndex: next - 1,
      prevLogTerm: prev ? prev.term : 0,
      entries,
      leaderCommit: this.service.getDurableState().commitIndex,
      attempt,
    }, { to: peer, correlationId: `append:${this.term()}:${peer}:${attempt}` })
  }
  async sendSnapshot(peer) {
    const snapshot = this.service.getDurableState().snapshot
    if (!snapshot)
      return
    const previous = this.attempts.get(peer)
    const attempt = (previous ? previous.attempt : 0) + 1
    this.attempts.set(peer, {
      attempt, term: this.term(), prevLogIndex: snapshot.index,
      matchIndex: snapshot.index,
    })
    await this.service.sendProtocol('install-snapshot', {
      term: this.term(), snapshot, attempt,
    }, { to: peer, correlationId: `snapshot:${this.term()}:${peer}:${attempt}` })
  }
  checkPrefix(payload) {
    const base = this.logBase()
    if (payload.prevLogIndex === base.index && payload.prevLogTerm === base.term)
      return { success: true }
    if (payload.prevLogIndex < base.index)
      return { success: false, conflictIndex: base.index + 1 }
    if (payload.prevLogIndex === 0 && base.index === 0)
      return { success: true }
    const log = this.service.getDurableState().log
    const entry = log.find(item => item.index === payload.prevLogIndex)
    if (!entry)
      return { success: false, conflictIndex: this.logTail().index + 1 }
    if (entry.term === payload.prevLogTerm)
      return { success: true }
    const conflictIndex = log.find(item => item.term === entry.term).index
    return { success: false, conflictTerm: entry.term, conflictIndex }
  }
  async advanceCommit() {
    const durable = this.service.getDurableState()
    for (
      let index = this.logTail().index;
      index > durable.commitIndex;
      index--
    ) {
      const entry = durable.log.find(item => {
        return item.index === index
      })
      if (!entry)
        continue
      if (entry.term === this.term() &&
        this.hasReplicationQuorum(index)) {
        await this.service.commitThrough(index)
        if (isFinalMembershipEntry(entry))
          await this.replicateAll()
        await this.applyCommitted()
        await this.replicateAll()
        return
      }
    }
  }
  async applyCommitted() {
    const state = this.service.getDurableState()
    for (
      let index = state.appliedIndex + 1;
      index <= state.commitIndex;
      index++
    ) {
      const entry = this.service
        .getDurableState().log.find(item => {
          return item.index === index
        })
      if (!entry)
        continue
      await this.service.applyCommitted({
        ...entry,
        committed: true,
      })
      if (isMembershipEntry(entry)) {
        this.refreshConfiguration()
        this.resetFollowerTimer()
        if (entry.configuration.phase ===
          'joint' &&
          this.role === 'leader') {
          await this.appendStableMembership(
            entry.configuration.newMembers,
          )
        }
        if (entry.configuration.phase ===
          'stable' &&
          this.role === 'leader' &&
          !this.isVoter(this.nodeId)) {
          this.becomeFollower()
        }
      }
    }
  }
  entryForProposal(key) {
    return this.service.getDurableState().log.find(entry => {
      return entry.idempotencyKey === key
    })
  }
  async replyVote(to, granted) {
    const payload = { term: this.term(), granted }
    if (this.started)
      await this.service.sendProtocol('vote-response', payload, { to })
    return payload
  }
  async replySnapshot(to, success, hint, envelope) {
    return this.replyAppend(to, success, hint, envelope)
  }
  async compact() {
    return this.transition(() => {
      if (this.membershipChangeInProgress())
        throw new Error(
          'raft_membership_change_in_progress',
        )
      return this.service.compact()
    })
  }
  async replyAppend(to, success, hint, envelope) {
    const payload = {
      term: this.term(), success, ...hint,
      attempt: envelope && envelope.payload ? envelope.payload.attempt : 0,
    }
    if (this.started)
      await this.service.sendProtocol('append-response', payload, {
        to,
        correlationId: envelope && envelope.correlationId,
      })
    return payload
  }
  async transition(fn) {
    const previous = this.transitionTail
    let release
    this.transitionTail = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }
  resetElectionTimer() {
    this.cancelElectionTimer()
    const generation = ++this.timerGeneration
    this.electionTimer = this.setTimer(async () => {
      if (generation !== this.timerGeneration || !this.started ||
        this.role === 'leader')
        return
      await this.startElection()
    }, this.electionTimeout())
  }
  resetHeartbeatTimer() {
    this.cancelHeartbeatTimer()
    const generation = ++this.timerGeneration
    this.heartbeatTimer = this.setTimer(async () => {
      if (generation !== this.timerGeneration || !this.started ||
        this.role !== 'leader')
        return
      await this.sendHeartbeats()
      this.resetHeartbeatTimer()
    }, this.heartbeatInterval)
  }
  cancelTimers() {
    this.cancelElectionTimer()
    this.cancelHeartbeatTimer()
    this.timerGeneration += 1
  }
  cancelElectionTimer() {
    this.cancelTimer(this.electionTimer)
    this.electionTimer = null
  }
  cancelHeartbeatTimer() {
    this.cancelTimer(this.heartbeatTimer)
    this.heartbeatTimer = null
  }
  unroute() {
    for (const unroute of this.unroutes)
      unroute()
    this.unroutes = []
  }
  setTimer(fn, delay) {
    return typeof this.clock.setTimeout === 'function' ?
      this.clock.setTimeout(fn, delay) : setTimeout(fn, delay)
  }
  cancelTimer(timer) {
    if (!timer)
      return
    if (typeof this.clock.cancel === 'function')
      this.clock.cancel(timer)
    else
      clearTimeout(timer)
  }
  electionTimeout() {
    const span = this.electionTimeoutMax - this.electionTimeoutMin
    return this.electionTimeoutMin + Math.floor(this.random() * (span + 1))
  }
  term() {
    return this.service.getDurableState().term
  }
  quorum() {
    return Membership.majority(this.membership)
  }
  committedConfiguration() {
    const configuration =
      this.service.getDurableState().membership
    return Membership.normalizeConfiguration(
      configuration ||
        this.bootstrapMembership,
    )
  }
  refreshConfiguration() {
    const durable = this.service.getDurableState()
    const pendingJoint = durable.log
      .filter(entry => {
        return entry.index > durable.commitIndex &&
          isMembershipEntry(entry) &&
          entry.configuration.phase === 'joint'
      })
      .pop()
    this.setConfiguration(
      pendingJoint
        ? pendingJoint.configuration
        : this.committedConfiguration(),
    )
    return this.configuration
  }
  setConfiguration(configuration) {
    this.configuration =
      Membership.normalizeConfiguration(
        configuration,
      )
    this.membership = Membership.voters(
      this.configuration,
    )
    return this.configuration
  }
  isVoter(nodeId) {
    return Membership.includes(
      this.configuration,
      nodeId,
    )
  }
  hasQuorum(acknowledgements) {
    return Membership.hasQuorum(
      this.configuration,
      acknowledgements,
    )
  }
  hasReplicationQuorum(index) {
    const acknowledgements = new Set()
    for (const [
      nodeId,
      matchIndex,
    ] of this.matchIndex) {
      if (matchIndex >= index)
        acknowledgements.add(nodeId)
    }
    return this.hasQuorum(acknowledgements)
  }
  membershipChangeInProgress() {
    if (this.configuration.phase === 'joint')
      return true
    const durable = this.service.getDurableState()
    return durable.log.some(entry => {
      return entry.index > durable.commitIndex &&
        isMembershipEntry(entry)
    })
  }
  syncReplicationPeers() {
    if (this.role !== 'leader')
      return
    const peers = new Set(this.membership)
    const base = this.logBase().index
    const tail = this.logTail().index
    this.matchIndex.set(this.nodeId, tail)
    for (const peer of [
      ...this.nextIndex.keys(),
    ]) {
      if (!peers.has(peer)) {
        this.nextIndex.delete(peer)
        this.matchIndex.delete(peer)
        this.attempts.delete(peer)
        this.lastContact.delete(peer)
      }
    }
    for (const peer of this.membership) {
      if (peer === this.nodeId)
        continue
      if (!this.nextIndex.has(peer))
        this.nextIndex.set(peer, base + 1)
      if (!this.matchIndex.has(peer))
        this.matchIndex.set(peer, 0)
    }
  }
  async appendStableMembership(members) {
    const durable = this.service.getDurableState()
    const pending = durable.log.find(entry => {
      return entry.index > durable.commitIndex &&
        isMembershipEntry(entry) &&
        entry.configuration.phase === 'stable'
    })
    if (pending)
      return pending
    const entry = await this.service
      .appendMembership(
        Membership.stable(members),
        {
          term: this.term(),
        },
      )
    this.matchIndex.set(
      this.nodeId,
      entry.index,
    )
    this.syncReplicationPeers()
    await this.replicateAll()
    return entry
  }
  async continueMembershipChange() {
    if (this.role !== 'leader')
      return null
    const configuration =
      this.committedConfiguration()
    if (configuration.phase !== 'joint')
      return null
    return this.appendStableMembership(
      configuration.newMembers,
    )
  }
  contactPeer(nodeId) {
    if (this.membership.includes(nodeId))
      this.lastContact.set(
        nodeId,
        this.clock.now(),
      )
  }
  observeLeader(nodeId) {
    this.leaderId = nodeId
    this.lastLeaderContact = this.clock.now()
    this.contactPeer(nodeId)
  }
  quorumHealth() {
    const empty = Membership.quorumStatus(
      this.configuration,
      [],
    )
    if (!this.started) {
      return {
        state: 'stopped',
        quorum: empty,
      }
    }
    if (!this.isVoter(this.nodeId)) {
      return {
        state: 'observer',
        quorum: empty,
      }
    }
    if (this.role === 'leader') {
      const fresh = new Set([this.nodeId])
      const now = this.clock.now()
      for (const [
        nodeId,
        seenAt,
      ] of this.lastContact) {
        if (now - seenAt <=
          this.electionTimeoutMax) {
          fresh.add(nodeId)
        }
      }
      const quorum = Membership.quorumStatus(
        this.configuration,
        fresh,
      )
      return {
        state: quorum.available
          ? 'healthy'
          : 'no-quorum',
        quorum,
      }
    }
    if (this.role === 'candidate') {
      const quorum = Membership.quorumStatus(
        this.configuration,
        this.votes,
      )
      return {
        state: quorum.available
          ? 'degraded'
          : 'no-quorum',
        quorum,
      }
    }
    const recentLeader =
      this.leaderId != null &&
      this.lastLeaderContact != null &&
      this.clock.now() -
        this.lastLeaderContact <=
        this.electionTimeoutMax
    return {
      state: recentLeader
        ? 'healthy'
        : 'degraded',
      quorum: {
        ...empty,
        available: recentLeader
          ? null
          : false,
        observedBy: 'leader-contact',
      },
    }
  }
  resetFollowerTimer() {
    if (!this.started ||
      this.role !== 'follower')
      return
    if (this.isVoter(this.nodeId))
      this.resetElectionTimer()
    else
      this.cancelElectionTimer()
  }
  cancelReads(message) {
    for (const read of this.reads.values()) {
      this.cancelTimer(read.timer)
      if (read.reject)
        read.reject(new Error(message))
    }
    this.reads.clear()
  }
  isCommittedEnvelope(envelope) {
    return !!envelope && this.accepts(envelope) &&
      this.membership.includes(envelope.from)
  }
  accepts(envelope) { return envelope.to == null || envelope.to === this.nodeId }
  logBase() {
    return this.service.getDurableState().logBase
  }
  logTail() {
    const log = this.service.getDurableState().log
    const last = log[log.length - 1]
    return last ? { index: last.index, term: last.term } : this.logBase()
  }
  lastIndexForTerm(term) {
    const matches = this.service.getDurableState().log.filter(entry => {
      return entry.term === term
    })
    if (matches.length)
      return matches[matches.length - 1].index
    return this.logBase().term === term ? this.logBase().index : 0
  }
  isLogUpToDate(candidate) {
    const tail = this.logTail()
    return candidate.lastLogTerm > tail.term || candidate.lastLogTerm ===
      tail.term && candidate.lastLogIndex >= tail.index
  }
}

function validVoteRequest(payload) {
  return validTerm(payload) && integer(payload.lastLogIndex) &&
    integer(payload.lastLogTerm)
}
function validVoteResponse(payload) {
  return validTerm(payload) && typeof payload.granted === 'boolean'
}
function normalizeAppendEntries(payload) {
  if (!payload || payload.prevLogIndex != null)
    return payload
  return {
    ...payload,
    prevLogIndex: 0,
    prevLogTerm: 0,
    leaderCommit: 0,
    attempt: 0,
  }
}
function validAppendEntries(payload) {
  return validTerm(payload) && integer(payload.prevLogIndex) &&
    integer(payload.prevLogTerm) && integer(payload.leaderCommit) &&
    integer(payload.attempt) && Array.isArray(payload.entries) &&
    payload.entries.every(validEntry)
}
function validAppendResponse(payload) {
  return validTerm(payload) && typeof payload.success === 'boolean' &&
    integer(payload.attempt) && (!payload.success || integer(payload.matchIndex))
}
function validEntry(entry) {
  if (!entry ||
    !integer(entry.index) ||
    entry.index <= 0 ||
    !integer(entry.term))
    return false
  if (isMembershipEntry(entry))
    return true
  return typeof entry.proposalId === 'string' &&
    typeof entry.idempotencyKey === 'string' &&
    entry.correlationId === entry.proposalId &&
    Object.prototype.hasOwnProperty.call(
      entry,
      'command',
    )
}
function isMembershipEntry(entry) {
  return entry &&
    entry.kind === 'membership' &&
    Membership.isConfiguration(
      entry.configuration,
    )
}

function isFinalMembershipEntry(entry) {
  return isMembershipEntry(entry) &&
    entry.configuration.phase === 'stable'
}

function validTerm(payload) { return payload && integer(payload.term) }
function integer(value) { return Number.isInteger(value) && value >= 0 }

module.exports = RaftNode
