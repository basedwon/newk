// test/unit/consensus/raft-node.test.js
const { expect } = require('chai')
const ConsensusService = require('../../../lib/consensus/service')
const MemoryConsensusStore = require('../../../lib/consensus/memory-store')
const RaftNode = require('../../../lib/consensus/raft-node')
const {
  SimClock,
  SimConsensusNode,
  SimConsensusNetwork,
} = require('../../fakes/consensus/sim-network')

describe('RaftNode', () => {
  it('elects the sole committed member after its durable self-vote', async () => {
    const cluster = await createCluster(['a'])
    await cluster.clock.advance(10)
    expect(cluster.rafts.a.snapshot()).to.include({
      role: 'leader',
      term: 1,
      votedFor: 'a',
    })
  })

  it('elects one leader in three and five members', async () => {
    for (const ids of [['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e']]) {
      const cluster = await createCluster(ids, { stagger: true })
      await cluster.clock.advance(50)
      const leaders = ids.filter(id => cluster.rafts[id].snapshot().role === 'leader')
      expect(leaders).to.have.length(1)
      expect(cluster.rafts[leaders[0]].snapshot().term).to.equal(1)
    }
  })

  it('retries a simultaneous split vote and elects after delay', async () => {
    const cluster = await createCluster(['a', 'b', 'c', 'd'], {
      electionTimeoutMin: 10,
      electionTimeoutMax: 10,
    })
    await cluster.clock.advance(10)
    expect(Object.values(cluster.rafts).filter(raft => {
      return raft.snapshot().role === 'candidate'
    })).to.have.length(4)
    for (const id of cluster.ids) {
      cluster.rafts[id].electionTimeoutMin = id === 'a' ? 11 : 30
      cluster.rafts[id].electionTimeoutMax = id === 'a' ? 11 : 30
      cluster.rafts[id].resetElectionTimer()
    }
    await cluster.clock.advance(12)
    expect(cluster.rafts.a.snapshot()).to.include({ role: 'leader', term: 2 })
  })

  it('rejects stale candidates and only grants a durable fresh vote', async () => {
    const cluster = await createCluster(['a', 'b', 'c'])
    const follower = cluster.rafts.b
    await follower.service.saveDurableState({
      ...follower.service.getDurableState(),
      term: 3,
      log: [{ index: 1, term: 2 }, { index: 2, term: 3 }],
    })
    const stale = await follower.handleVoteRequest({
      term: 2,
      lastLogIndex: 99,
      lastLogTerm: 99,
    }, { from: 'a', to: 'b' })
    expect(stale).to.deep.equal({ term: 3, granted: false })
    const oldLog = await follower.handleVoteRequest({
      term: 4,
      lastLogIndex: 1,
      lastLogTerm: 3,
    }, { from: 'a', to: 'b' })
    expect(oldLog).to.deep.equal({ term: 4, granted: false })
    const granted = await follower.handleVoteRequest({
      term: 4,
      lastLogIndex: 2,
      lastLogTerm: 3,
    }, { from: 'a', to: 'b' })
    expect(granted).to.deep.equal({ term: 4, granted: true })
    expect((await cluster.stores.b.load('group')).votedFor).to.equal('a')
    expect(await follower.handleVoteRequest({
      term: 4,
      lastLogIndex: 2,
      lastLogTerm: 3,
    }, { from: 'c', to: 'b' })).to.deep.equal({ term: 4, granted: false })
  })

  it('rejects restored logs without ordered index and term metadata', async () => {
    for (const log of [
      [{ index: 1, term: -1 }],
      [{ index: 2, term: 1 }, { index: 1, term: 1 }],
      [{ index: 1, term: 2 }, { index: 2, term: 1 }],
    ]) {
      const store = new MemoryConsensusStore()
      await store.save('group', {
        ...new ConsensusService({ nodeId: 'a', groupId: 'group' })
          .getDurableState(),
        revision: 1,
        log,
      }, 0)
      const service = new ConsensusService({
        nodeId: 'a', groupId: 'group', store,
      })
      await expectError(service.start(), 'consensus_store_state_invalid')
    }
  })

  it('steps down for same-term heartbeats and higher-term replies', async () => {
    const cluster = await createCluster(['a', 'b', 'c'], { stagger: true })
    await cluster.clock.advance(50)
    const leader = findLeader(cluster)
    const term = leader.term()
    await leader.handleAppendEntries({ term, entries: [] }, {
      from: 'b', to: leader.nodeId,
    })
    expect(leader.snapshot().role).to.equal('follower')
    await leader.startElection()
    await leader.handleVoteResponse({ term: term + 2, granted: false }, {
      from: 'b', to: leader.nodeId,
    })
    expect(leader.snapshot()).to.include({ role: 'follower', term: term + 2 })
  })

  it('contains stale leaders across partition and heals to one higher term',
    async () => {
      const cluster = await createCluster(['a', 'b', 'c', 'd', 'e'], {
        stagger: true,
      })
      await cluster.clock.advance(50)
      const old = findLeader(cluster)
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.partition(old.nodeId, peer)
      await cluster.clock.advance(40)
      const current = cluster.ids.map(id => cluster.rafts[id])
        .filter(raft => raft.snapshot().role === 'leader' && raft !== old)[0]
      expect(current).to.exist
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.heal(old.nodeId, peer)
      await cluster.clock.advance(20)
      expect(old.snapshot().role).to.equal('follower')
      expect(old.term()).to.equal(current.term())
    })

  it('cancels timer generations on stop and restart restores term and vote',
    async () => {
      const cluster = await createCluster(['a'])
      await cluster.clock.advance(10)
      const first = cluster.rafts.a
      await first.stop()
      await cluster.clock.advance(100)
      expect(first.snapshot()).to.include({ started: false, term: 1 })
      const restarted = new RaftNode({
        service: new ConsensusService({
          nodeId: 'a', groupId: 'group', clock: cluster.clock,
          store: cluster.stores.a,
        }),
        membership: ['a'],
        clock: cluster.clock,
        electionTimeoutMin: 10,
        electionTimeoutMax: 10,
      })
      await restarted.start()
      expect(restarted.snapshot()).to.include({ term: 1, votedFor: 'a' })
    })

  it('does not publish a term or vote when its durable save fails', async () => {
    const store = new FailingStore(0)
    const clock = new SimClock()
    const service = new ConsensusService({
      nodeId: 'a', groupId: 'group', clock, store,
    })
    const raft = new RaftNode({
      service, membership: ['a'], clock, electionTimeoutMin: 10,
      electionTimeoutMax: 10,
    })
    await raft.start()
    store.failures = 1
    await expectError(
      clock.advance(10),
      'consensus_store_save_failed',
    )
    expect(raft.snapshot()).to.include({ role: 'follower', term: 0, votedFor: null })
    await raft.startElection()
    expect(raft.snapshot()).to.include({ role: 'leader', term: 1, votedFor: 'a' })
  })

  it('serializes concurrent vote persistence and grants only one vote', async () => {
    const store = new DelayedStore()
    const clock = new SimClock()
    const service = new ConsensusService({
      nodeId: 'b', groupId: 'group', clock, store,
      peer: { send: async () => ({ ok: true }) },
    })
    const raft = new RaftNode({
      service, membership: ['a', 'b', 'c'], clock,
      electionTimeoutMin: 100, electionTimeoutMax: 100,
    })
    await raft.start()
    store.pauseNextSave()
    const first = raft.handleVoteRequest({
      term: 1, lastLogIndex: 0, lastLogTerm: 0,
    }, { from: 'a', to: 'b' })
    await waitFor(() => store.pending.length === 1)
    const second = raft.handleVoteRequest({
      term: 1, lastLogIndex: 0, lastLogTerm: 0,
    }, { from: 'c', to: 'b' })
    store.release()
    expect(await first).to.deep.equal({ term: 1, granted: true })
    expect(await second).to.deep.equal({ term: 1, granted: false })
    expect(raft.snapshot()).to.include({ term: 1, votedFor: 'a' })
  })

  it('ignores non-members before higher-term response transitions', async () => {
    const cluster = await createCluster(['a', 'b', 'c'])
    const raft = cluster.rafts.a
    await raft.handleVoteResponse({ term: 9, granted: true }, {
      from: 'outsider', to: 'a',
    })
    await raft.handleAppendResponse({ term: 10, success: true }, {
      from: 'outsider', to: 'a',
    })
    await raft.handleVoteRequest({
      term: 11, lastLogIndex: 0, lastLogTerm: 0,
    }, { from: 'outsider', to: 'a' })
    expect(raft.snapshot()).to.include({ term: 0, role: 'follower' })
  })

  it('crashes at vote-save boundaries without publishing an unsafe vote',
    async () => {
      const before = await createCrashRaft('beforeVoteSave')
      await before.raft.handleVoteRequest({
        term: 1, lastLogIndex: 0, lastLogTerm: 0,
      }, { from: 'a', to: 'b' })
      expect(before.raft.snapshot().started).to.equal(false)
      await before.clock.advance(200)
      const afterBefore = await restartCrashRaft(before)
      expect(afterBefore.snapshot()).to.include({ term: 1, votedFor: null })

      const after = await createCrashRaft('afterVoteSave')
      await after.raft.handleVoteRequest({
        term: 1, lastLogIndex: 0, lastLogTerm: 0,
      }, { from: 'a', to: 'b' })
      expect(after.sent).to.have.length(0)
      const afterAfter = await restartCrashRaft(after)
      expect(afterAfter.snapshot()).to.include({ term: 1, votedFor: 'a' })
      expect(await afterAfter.handleVoteRequest({
        term: 1, lastLogIndex: 0, lastLogTerm: 0,
      }, { from: 'c', to: 'b' })).to.deep.equal({ term: 1, granted: false })
    })

  it('commits a proposal across five members and applies it once per replica',
    async () => {
      const applied = {}
      const cluster = await createCluster(['a', 'b', 'c', 'd', 'e'], {
        stagger: true,
      })
      for (const id of cluster.ids) {
        cluster.rafts[id].service.stateMachine = {
          async apply(command) {
            applied[id] = (applied[id] || 0) + 1
            return { value: command.value }
          },
        }
      }
      await cluster.clock.advance(50)
      const leader = findLeader(cluster)
      const proposal = await leader.propose({ value: 'one' }, {
        idempotencyKey: 'request-1', proposalId: 'proposal-1',
      })
      expect(proposal).to.include({ status: 'pending', duplicate: false })
      await cluster.clock.advance(10)
      for (const id of cluster.ids) {
        const state = cluster.rafts[id].service.getDurableState()
        expect(state.log[0]).to.include({
          index: 1, term: leader.term(), proposalId: 'proposal-1',
          idempotencyKey: 'request-1', correlationId: 'proposal-1',
        })
        expect(state.commitIndex).to.equal(1)
        expect(state.appliedIndex).to.equal(1)
        expect(state.proposals[0]).to.include({ status: 'resolved' })
      }
      expect(applied).to.deep.equal(Object.fromEntries(cluster.ids.map(id => {
        return [id, 1]
      })))
      expect(await leader.propose({ value: 'one' }, {
        idempotencyKey: 'request-1', proposalId: 'proposal-1',
      })).to.include({ duplicate: true })
    })

  it('catches up a slow follower after dropped, duplicate, and reordered append',
    async () => {
      const cluster = await createCluster(['a', 'b', 'c', 'd', 'e'], {
        stagger: true,
      })
      for (const id of cluster.ids) {
        cluster.rafts[id].service.stateMachine = {
          async apply() { return { ok: true } },
        }
      }
      await cluster.clock.advance(50)
      const leader = findLeader(cluster)
      const slow = cluster.ids.find(id => id !== leader.nodeId)
      cluster.rafts[slow].electionTimeoutMin = 1000
      cluster.rafts[slow].electionTimeoutMax = 1000
      cluster.rafts[slow].resetElectionTimer()
      cluster.network.partition(leader.nodeId, slow)
      await leader.propose({ value: 'one' }, { idempotencyKey: 'request-1' })
      await cluster.clock.advance(10)
      expect(cluster.rafts[slow].service.getDurableState().log).to.deep.equal([])
      cluster.network.heal(leader.nodeId, slow)
      cluster.network.drop(leader.nodeId, slow)
      cluster.network.duplicate(leader.nodeId, slow)
      cluster.network.reorder(leader.nodeId, slow)
      await cluster.clock.advance(30)
      const state = cluster.rafts[slow].service.getDurableState()
      expect(state.log[0]).to.include({ idempotencyKey: 'request-1' })
      expect(state.commitIndex).to.equal(1)
    })

  it('repairs a divergent follower through conflict hints', async () => {
    const cluster = await createCluster(['a', 'b', 'c'], { stagger: true })
    for (const id of cluster.ids) {
      cluster.rafts[id].service.stateMachine = {
        async apply() { return { ok: true } },
      }
    }
    await cluster.clock.advance(50)
    const leader = findLeader(cluster)
    const follower = cluster.ids.find(id => id !== leader.nodeId)
    await cluster.rafts[follower].service.saveDurableState({
      ...cluster.rafts[follower].service.getDurableState(),
      log: [{
        index: 1, term: 99, command: { stale: true },
        proposalId: 'stale', idempotencyKey: 'stale', correlationId: 'stale',
      }],
    })
    await leader.propose({ value: 'one' }, { idempotencyKey: 'request-1' })
    await cluster.clock.advance(20)
    const log = cluster.rafts[follower].service.getDurableState().log
    expect(log).to.have.length(1)
    expect(log[0]).to.include({ idempotencyKey: 'request-1' })
  })

  it('returns the matched prefix, not a follower extra suffix', async () => {
    const cluster = await createCluster(['a', 'b', 'c'])
    const follower = cluster.rafts.b
    const state = follower.service.getDurableState()
    state.log = [entry(1, 1, 'kept'), entry(2, 1, 'extra')]
    await follower.service.saveDurableState(state)
    const reply = await follower.handleAppendEntries({
      term: 1,
      prevLogIndex: 1,
      prevLogTerm: 1,
      entries: [],
      leaderCommit: 0,
      attempt: 7,
    }, { from: 'a', to: 'b', payload: { attempt: 7 } })
    expect(reply).to.include({ success: true, matchIndex: 1, attempt: 7 })
    expect(follower.service.getDurableState().log).to.have.length(2)
  })

  it('leaves an isolated leader proposal uncommitted and repairs after heal',
    async () => {
      const cluster = await createCluster(['a', 'b', 'c', 'd', 'e'], {
        stagger: true,
      })
      for (const id of cluster.ids) {
        cluster.rafts[id].service.stateMachine = {
          async apply() { return { ok: true } },
        }
      }
      await cluster.clock.advance(50)
      const old = findLeader(cluster)
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.partition(old.nodeId, peer)
      await old.propose({ value: 'old' }, { idempotencyKey: 'old' })
      await cluster.clock.advance(10)
      expect(old.service.getDurableState().commitIndex).to.equal(0)
      await cluster.clock.advance(50)
      const current = cluster.ids.map(id => cluster.rafts[id]).find(raft => {
        return raft !== old && raft.snapshot().role === 'leader'
      })
      expect(current).to.exist
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.heal(old.nodeId, peer)
      await cluster.clock.advance(20)
      await current.propose({ value: 'new' }, { idempotencyKey: 'new' })
      await cluster.clock.advance(20)
      expect(old.service.getDurableState().log.map(item => item.idempotencyKey))
        .to.deep.equal(['new'])
      expect(old.service.getDurableState().commitIndex).to.equal(1)
    })

  it('elects and repairs after a leader crashes before majority replication',
    async () => {
      const applied = {}
      const cluster = await createCluster(['a', 'b', 'c'], { stagger: true })
      for (const id of cluster.ids) {
        cluster.rafts[id].service.stateMachine = {
          async apply(command) {
            applied[id] = (applied[id] || []).concat(command.value)
            return { value: command.value }
          },
        }
      }
      await cluster.clock.advance(50)
      const old = findLeader(cluster)
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.drop(old.nodeId, peer)
      await old.propose({ value: 'lost' }, { idempotencyKey: 'lost' })
      await cluster.network.crash(old.nodeId)
      await cluster.clock.advance(50)
      const current = findLeader(cluster)
      expect(current.nodeId).to.not.equal(old.nodeId)
      expect(current.service.getDurableState().log).to.deep.equal([])
      await current.propose({ value: 'repaired' }, { idempotencyKey: 'repaired' })
      await cluster.clock.advance(20)
      expect(applied).to.not.have.property(old.nodeId)
      for (const id of cluster.ids.filter(id => id !== old.nodeId))
        expect(applied[id]).to.deep.equal(['repaired'])
    })

  it('recovers a majority-replicated entry after leader crash without reapply',
    async () => {
      const applied = {}
      const cluster = await createCluster(['a', 'b', 'c'], { stagger: true })
      for (const id of cluster.ids) {
        cluster.rafts[id].service.stateMachine = {
          async apply(command) {
            applied[id] = (applied[id] || []).concat(command.value)
            return { value: command.value }
          },
        }
      }
      await cluster.clock.advance(50)
      const old = findLeader(cluster)
      for (const peer of cluster.ids.filter(id => id !== old.nodeId))
        cluster.network.drop(peer, old.nodeId, 100)
      await old.propose({ value: 'preserved' }, { idempotencyKey: 'preserved' })
      await cluster.clock.advance(10)
      for (const id of cluster.ids.filter(id => id !== old.nodeId))
        expect(cluster.rafts[id].service.getDurableState().log).to.have.length(1)
      expect(old.service.getDurableState().commitIndex).to.equal(0)
      await cluster.network.crash(old.nodeId)
      await cluster.clock.advance(50)
      const current = findLeader(cluster)
      expect(current.nodeId).to.not.equal(old.nodeId)
      await current.propose({ value: 'recovery' }, { idempotencyKey: 'recovery' })
      await cluster.clock.advance(20)
      for (const id of cluster.ids.filter(id => id !== old.nodeId)) {
        expect(applied[id]).to.deep.equal(['preserved', 'recovery'])
        expect(cluster.rafts[id].service.getDurableState()).to.include({
          commitIndex: 2,
          appliedIndex: 2,
        })
      }
    })

  it('does not commit an old-term entry without a current-term majority',
    async () => {
      const cluster = await createCluster(['a'])
      const raft = cluster.rafts.a
      const state = raft.service.getDurableState()
      state.term = 2
      state.log = [entry(1, 1, 'old')]
      await raft.service.saveDurableState(state)
      raft.role = 'leader'
      raft.matchIndex.set('a', 1)
      await raft.advanceCommit()
      expect(raft.service.getDurableState().commitIndex).to.equal(0)
    })

  it('does not form quorum from stale or forged append success', async () => {
    const cluster = await createCluster(['a', 'b', 'c', 'd', 'e'], {
      stagger: true,
    })
    for (const id of cluster.ids) {
      cluster.rafts[id].service.stateMachine = {
        async apply() { return { ok: true } },
      }
    }
    await cluster.clock.advance(50)
    const leader = findLeader(cluster)
    for (const peer of cluster.ids.filter(id => id !== leader.nodeId))
      cluster.network.partition(leader.nodeId, peer)
    await leader.propose({ value: 'isolated' }, { idempotencyKey: 'isolated' })
    const peer = cluster.ids.find(id => id !== leader.nodeId)
    const sent = leader.attempts.get(peer)
    await leader.handleAppendResponse({
      term: leader.term(),
      success: true,
      matchIndex: 999,
      attempt: sent.attempt,
    }, { from: peer, to: leader.nodeId })
    await leader.handleAppendResponse({
      term: leader.term(),
      success: true,
      matchIndex: 1,
      attempt: sent.attempt - 1,
    }, { from: peer, to: leader.nodeId })
    expect(leader.service.getDurableState().commitIndex).to.equal(0)
  })

  it('does not acknowledge failed append or commit saves', async () => {
    const appendStore = new FailingStore(0)
    const clock = new SimClock()
    const service = new ConsensusService({
      nodeId: 'b', groupId: 'group', clock, store: appendStore,
      peer: { send: async () => ({ ok: true }) },
    })
    const follower = new RaftNode({
      service, membership: ['a', 'b'], clock,
      electionTimeoutMin: 100, electionTimeoutMax: 100,
    })
    await follower.start()
    appendStore.failures = 1
    const append = await follower.handleAppendEntries({
      term: 0,
      prevLogIndex: 0,
      prevLogTerm: 0,
      entries: [entry(1, 0, 'one')],
      leaderCommit: 0,
      attempt: 1,
    }, { from: 'a', to: 'b', payload: { attempt: 1 } })
    expect(append.success).to.equal(false)
    expect(service.getDurableState().log).to.deep.equal([])

    const commitStore = new FailingStore(0)
    const committed = new ConsensusService({
      nodeId: 'a', groupId: 'group', clock, store: commitStore,
      stateMachine: { async apply() { return { ok: true } } },
    })
    const leader = new RaftNode({
      service: committed, membership: ['a'], clock,
      electionTimeoutMin: 100, electionTimeoutMax: 100,
    })
    await leader.start()
    await leader.startElection()
    await committed.appendProposal({ value: 'one' }, {
      idempotencyKey: 'one', term: leader.term(),
    })
    leader.matchIndex.set('a', 1)
    commitStore.failures = 1
    await expectError(leader.advanceCommit(), 'consensus_store_save_failed')
    expect(committed.getDurableState().commitIndex).to.equal(0)
    await leader.advanceCommit()
    expect(committed.getDurableState().commitIndex).to.equal(1)
  })

  it('labels stale reads and confirms linearizable reads with a majority',
    async () => {
      const cluster = await createCluster(['a', 'b', 'c'], { stagger: true })
      for (const raft of Object.values(cluster.rafts)) {
        raft.service.stateMachine = {
          async read(query, context) { return { query, index: context.index } },
        }
      }
      await cluster.clock.advance(50)
      const leader = findLeader(cluster)
      const stale = await cluster.rafts.a.read({ key: 'x' }, {
        consistency: 'stale',
      })
      expect(stale).to.include({ consistency: 'stale', index: 0 })
      await expectError(leader.read({ key: 'x' }), 'raft_read_consistency_required')
      const linear = leader.read({ key: 'x' }, { consistency: 'linearizable' })
      await cluster.clock.advance(1)
      expect(await linear).to.deep.include({
        consistency: 'linearizable', index: 0, result: { query: { key: 'x' }, index: 0 },
      })
      for (const peer of cluster.ids.filter(id => id !== leader.nodeId))
        cluster.network.partition(leader.nodeId, peer)
      const blocked = leader.read({ key: 'x' }, { consistency: 'linearizable' })
      await cluster.clock.advance(leader.readTimeoutMs)
      await expectError(blocked, 'raft_read_no_quorum')
    })

  it('ignores wrong recipients, duplicate votes, delayed and reordered messages',
    async () => {
      const cluster = await createCluster(['a', 'b', 'c'], {
        electionTimeoutMin: 100,
        electionTimeoutMax: 100,
      })
      const raft = cluster.rafts.a
      await raft.startElection()
      cluster.network.duplicate('b', 'a')
      cluster.network.delay('c', 'a', 5)
      cluster.network.reorder('b', 'a', 2)
      cluster.network.send('b', 'a', raft.service.createEnvelope('vote-response', {
        term: 1, granted: true,
      }, { to: 'a' }))
      cluster.network.send('b', 'a', raft.service.createEnvelope('vote-response', {
        term: 1, granted: true,
      }, { to: 'a' }))
      cluster.network.send('c', 'a', raft.service.createEnvelope('vote-response', {
        term: 1, granted: true,
      }, { to: 'a' }))
      await cluster.clock.advance(10)
      expect(raft.snapshot().votes).to.deep.equal(['a', 'b'])
      expect(raft.snapshot().role).to.equal('leader')
      expect(await raft.handleVoteResponse({ term: 9, granted: true }, {
        from: 'b', to: 'other',
      })).to.deep.equal({ ignored: true })
      expect(raft.term()).to.equal(1)
    })

  it('re-applies committed entries after compaction and restart without double apply',
    async () => {
      const cluster = await createPersistentCluster(['a', 'b', 'c'], {
        stagger: true,
      })
      await cluster.clock.advance(50)
      const leader = findLeader(cluster)
      for (let i = 1; i <= 3; i++) {
        await leader.propose({ delta: 10 }, { idempotencyKey: `request-${i}` })
        await cluster.clock.advance(10)
      }
      for (const id of cluster.ids) {
        expect(cluster.rafts[id].service.stateMachine.state.count).to.equal(30)
        expect(cluster.rafts[id].service.getDurableState().appliedIndex)
          .to.equal(3)
      }
      for (const id of cluster.ids)
        await cluster.rafts[id].compact()
      for (let i = 4; i <= 5; i++) {
        await leader.propose({ delta: 10 }, { idempotencyKey: `request-${i}` })
        await cluster.clock.advance(10)
      }
      for (const id of cluster.ids) {
        expect(cluster.rafts[id].service.stateMachine.state.count).to.equal(50)
        expect(cluster.rafts[id].service.getDurableState().appliedIndex)
          .to.equal(5)
      }
      const target = cluster.ids.find(id => id !== leader.nodeId)
      await cluster.network.crash(target)
      await cluster.network.restart(target)
      await cluster.clock.advance(40)
      for (const id of cluster.ids) {
        const machine = cluster.rafts[id].service.stateMachine
        expect(machine.state.count).to.equal(50)
        expect(Object.keys(machine.state.applied).map(Number).sort((a, b) => a - b))
          .to.deep.equal([1, 2, 3, 4, 5])
      }
    })

  it('catches up a partitioned follower through snapshot install after compaction',
    async () => {
      const cluster = await createPersistentCluster(['a', 'b', 'c', 'd', 'e'], {
        stagger: true,
      })
      await cluster.clock.advance(50)
      const leader = findLeader(cluster)
      const slow = cluster.ids.find(id => id !== leader.nodeId)
      for (const peer of cluster.ids.filter(id => id !== slow))
        cluster.network.partition(slow, peer)
      for (let i = 1; i <= 3; i++) {
        await leader.propose({ delta: 10 }, { idempotencyKey: `request-${i}` })
        await cluster.clock.advance(10)
      }
      expect(cluster.rafts[slow].service.getDurableState().log).to.deep.equal([])
      await cluster.rafts[leader.nodeId].compact()
      for (const peer of cluster.ids.filter(id => id !== slow))
        cluster.network.heal(slow, peer)
      await cluster.clock.advance(50)
      const current = findLeader(cluster)
      if (!current)
        throw new Error('expected a leader after heal')
      for (let i = 4; i <= 5; i++) {
        await current.propose({ delta: 10 }, { idempotencyKey: `request-${i}` })
        await cluster.clock.advance(10)
      }
      await cluster.clock.advance(40)
      for (const id of cluster.ids) {
        expect(cluster.rafts[id].service.stateMachine.state.count).to.equal(50)
        expect(cluster.rafts[id].service.getDurableState().appliedIndex)
          .to.equal(5)
      }
    })

  it('serves linearizable reads after compaction and restart', async () => {
    const cluster = await createPersistentCluster(['a', 'b', 'c'], {
      stagger: true,
    })
    await cluster.clock.advance(50)
    const leader = findLeader(cluster)
    for (let i = 1; i <= 3; i++) {
      await leader.propose({ delta: 10 }, { idempotencyKey: `request-${i}` })
      await cluster.clock.advance(10)
    }
    for (const id of cluster.ids)
      await cluster.rafts[id].compact()
    const target = cluster.ids.find(id => id !== leader.nodeId)
    await cluster.network.crash(target)
    await cluster.network.restart(target)
    await cluster.clock.advance(60)
    const current = findLeader(cluster)
    if (!current)
      throw new Error('expected a leader after restart')
    const readPromise = current.read({ key: 'count' }, {
      consistency: 'linearizable',
    })
    await cluster.clock.advance(20)
    const read = await readPromise
    expect(read).to.deep.include({
      consistency: 'linearizable',
      index: 3,
      result: { count: 30, index: 3, query: { key: 'count' } },
    })
  })
})

