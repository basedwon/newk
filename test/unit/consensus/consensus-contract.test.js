// test/unit/consensus/consensus-contract.test.js
const { expect } = require('chai')
const ConsensusService = require('../../../lib/consensus/service')
const MemoryConsensusStore = require('../../../lib/consensus/memory-store')
const {
  PROTOCOL_VERSION,
  createEnvelope,
} = require('../../../lib/consensus/protocol')

describe('ConsensusContract', () => {
  function makeService(opts = {}) {
    return new ConsensusService({
      nodeId: 'node-a',
      groupId: 'group-a',
      clock: { now: () => 42, deterministic: true },
      ...opts,
    })
  }

  it('requires stable node and group identities', () => {
    expect(() => new ConsensusService()).to.throw(
      'consensus_node_and_group_required',
    )
  })

  it('creates, validates, and dispatches correlated protocol envelopes',
    async () => {
      const sent = []
      const service = makeService({
        peer: { async send(envelope) { sent.push(envelope); return { ok: true } } },
      })
      const received = []
      service.routeProtocol('vote-request', (payload, envelope) => {
        received.push({ payload, envelope })
        return { granted: true }
      })
      const outbound = await service.sendProtocol('vote-request', { term: 1 }, {
        to: 'node-b',
        correlationId: 'proposal-1',
      })
      expect(outbound.envelope).to.include({
        version: PROTOCOL_VERSION,
        groupId: 'group-a',
        from: 'node-a',
        id: 'node-a:1',
        sentAt: 42,
        correlationId: 'proposal-1',
      })
      expect(sent).to.deep.equal([outbound.envelope])
      expect(await service.dispatch(outbound.envelope)).to.deep.include({
        ok: true,
        result: { granted: true },
      })
      expect(received[0].payload).to.deep.equal({ term: 1 })
      expect(await service.dispatch({ ...outbound.envelope, type: 'unknown' }))
        .to.deep.equal({ ok: false, error: 'consensus_protocol_handler_unknown' })
      expect(service.receive({ ...outbound.envelope, groupId: 'other' }))
        .to.deep.equal({ ok: false, error: 'consensus_group_mismatch' })
      for (const version of [0, 2])
        expect(() => createEnvelope({
          version,
          type: 'x',
          groupId: 'group-a',
          from: 'node-a',
          id: '1',
        })).to.throw('consensus_protocol_version_unsupported')
    })

  it('uses an atomic durable group record and validates restored state',
    async () => {
      const store = new MemoryConsensusStore()
      const service = makeService({ store })
      await service.start()
      await service.propose({ put: 'a' }, { idempotencyKey: 'request-1' })
      const state = await store.load('group-a')
      expect(state).to.include({ term: 0, votedFor: null, commitIndex: 0 })
      expect(state).to.have.keys([
        'version', 'revision', 'term', 'votedFor', 'membership',
        'logBase', 'log', 'snapshot', 'commitIndex',
        'appliedIndex', 'applied', 'proposals',
        'stateMachineSnapshot',
      ])
      state.proposals[0].command.put = 'changed'
      expect((await store.load('group-a')).proposals[0].command.put).to.equal('a')
      const invalid = makeService({
        store: { async load() { return { version: 1, proposals: [] } } },
      })
      await expectError(invalid.start(), 'consensus_store_state_invalid')
      await expectError(service.saveDurableState({ version: 1 }),
        'consensus_store_state_invalid')
    })

  it('migrates v1 records to a durable snapshot frontier', async () => {
    const store = new MemoryConsensusStore()
    const legacy = durableState()
    delete legacy.logBase
    delete legacy.membership
    legacy.version = 1
    legacy.revision = 1
    await store.save('group-a', legacy, 0)
    const service = makeService({ store })
    await service.start()
    expect(service.getDurableState()).to.include({ version: 3, revision: 2 })
    expect(service.getDurableState().logBase).to.deep.equal({ index: 0, term: 0 })
  })

  it('migrates v2 records to nullable durable membership',
    async () => {
      const store = new MemoryConsensusStore()
      const legacy = durableState()
      legacy.version = 2
      legacy.revision = 1
      delete legacy.membership
      await store.save('group-a', legacy, 0)

      const service = makeService({ store })
      await service.start()

      expect(service.getDurableState()).to.include({
        version: 3,
        revision: 2,
        membership: null,
      })
    })

  it('migrates v1 records with a non-empty snapshot frontier', async () => {
    const store = new MemoryConsensusStore()
    const legacy = durableState()
    delete legacy.logBase
    delete legacy.membership
    legacy.version = 1
    legacy.revision = 1
    legacy.term = 1
    legacy.log = [
      logEntry(1, 1, 'one'),
      logEntry(2, 1, 'two'),
      logEntry(3, 1, 'three'),
    ]
    legacy.commitIndex = 3
    legacy.appliedIndex = 3
    legacy.applied = [
      { index: 1, result: { value: 1 } },
      { index: 2, result: { value: 2 } },
      { index: 3, result: { value: 3 } },
    ]
    legacy.snapshot = { index: 3, term: 1, data: { total: 3 } }
    await store.save('group-a', legacy, 0)
    const calls = []
    const service = makeService({
      store,
      stateMachine: {
        async restore(snapshot) { calls.push(['restore', snapshot]) },
        async apply(command, context) {
          calls.push(['apply', command, context.index])
          return { value: command.id }
        },
      },
    })
    await service.start()
    expect(service.getDurableState()).to.include({
      version: 3, revision: 2, term: 1,
      commitIndex: 3, appliedIndex: 3,
    })
    expect(service.getDurableState().logBase).to.deep.equal({ index: 3, term: 1 })
    expect(service.getDurableState().stateMachineSnapshot)
      .to.deep.equal({ total: 3 })
    expect(service.getDurableState().snapshot).to.deep.equal({
      index: 3, term: 1, data: { total: 3 },
    })
    expect(service.getDurableState().log).to.deep.equal([])
    expect(service.getDurableState().applied).to.deep.equal([])
    expect(calls).to.deep.equal([['restore', { total: 3 }]])
  })

  it('rolls back durable snapshot install when state machine restore fails', async () => {
    const service = makeService({
      stateMachine: {
        async snapshot() { return { value: 1 } },
        async restore(snapshot) {
          if (snapshot && snapshot.bad)
            throw new Error('restore_failed')
          this.value = snapshot.value
        },
        async apply() { return { ok: true } },
      },
    })
    await service.start()
    const state = service.getDurableState()
    state.log = [logEntry(1, 1, 'one')]
    state.commitIndex = 1
    state.appliedIndex = 1
    state.applied = [{ index: 1, result: { value: 1 } }]
    await service.saveDurableState(state)
    await service.compact()
    const before = service.getDurableState()
    await expectError(service.installSnapshot({
      index: 1, term: 1, data: { bad: true },
    }), 'restore_failed')
    const after = service.getDurableState()
    expect(after.snapshot).to.deep.equal(before.snapshot)
    expect(after.stateMachineSnapshot).to.deep.equal(before.stateMachineSnapshot)
    expect(after.logBase).to.deep.equal(before.logBase)
    expect(after.log).to.deep.equal(before.log)
  })

  it('restores a snapshot then replays its committed suffix before start',
    async () => {
      const store = new MemoryConsensusStore()
      const state = durableState()
      state.revision = 1
      state.term = 1
      state.logBase = { index: 1, term: 1 }
      state.snapshot = { index: 1, term: 1, data: { value: 1 } }
      state.stateMachineSnapshot = { value: 1 }
      state.log = [logEntry(2, 1, 'two')]
      state.commitIndex = 2
      state.appliedIndex = 1
      await store.save('group-a', state, 0)
      const calls = []
      const service = makeService({ store, stateMachine: {
        async restore(snapshot) { calls.push(['restore', snapshot]) },
        async apply(command, context) {
          calls.push(['apply', command, context.index])
          return { value: command.id }
        },
      } })
      await service.start()
      expect(calls).to.deep.equal([
        ['restore', { value: 1 }],
        ['apply', { id: 'two' }, 2],
      ])
      expect(service.getDurableState().appliedIndex).to.equal(2)
    })

  it('rejects malformed restored durable v1 state', async () => {
    const cases = [
      ...[
        'version', 'revision', 'term', 'votedFor', 'logBase', 'log',
        'snapshot', 'commitIndex', 'appliedIndex', 'applied', 'proposals',
        'stateMachineSnapshot',
      ].map(field => ({
        name: `missing ${field}`,
        mutate(state) { delete state[field] },
      })),
      ...[
        'ok', 'status', 'proposalId', 'idempotencyKey', 'correlationId',
        'command', 'submittedAt', 'result', 'resolvedAt',
      ].map(field => ({
        name: `proposal without ${field}`,
        mutate(state) {
          const proposal = pendingProposal()
          delete proposal[field]
          state.proposals = [proposal]
        },
      })),
      {
        name: 'pending proposal with a result',
        mutate(state) { state.proposals = [pendingProposal({ result: {} })] },
      },
      {
        name: 'proposal with an invalid submission timestamp',
        mutate(state) {
          state.proposals = [pendingProposal({ submittedAt: 'now' })]
        },
      },
      {
        name: 'proposal with mismatched correlation',
        mutate(state) {
          state.proposals = [pendingProposal({ correlationId: 'other' })]
        },
      },
      {
        name: 'resolved proposal without its resolution timestamp',
        mutate(state) {
          state.proposals = [pendingProposal({
            status: 'resolved',
            result: {},
            resolvedAt: null,
          })]
        },
      },
      {
        name: 'applied outcome without result',
        mutate(state) {
          state.commitIndex = 1
          state.appliedIndex = 1
          state.applied = [{ index: 1 }]
        },
      },
    ]
    for (const test of cases) {
      const state = durableState()
      test.mutate(state)
      const service = makeService({
        store: { async load() { return state } },
      })
      await expectError(service.start(), 'consensus_store_state_invalid')
    }
  })

  it('requires an expected revision for memory-store replacements',
    async () => {
      const store = new MemoryConsensusStore()
      const first = durableState()
      first.revision = 1
      await expectError(store.save('group-a', first),
        'consensus_store_revision_required')
      expect(await store.load('group-a')).to.equal(null)
    })

  it('rejects a memory-store replacement with a wrong next revision',
    async () => {
      const store = new MemoryConsensusStore()
      const first = durableState()
      await expectError(store.save('group-a', first, 0),
        'consensus_store_revision_invalid')
      expect(await store.load('group-a')).to.equal(null)
    })

  it('atomically fences memory-store replacements by expected revision',
    async () => {
      const store = new MemoryConsensusStore()
      const first = durableState()
      first.revision = 1
      first.term = 1
      await store.save('group-a', first, 0)
      const stale = { ...first, revision: 2, term: 2 }
      await expectError(store.save('group-a', stale, 0),
        'consensus_store_revision_stale')
      expect(await store.load('group-a')).to.include({ revision: 1, term: 1 })
    })

  it('rejects stale full-state replacement and preserves newer mutations',
    async () => {
      const service = makeService({ store: new MemoryConsensusStore() })
      await service.start()
      const stale = service.getDurableState()
      await service.updateDurable(next => { next.term = 1 })
      stale.term = 9
      await expectError(service.saveDurableState(stale),
        'consensus_durable_state_stale')
      expect(service.getDurableState()).to.include({ term: 1, revision: 1 })
    })

  it('atomically rejects and reloads stale cross-instance term and log writes',
    async () => {
      const store = new MemoryConsensusStore()
      const first = makeService({ store })
      const second = makeService({ store })
      await Promise.all([first.start(), second.start()])
      const writes = await Promise.allSettled([
        first.updateDurable(state => {
          state.term = 1
          state.log = [logEntry(1, 1, 'first')]
        }),
        second.updateDurable(state => {
          state.term = 2
          state.log = [logEntry(1, 2, 'second')]
        }),
      ])
      expect(writes.filter(write => write.status === 'fulfilled')).to.have.length(1)
      expect(writes.filter(write => write.status === 'rejected')[0].reason.message)
        .to.equal('consensus_durable_state_stale')
      const saved = await store.load('group-a')
      expect(saved.revision).to.equal(1)
      expect([first.getDurableState(), second.getDurableState()])
        .to.deep.equal([saved, saved])
    })

  it('keeps proposal commands immutable and rejects key collisions', async () => {
    const service = makeService({ store: new MemoryConsensusStore() })
    await service.start()
    const first = await service.propose({ put: 'a' }, {
      idempotencyKey: 'request-1',
      proposalId: 'proposal-1',
    })
    expect(Object.isFrozen(first)).to.equal(true)
    expect(Object.isFrozen(first.command)).to.equal(true)
    const duplicate = await service.propose({ put: 'a' }, {
      idempotencyKey: 'request-1',
      proposalId: 'proposal-1',
    })
    expect(duplicate).to.include({ duplicate: true, proposalId: 'proposal-1' })
    await expectError(service.propose({ put: 'other' }, {
      idempotencyKey: 'request-1',
      proposalId: 'proposal-1',
    }), 'consensus_idempotency_collision')
    await expectError(service.resolveProposal('request-1', {}, {
      correlationId: 'wrong',
    }), 'consensus_proposal_correlation_mismatch')
    const resolved = await service.resolveProposal('request-1', { index: 3 }, {
      correlationId: 'proposal-1',
    })
    expect(resolved).to.include({ status: 'resolved', duplicate: false })
    expect(resolved.result).to.deep.equal({ index: 3 })
  })

  it('applies committed entries in indexed order exactly once and snapshots',
    async () => {
      const calls = []
      const machine = {
        async apply(command, context) {
          calls.push({ command, context })
          return { applied: command.x }
        },
        async snapshot() { return { total: calls.length } },
        async restore(snapshot) { this.restored = snapshot },
      }
      const store = new MemoryConsensusStore()
      const service = makeService({ stateMachine: machine, store })
      await service.start()
      await expectError(service.applyCommitted({
        committed: true,
        index: 2,
        command: { x: 2 },
      }), 'consensus_committed_entry_out_of_order')
      expect(await service.applyCommitted({
        committed: true,
        index: 1,
        command: { x: 1 },
      })).to.deep.equal({ applied: 1 })
      expect(await service.applyCommitted({
        committed: true,
        index: 1,
        command: { x: 'ignored' },
      })).to.deep.equal({ applied: 1 })
      expect(calls).to.have.length(1)
      expect((await service.getDurableState()).appliedIndex).to.equal(1)
      expect(await service.snapshotStateMachine()).to.deep.equal({ total: 1 })
      await service.restoreStateMachine()
      expect(machine.restored).to.deep.equal({ total: 1 })
      expect((await store.load('group-a')).appliedIndex).to.equal(1)
    })

  it('shares concurrent committed applications and preserves ordering',
    async () => {
      const calls = []
      let release
      const service = makeService({
        stateMachine: {
          apply(command) {
            calls.push(command)
            return new Promise(resolve => { release = resolve })
          },
        },
      })
      await service.start()
      const first = service.applyCommitted({
        committed: true,
        index: 1,
        command: { x: 1 },
      })
      const repeated = service.applyCommitted({
        committed: true,
        index: 1,
        command: { x: 'ignored' },
      })
      await expectError(service.applyCommitted({
        committed: true,
        index: 2,
        command: { x: 2 },
      }), 'consensus_committed_entry_out_of_order')
      expect(calls).to.deep.equal([{ x: 1 }])
      release({ applied: 1 })
      expect(await Promise.all([first, repeated])).to.deep.equal([
        { applied: 1 },
        { applied: 1 },
      ])
      expect(calls).to.have.length(1)
    })

  it('serializes concurrent durable mutations across restart', async () => {
    const store = new MemoryConsensusStore()
    const first = makeService({ store })
    await first.start()
    const proposals = await Promise.all([
      first.propose({ put: 'a' }, { idempotencyKey: 'request-a' }),
      first.propose({ put: 'b' }, { idempotencyKey: 'request-b' }),
    ])
    expect(proposals.map(proposal => proposal.duplicate)).to.deep.equal([
      false,
      false,
    ])
    const duplicates = await Promise.all([
      first.propose({ put: 'same' }, { idempotencyKey: 'request-same' }),
      first.propose({ put: 'same' }, { idempotencyKey: 'request-same' }),
    ])
    expect(duplicates.map(proposal => proposal.duplicate)).to.deep.equal([
      false,
      true,
    ])
    expect(duplicates[0]).to.deep.equal({
      ...duplicates[1],
      duplicate: false,
    })
    const second = makeService({ store })
    await second.start()
    expect((await second.getDurableState()).proposals.map(proposal => {
      return proposal.idempotencyKey
    })).to.deep.equal(['request-a', 'request-b', 'request-same'])
    expect(await second.propose({ put: 'same' }, {
      idempotencyKey: 'request-same',
    })).to.deep.include({ duplicate: true, status: 'pending' })
  })

  it('requires start before durable mutations and preserves existing state',
    async () => {
      const store = new MemoryConsensusStore()
      const seeded = makeService({ store })
      await seeded.start()
      await seeded.propose({ put: 'saved' }, { idempotencyKey: 'request-1' })
      const service = makeService({
        store,
        stateMachine: { async apply() { return { ok: true } } },
      })
      await expectError(service.saveDurableState(durableState()),
        'consensus_not_started')
      await expectError(service.snapshotStateMachine(), 'consensus_not_started')
      await expectError(service.applyCommitted({
        committed: true,
        index: 1,
        command: {},
      }), 'consensus_not_started')
      expect((await store.load('group-a')).proposals).to.have.length(1)
      await service.start()
      expect((await service.getDurableState()).proposals[0]).to.include({
        idempotencyKey: 'request-1',
      })
    })

  it('publishes proposal outcomes only after an atomic save succeeds',
    async () => {
      const store = new FailingConsensusStore(1)
      const service = makeService({ store })
      await service.start()
      await expectError(service.propose({ put: 'a' }, {
        idempotencyKey: 'request-1',
        proposalId: 'proposal-1',
      }), 'consensus_store_save_failed')
      expect((await service.getDurableState()).proposals).to.deep.equal([])
      const proposal = await service.propose({ put: 'a' }, {
        idempotencyKey: 'request-1',
        proposalId: 'proposal-1',
      })
      expect(proposal).to.include({ duplicate: false, status: 'pending' })
      store.failures = 1
      await expectError(service.resolveProposal('request-1', { index: 1 }, {
        correlationId: 'proposal-1',
      }), 'consensus_store_save_failed')
      expect((await service.getDurableState()).proposals[0].status)
        .to.equal('pending')
      const resolved = await service.resolveProposal('request-1', { index: 1 }, {
        correlationId: 'proposal-1',
      })
      expect(resolved).to.include({ duplicate: false, status: 'resolved' })
    })

  it('retries pending apply persistence without re-executing in process',
    async () => {
      const store = new FailingConsensusStore(1)
      let calls = 0
      const service = makeService({
        store,
        stateMachine: {
          async apply() {
            calls += 1
            return { applied: calls }
          },
        },
      })
      await service.start()
      await expectError(service.applyCommitted({
        committed: true,
        index: 1,
        command: { put: 'a' },
      }), 'consensus_store_save_failed')
      expect((await service.getDurableState()).appliedIndex).to.equal(0)
      expect(await service.applyCommitted({
        committed: true,
        index: 1,
        command: { put: 'a' },
      })).to.deep.equal({ applied: 1 })
      expect(calls).to.equal(1)
      expect((await store.load('group-a')).appliedIndex).to.equal(1)
    })

  it('restarts from the last atomic state after failed apply persistence',
    async () => {
      const store = new FailingConsensusStore(1)
      const first = makeService({
        store,
        stateMachine: { async apply() { return { source: 'first' } } },
      })
      await first.start()
      await expectError(first.applyCommitted({
        committed: true,
        index: 1,
        command: { put: 'a' },
      }), 'consensus_store_save_failed')
      const second = makeService({
        store,
        stateMachine: { async apply() { return { source: 'second' } } },
      })
      await second.start()
      expect((await second.getDurableState()).appliedIndex).to.equal(0)
      expect(await second.applyCommitted({
        committed: true,
        index: 1,
        command: { put: 'a' },
      })).to.deep.equal({ source: 'second' })
    })

  it('compacts only through the applied frontier and restores installed state',
    async () => {
      const service = makeService({ stateMachine: {
        async snapshot() { return { value: 1 } },
        async restore(snapshot) { this.value = snapshot.value },
      } })
      await service.start()
      const state = service.getDurableState()
      state.log = [logEntry(1, 1, 'one')]
      state.commitIndex = 1
      state.appliedIndex = 1
      state.applied = [{ index: 1, result: { value: 1 } }]
      await service.saveDurableState(state)
      await service.compact()
      expect(service.getDurableState()).to.include({ commitIndex: 1, appliedIndex: 1 })
      expect(service.getDurableState().log).to.deep.equal([])
      expect(service.getDurableState().snapshot).to.deep.equal({
        index: 1, term: 1, data: { value: 1 },
      })
      await expectError(service.installSnapshot({ index: -1, term: 1, data: {} }),
        'consensus_snapshot_invalid')
    })

  it('emits lifecycle, status, metrics, message, and rejection contracts',
    async () => {
      const service = makeService()
      const events = []
      for (const name of [
        'started', 'stopped', 'status', 'metrics', 'message', 'rejected',
      ])
        service.events.on(name, value => events.push({ name, value }))
      await service.start()
      const envelope = service.createEnvelope('vote-request', {})
      expect(service.receive(envelope)).to.include({ ok: true })
      expect(service.receive({ ...envelope, groupId: 'other' }))
        .to.deep.equal({ ok: false, error: 'consensus_group_mismatch' })
      await service.stop()
      expect(service.snapshot()).to.include({
        state: 'stopped',
        started: false,
        nodeId: 'node-a',
        groupId: 'group-a',
      })
      expect(service.snapshot().metrics).to.include({
        messages: 1,
        rejectedMessages: 1,
      })
      for (const name of [
        'started', 'stopped', 'status', 'metrics', 'message', 'rejected',
      ])
        expect(events.some(event => event.name === name)).to.equal(true)
    })

  it('does not advance applied state after an apply failure', async () => {
    let attempts = 0
    const service = makeService({
      stateMachine: {
        async apply() {
          attempts += 1
          if (attempts === 1)
            throw new Error('apply_failed')
          return { ok: true }
        },
      },
    })
    await service.start()
    await expectError(service.applyCommitted({
      committed: true,
      index: 1,
      command: {},
    }), 'apply_failed')
    expect(await service.applyCommitted({
      committed: true,
      index: 1,
      command: {},
    })).to.deep.equal({ ok: true })
    expect(attempts).to.equal(2)
  })

  it('keeps discovery separate from committed membership', () => {
    const service = makeService()
    service.setCommittedMembership(['node-a', 'node-b'])
    const status = service.snapshot()
    expect(status.committedMembership).to.deep.equal(['node-a', 'node-b'])
    expect(status).to.not.have.property('discovery')
  })
})

function durableState() {
  return {
    version: 3,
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

function logEntry(index, term, id) {
  return {
    index,
    term,
    command: { id },
    proposalId: id,
    idempotencyKey: id,
    correlationId: id,
  }
}

function pendingProposal(opts = {}) {
  return {
    ok: true,
    status: 'pending',
    proposalId: 'proposal-1',
    idempotencyKey: 'request-1',
    correlationId: 'proposal-1',
    command: {},
    submittedAt: 42,
    result: null,
    resolvedAt: null,
    ...opts,
  }
}

class FailingConsensusStore extends MemoryConsensusStore {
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
