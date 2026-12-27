// test/unit/consensus/raft-acceptance.test.js

const { expect } = require('chai')
const ConsensusService = require(
  '../../../lib/consensus/service'
)
const MemoryConsensusStore = require(
  '../../../lib/consensus/memory-store'
)
const RaftNode = require(
  '../../../lib/consensus/raft-node'
)
const {
  SimClock,
  SimConsensusNode,
  SimConsensusNetwork,
} = require(
  '../../fakes/consensus/sim-network'
)

describe('Raft acceptance invariants', function () {
  this.timeout(30000)
  it(
    'preserves invariants through seeded randomized failures',
    async () => {
      const seeds = [
        11,
        29,
        47,
        71,
      ]

      for (const seed of seeds) {
        const result = await runCampaign({
          seed,
          steps: 180,
        })
        expect(
          result.finalLeaders,
          'seed ' + seed,
        ).to.have.length(1)
        expect(
          result.committed,
          'seed ' + seed,
        ).to.be.greaterThan(0)
      }
    },
  )

  it(
    'replays the same randomized campaign from one seed',
    async () => {
      const first = await runCampaign({
        seed: 97,
        steps: 120,
      })
      const second = await runCampaign({
        seed: 97,
        steps: 120,
      })

      expect(second).to.deep.equal(first)
    },
  )
})

async function runCampaign(opts = {}) {
  const seed = Number(opts.seed) || 1
  const steps = Math.max(
    1,
    Number(opts.steps) || 100,
  )
  const cluster = await createCluster(seed)
  const actionRandom = randomFor(
    seed ^ 0x5f3759df,
  )
  const invariant = createInvariantState()

  await cluster.clock.advance(80)
  checkInvariants(cluster, invariant)

  for (let step = 0; step < steps; step++) {
    await runAction(
      cluster,
      actionRandom,
      step,
    )
    await cluster.clock.advance(
      1 + Math.floor(actionRandom() * 15),
      {
        maxJobs: 5000,
      },
    )
    checkInvariants(cluster, invariant)
  }

  await restoreCluster(cluster)
  await cluster.clock.advance(
    250,
    {
      maxJobs: 10000,
    },
  )
  checkInvariants(cluster, invariant)

  const leaders = currentLeaders(cluster)
  expect(leaders).to.have.length(1)

  const leader = cluster.rafts[
    leaders[0].nodeId
  ]
  const key =
    'final-' + seed + '-' +
    cluster.proposalSequence++
  await leader.propose(
    {
      delta: 1,
      key,
    },
    {
      idempotencyKey: key,
      proposalId: key,
    },
  )
  await cluster.clock.advance(40)
  checkInvariants(cluster, invariant)

  const states = {}
  for (const id of cluster.ids) {
    const state = cluster.rafts[id]
      .service.getDurableState()
    states[id] = {
      term: state.term,
      commitIndex: state.commitIndex,
      appliedIndex: state.appliedIndex,
      log: state.log.map(entry => {
        return [
          entry.index,
          entry.term,
          entry.idempotencyKey || null,
        ]
      }),
    }
  }

  return {
    seed,
    steps,
    committed: invariant.committed.size,
    leadersByTerm: Object.fromEntries(
      [...invariant.leaderByTerm]
        .sort((left, right) => {
          return left[0] - right[0]
        }),
    ),
    finalLeaders: currentLeaders(cluster)
      .map(item => item.nodeId),
    states,
    trace: traceSummary(
      cluster.network.trace,
    ),
  }
}

async function runAction(
  cluster,
  random,
  step,
) {
  const action = Math.floor(
    random() * 7,
  )
  const pair = pickPair(
    cluster.ids,
    random,
  )

  if (action === 0) {
    await randomProposal(
      cluster,
      random,
      step,
    )
    return
  }

  if (action === 1) {
    cluster.network.drop(
      pair[0],
      pair[1],
      1,
    )
    return
  }

  if (action === 2) {
    cluster.network.duplicate(
      pair[0],
      pair[1],
      1,
    )
    return
  }

  if (action === 3) {
    cluster.network.delay(
      pair[0],
      pair[1],
      1 + Math.floor(random() * 20),
      1,
    )
    return
  }

  if (action === 4) {
    const key = cluster.network.linkKey(
      pair[0],
      pair[1],
    )
    if (cluster.network.partitions.has(key)) {
      cluster.network.heal(
        pair[0],
        pair[1],
      )
    } else {
      cluster.network.partition(
        pair[0],
        pair[1],
      )
    }
    return
  }

  if (action === 5) {
    cluster.network.reorder(
      pair[0],
      pair[1],
      1,
    )
    return
  }

  await randomCrashOrRestart(
    cluster,
    random,
  )
}