async function createCluster(ids, opts = {}) {
  const clock = new SimClock()
  const network = new SimConsensusNetwork({ clock, seed: 7 })
  const rafts = {}
  const stores = {}
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index]
    stores[id] = new MemoryConsensusStore()
    const service = new ConsensusService({
      nodeId: id,
      groupId: 'group',
      clock,
      store: stores[id],
      peer: {
        async send(envelope) {
          network.send(id, envelope.to, envelope)
          return { ok: true }
        },
      },
    })
    rafts[id] = new RaftNode({
      service,
      membership: ids,
      clock,
      electionTimeoutMin: opts.electionTimeoutMin == null
        ? opts.stagger ? 10 + index * 10 : 10 : opts.electionTimeoutMin,
      electionTimeoutMax: opts.electionTimeoutMax == null
        ? opts.stagger ? 10 + index * 10 : 10 : opts.electionTimeoutMax,
      random: () => 0,
      heartbeatInterval: opts.heartbeatInterval == null ? 5 : opts.heartbeatInterval,
    })
    network.addNode(new SimConsensusNode({
      id,
      onMessage: message => rafts[id].service.dispatch(message.payload),
      onCrash: () => rafts[id].crash(),
    }))
  }
  for (const raft of Object.values(rafts))
    await raft.start()
  return { ids, clock, network, rafts, stores }
}

function findLeader(cluster) {
  return Object.values(cluster.rafts).find(raft => raft.snapshot().role === 'leader')
}

function makeIdempotentMachine() {
  const state = { count: 0, applied: {} }
  return {
    state,
    async apply(command, context) {
      if (state.applied[context.index] !== undefined)
        return state.applied[context.index]
      state.count += (command.delta || 1)
      state.applied[context.index] = state.count
      return state.count
    },
    async snapshot() { return clone(state) },
    async restore(snapshot) { Object.assign(state, clone(snapshot)) },
    async read(query, context) {
      return { count: state.count, index: context.index, query }
    },
  }
}

async function createPersistentCluster(ids, opts = {}) {
  const clock = new SimClock()
  const network = new SimConsensusNetwork({ clock, seed: opts.seed == null ? 7 : opts.seed })
  const rafts = {}
  const stores = {}
  const makeMachine = opts.makeMachine || makeIdempotentMachine
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index]
    stores[id] = new MemoryConsensusStore()
    const makeNode = () => {
      const machine = makeMachine()
      const service = new ConsensusService({
        nodeId: id,
        groupId: 'group',
        clock,
        store: stores[id],
        stateMachine: machine,
        peer: {
          async send(envelope) {
            network.send(id, envelope.to, envelope)
            return { ok: true }
          },
        },
      })
      const raft = new RaftNode({
        service,
        membership: ids,
        clock,
        electionTimeoutMin: opts.electionTimeoutMin == null
          ? opts.stagger ? 10 + index * 10 : 10 : opts.electionTimeoutMin,
        electionTimeoutMax: opts.electionTimeoutMax == null
          ? opts.stagger ? 10 + index * 10 : 10 : opts.electionTimeoutMax,
        random: () => 0,
        heartbeatInterval: opts.heartbeatInterval == null ? 5 : opts.heartbeatInterval,
      })
      return { raft, service }
    }
    const node = makeNode()
    rafts[id] = node.raft
    network.addNode(new SimConsensusNode({
      id,
      onMessage: message => rafts[id].service.dispatch(message.payload),
      onCrash: () => rafts[id].crash(),
      onRestart: async () => {
        const next = makeNode()
        rafts[id] = next.raft
        await next.raft.start()
      },
    }))
  }
  for (const raft of Object.values(rafts))
    await raft.start()
  return { ids, clock, network, rafts, stores }
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value))
}