async function randomProposal(
  cluster,
  random,
  step,
) {
  const leaders = currentLeaders(cluster)
    .filter(item => {
      return cluster.live.has(
        item.nodeId,
      )
    })
    .sort((left, right) => {
      return right.term - left.term ||
        left.nodeId.localeCompare(
          right.nodeId,
        )
    })
  if (!leaders.length)
    return

  const leader =
    cluster.rafts[leaders[0].nodeId]
  const sequence =
    cluster.proposalSequence++
  const key =
    'p-' + step + '-' + sequence
  try {
    await leader.propose(
      {
        delta:
          1 + Math.floor(random() * 3),
        key,
      },
      {
        idempotencyKey: key,
        proposalId: key,
      },
    )
  } catch (error) {
    if (error.message !== 'raft_not_leader')
      throw error
  }
}

async function randomCrashOrRestart(
  cluster,
  random,
) {
  const crashed = cluster.ids.filter(id => {
    return !cluster.live.has(id)
  })

  if (
    cluster.live.size > 3 &&
    (
      !crashed.length ||
      random() < 0.6
    )
  ) {
    const live = [...cluster.live]
    const id = pick(live, random)
    await cluster.network.crash(id)
    cluster.live.delete(id)
    return
  }

  if (crashed.length) {
    const id = pick(crashed, random)
    await cluster.network.restart(id)
    cluster.live.add(id)
  }
}

async function restoreCluster(cluster) {
  for (
    let left = 0;
    left < cluster.ids.length;
    left++
  ) {
    for (
      let right = left + 1;
      right < cluster.ids.length;
      right++
    ) {
      const a = cluster.ids[left]
      const b = cluster.ids[right]
      const key =
        cluster.network.linkKey(a, b)
      if (
        cluster.network.partitions.has(key)
      ) {
        cluster.network.heal(a, b)
      }
    }
  }

  cluster.network.releaseHeld()

  for (const id of cluster.ids) {
    if (cluster.live.has(id))
      continue
    await cluster.network.restart(id)
    cluster.live.add(id)
  }
}

function createInvariantState() {
  return {
    leaderByTerm: new Map(),
    committed: new Map(),
    applied: new Map(),
  }
}

function checkInvariants(
  cluster,
  invariant,
) {
  const states = {}
  for (const id of cluster.ids) {
    states[id] = cluster.rafts[id]
      .service.getDurableState()
  }

  checkElectionSafety(
    cluster,
    invariant,
  )
  checkCommittedEntries(
    states,
    invariant,
  )
  checkLogMatching(states)
  checkLeaderCompleteness(
    cluster,
    states,
    invariant,
  )
  checkStateMachineSafety(
    states,
    invariant,
  )
}

function checkElectionSafety(
  cluster,
  invariant,
) {
  for (const leader of
    currentLeaders(cluster)) {
    const previous =
      invariant.leaderByTerm.get(
        leader.term,
      )
    if (previous != null) {
      expect(
        leader.nodeId,
        'election safety term ' +
          leader.term,
      ).to.equal(previous)
    } else {
      invariant.leaderByTerm.set(
        leader.term,
        leader.nodeId,
      )
    }
  }
}

function checkCommittedEntries(
  states,
  invariant,
) {
  for (const state of
    Object.values(states)) {
    for (
      let index = 1;
      index <= state.commitIndex;
      index++
    ) {
      const entry = entryAt(
        state,
        index,
      )
      expect(
        entry,
        'committed entry ' + index,
      ).to.exist

      const saved =
        invariant.committed.get(index)
      if (saved) {
        expect(entry).to.deep.equal(saved)
      } else {
        invariant.committed.set(
          index,
          clone(entry),
        )
      }
    }
  }
}

function checkLogMatching(states) {
  const list = Object.values(states)
  for (
    let left = 0;
    left < list.length;
    left++
  ) {
    for (
      let right = left + 1;
      right < list.length;
      right++
    ) {
      const a = list[left]
      const b = list[right]
      const tail = Math.min(
        logTail(a),
        logTail(b),
      )
      for (
        let index = 1;
        index <= tail;
        index++
      ) {
        const ae = entryAt(a, index)
        const be = entryAt(b, index)
        if (
          !ae ||
          !be ||
          ae.term !== be.term
        ) {
          continue
        }
        expect(
          prefix(a, index),
          'log matching index ' + index,
        ).to.deep.equal(
          prefix(b, index),
        )
      }
    }
  }
}

function checkLeaderCompleteness(
  cluster,
  states,
  invariant,
) {
  for (const leader of
    currentLeaders(cluster)) {
    const state = states[leader.nodeId]
    for (const [
      index,
      committed,
    ] of invariant.committed) {
      if (committed.term >= leader.term)
        continue
      expect(
        entryAt(state, index),
        'leader completeness term ' +
          leader.term +
          ' index ' +
          index,
      ).to.deep.equal(committed)
    }
  }
}

function checkStateMachineSafety(
  states,
  invariant,
) {
  for (const state of
    Object.values(states)) {
    for (const outcome of
      state.applied) {
      const previous =
        invariant.applied.get(
          outcome.index,
        )
      if (previous !== undefined) {
        expect(
          stable(outcome.result),
          'state-machine safety index ' +
            outcome.index,
        ).to.equal(previous)
      } else {
        invariant.applied.set(
          outcome.index,
          stable(outcome.result),
        )
      }
    }
  }
}

function currentLeaders(cluster) {
  const out = []
  for (const id of cluster.ids) {
    const snapshot =
      cluster.rafts[id].snapshot()
    if (
      snapshot.started &&
      snapshot.role === 'leader'
    ) {
      out.push({
        nodeId: id,
        term: snapshot.term,
      })
    }
  }
  return out
}

function entryAt(state, index) {
  if (index <= state.logBase.index)
    return null
  return state.log.find(entry => {
    return entry.index === index
  }) || null
}

function logTail(state) {
  const tail =
    state.log[state.log.length - 1]
  return tail
    ? tail.index
    : state.logBase.index
}

function prefix(state, index) {
  return state.log
    .filter(entry => {
      return entry.index <= index
    })
    .map(entry => clone(entry))
}

async function createCluster(seed) {
  const ids = [
    'a',
    'b',
    'c',
    'd',
    'e',
  ]
  const clock = new SimClock()
  const network =
    new SimConsensusNetwork({
      clock,
      seed,
    })
  const stores = {}
  const rafts = {}
  const nodeRandom = {}

  for (
    let index = 0;
    index < ids.length;
    index++
  ) {
    const id = ids[index]
    stores[id] =
      new MemoryConsensusStore()
    nodeRandom[id] = randomFor(
      seed * 101 + index + 1,
    )

    const makeNode = () => {
      const service =
        new ConsensusService({
          nodeId: id,
          groupId: 'acceptance',
          clock,
          store: stores[id],
          stateMachine:
            makeMachine(),
          peer: {
            async send(envelope) {
              network.send(
                id,
                envelope.to,
                envelope,
              )
              return {
                ok: true,
              }
            },
          },
        })
      const raft = new RaftNode({
        service,
        membership: ids,
        clock,
        electionTimeoutMin:
          20 + index * 3,
        electionTimeoutMax:
          45 + index * 3,
        heartbeatInterval: 8,
        readTimeoutMs: 120,
        random: nodeRandom[id],
      })
      return {
        service,
        raft,
      }
    }

    const first = makeNode()
    rafts[id] = first.raft
    network.addNode(
      new SimConsensusNode({
        id,
        onMessage: message => {
          return rafts[id]
            .service.dispatch(
              message.payload,
            )
        },
        onCrash: () => {
          return rafts[id].crash()
        },
        onRestart: async () => {
          const next = makeNode()
          rafts[id] = next.raft
          await next.raft.start()
        },
      }),
    )
  }

  for (const raft of
    Object.values(rafts)) {
    await raft.start()
  }

  return {
    ids,
    clock,
    network,
    stores,
    rafts,
    live: new Set(ids),
    proposalSequence: 1,
  }
}

function makeMachine() {
  const state = {
    count: 0,
    applied: {},
  }
  return {
    state,
    async apply(command, context) {
      if (
        state.applied[context.index] !==
        undefined
      ) {
        return clone(
          state.applied[context.index],
        )
      }
      state.count +=
        Number(command.delta) || 0
      const result = {
        count: state.count,
        key: command.key,
      }
      state.applied[context.index] =
        clone(result)
      return result
    },
    async snapshot() {
      return clone(state)
    },
    async restore(snapshot) {
      state.count =
        Number(
          snapshot && snapshot.count,
        ) || 0
      state.applied = clone(
        snapshot && snapshot.applied ||
        {},
      )
    },
    async read(query, context) {
      return {
        count: state.count,
        index: context.index,
        query: clone(query),
      }
    },
  }
}

function randomFor(seed) {
  let state = seed >>> 0
  return () => {
    state =
      (state + 0x6D2B79F5) >>> 0
    let value = state
    value = Math.imul(
      value ^ value >>> 15,
      value | 1,
    )
    value ^= value + Math.imul(
      value ^ value >>> 7,
      value | 61,
    )
    return (
      (value ^ value >>> 14) >>> 0
    ) / 4294967296
  }
}

function pick(values, random) {
  return values[
    Math.floor(
      random() * values.length,
    )
  ]
}

function pickPair(values, random) {
  const left = pick(values, random)
  let right = left
  while (right === left)
    right = pick(values, random)
  return [
    left,
    right,
  ]
}

function traceSummary(trace) {
  return trace.map(event => {
    const message = event.message || {}
    const payload = message.payload || {}
    return {
      type: event.type,
      at: event.at,
      from:
        message.from || event.left ||
        event.id || null,
      to:
        message.to || event.right ||
        null,
      reason: event.reason || null,
      protocolType:
        payload.type || null,
      term:
        payload.payload &&
        payload.payload.term != null
          ? payload.payload.term
          : null,
    }
  })
}

function stable(value) {
  if (Array.isArray(value)) {
    return '[' +
      value.map(stable).join(',') +
      ']'
  }
  if (
    !value ||
    typeof value !== 'object'
  ) {
    return JSON.stringify(value)
  }
  const names =
    Object.keys(value).sort()
  return '{' + names.map(name => {
    return JSON.stringify(name) +
      ':' + stable(value[name])
  }).join(',') + '}'
}

function clone(value) {
  return value == null
    ? value
    : JSON.parse(
        JSON.stringify(value),
      )
}