function entry(index, term, id) {
  return {
    index,
    term,
    command: { id },
    proposalId: id,
    idempotencyKey: id,
    correlationId: id,
  }
}

async function createCrashRaft(boundary) {
  const clock = new SimClock()
  const store = new MemoryConsensusStore()
  const sent = []
  let raft
  const service = new ConsensusService({
    nodeId: 'b', groupId: 'group', clock, store,
    peer: { send: async envelope => { sent.push(envelope) } },
  })
  raft = new RaftNode({
    service, membership: ['a', 'b', 'c'], clock,
    electionTimeoutMin: 10, electionTimeoutMax: 10,
    [boundary]: async () => raft.crash(),
  })
  await raft.start()
  return { clock, raft, sent, store }
}

async function restartCrashRaft(crashed) {
  const service = new ConsensusService({
    nodeId: 'b', groupId: 'group', clock: crashed.clock, store: crashed.store,
    peer: { send: async () => ({ ok: true }) },
  })
  const raft = new RaftNode({
    service, membership: ['a', 'b', 'c'], clock: crashed.clock,
    electionTimeoutMin: 100, electionTimeoutMax: 100,
  })
  await raft.start()
  return raft
}

class DelayedStore extends MemoryConsensusStore {
  constructor() {
    super()
    this.pending = []
    this.paused = false
  }
  pauseNextSave() {
    this.paused = true
  }
  async save(groupId, state, expectedRevision) {
    if (this.paused) {
      this.paused = false
      await new Promise(resolve => this.pending.push(resolve))
    }
    return super.save(groupId, state, expectedRevision)
  }
  release() {
    this.pending.shift()()
  }
}

async function waitFor(predicate) {
  while (!predicate())
    await Promise.resolve()
}

class FailingStore extends MemoryConsensusStore {
  constructor(failures) {
    super()
    this.failures = failures
  }
  async save(groupId, state, expectedRevision) {
    if (this.failures > 0) {
      this.failures -= 1
      throw new Error('consensus_store_save_failed')
    }
    return super.save(groupId, state, expectedRevision)
  }
}

async function expectError(promise, message) {
  try {
    await promise
    throw new Error('expected_error')
  } catch (error) {
    expect(error.message).to.equal(message)
  }
}
