// test/unit/consensus/raft-membership.test.js

const { expect } = require('chai')
const ConsensusService =
  require('../../../lib/consensus/service')
const Membership =
  require('../../../lib/consensus/membership')
const MemoryConsensusStore =
  require('../../../lib/consensus/memory-store')
const RaftNode =
  require('../../../lib/consensus/raft-node')
const {
  SimClock,
  SimConsensusNode,
  SimConsensusNetwork,
} = require('../../fakes/consensus/sim-network')

const OLD = ['a', 'b', 'c']

function findLeader(cluster) {
  return Object.values(cluster.rafts).find(raft => {
    return raft.snapshot().role === 'leader'
  })
}

async function createCluster(
  ids,
  membership = OLD,
) {
  const clock = new SimClock()
  const network = new SimConsensusNetwork({
    clock,
    seed: 11,
  })
  const stores = {}
  const rafts = {}

  for (
    let index = 0;
    index < ids.length;
    index++
  ) {
    const id = ids[index]
    stores[id] = new MemoryConsensusStore()

    const makeNode = () => {
      const service = new ConsensusService({
        nodeId: id,
        groupId: 'group',
        clock,
        store: stores[id],
        stateMachine: {
          async apply(command) {
            return command
          },
          async read(query) {
            return query
          },
        },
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
      return new RaftNode({
        service,
        membership,
        clock,
        electionTimeoutMin:
          10 + index * 10,
        electionTimeoutMax:
          10 + index * 10,
        heartbeatInterval: 5,
        random: () => 0,
      })
    }

    rafts[id] = makeNode()
    network.addNode(new SimConsensusNode({
      id,
      onMessage(message) {
        return rafts[id].service.dispatch(
          message.payload,
        )
      },
      onCrash() {
        return rafts[id].crash()
      },
      async onRestart() {
        rafts[id] = makeNode()
        await rafts[id].start()
      },
    }))
  }

  for (const raft of Object.values(rafts))
    await raft.start()

  return {
    ids,
    membership,
    clock,
    network,
    stores,
    rafts,
  }
}

async function elect(
  cluster,
  ms = 40,
) {
  await cluster.clock.advance(ms)
  const leader = findLeader(cluster)
  if (!leader)
    throw new Error('expected_leader')
  return leader
}

describe('Raft membership and operations', () => {
  it(
    'requires both voter-set majorities for joint quorum',
    () => {
      const configuration = Membership.joint(
        ['a', 'b', 'c', 'd', 'e'],
        ['a', 'b', 'c'],
      )

      expect(Membership.hasQuorum(
        configuration,
        ['a', 'b'],
      )).to.equal(false)
      expect(Membership.hasQuorum(
        configuration,
        ['a', 'd', 'e'],
      )).to.equal(false)
      expect(Membership.hasQuorum(
        configuration,
        ['a', 'b', 'd'],
      )).to.equal(true)
    },
  )

  it(
    'fails closed when initial membership cannot persist',
    async () => {
      const clock = new SimClock()
      const store =
        new FailingMembershipStore(1)
      const service = new ConsensusService({
        nodeId: 'a',
        groupId: 'group',
        clock,
        store,
      })
      const raft = new RaftNode({
        service,
        membership: ['a'],
        clock,
        electionTimeoutMin: 10,
        electionTimeoutMax: 10,
      })

      await expectError(
        raft.start(),
        'consensus_store_save_failed',
      )

      expect(raft.snapshot()).to.include({
        started: false,
        operationalState: 'stopped',
      })
      expect(service.snapshot().started)
        .to.equal(false)
      expect(await store.load('group'))
        .to.equal(null)
    },
  )

  it(
    'keeps discovered observers outside committed membership',
    async () => {
      const cluster = await createCluster([
        'a',
        'b',
        'c',
        'd',
      ])
      const observer = cluster.rafts.d

      expect(
        observer.service
          .getDurableState().membership,
      ).to.deep.equal({
        phase: 'stable',
        members: OLD,
      })
      expect(observer.snapshot()).to.include({
        operationalState: 'observer',
      })
      expect(observer.snapshot().membership)
        .to.deep.equal(OLD)
    },
  )

  it(
    'adds a voter through joint then stable consensus',
    async () => {
      const cluster = await createCluster([
        'a',
        'b',
        'c',
        'd',
      ])
      const leader = await elect(cluster)

      await leader.addNode('d')
      await cluster.clock.advance(50)

      for (const id of cluster.ids) {
        expect(
          cluster.rafts[id].service
            .getDurableState().membership,
        ).to.deep.equal({
          phase: 'stable',
          members: [
            'a',
            'b',
            'c',
            'd',
          ],
        })
      }
      expect(
        cluster.rafts.d.snapshot()
          .operationalState,
      ).to.not.equal('observer')
    },
  )

  it(
    'blocks an old majority without the new majority',
    async () => {
      const cluster = await createCluster([
        'a',
        'b',
        'c',
        'd',
      ])
      const leader = await elect(cluster)
      const otherOld = OLD.find(id => {
        return id !== leader.nodeId &&
          id !== 'c'
      })

      cluster.network.partition(
        leader.nodeId,
        otherOld,
      )
      cluster.network.partition(
        leader.nodeId,
        'd',
      )
      await leader.changeMembership([
        leader.nodeId,
        otherOld,
        'd',
      ])
      await cluster.clock.advance(0)

      expect(leader.configuration.phase)
        .to.equal('joint')
      expect(
        leader.service
          .getDurableState().membership.phase,
      ).to.equal('stable')
      expect(
        leader.service
          .getDurableState().commitIndex,
      ).to.equal(0)

      cluster.network.heal(
        leader.nodeId,
        otherOld,
      )
      cluster.network.heal(
        leader.nodeId,
        'd',
      )
      await leader.sendHeartbeats()
      await cluster.clock.advance(0)
      await leader.sendHeartbeats()
      await cluster.clock.advance(0)

      expect(
        leader.service
          .getDurableState().membership,
      ).to.deep.equal({
        phase: 'stable',
        members: [
          leader.nodeId,
          otherOld,
          'd',
        ].sort(),
      })
    },
  )

  it(
    'removes a voter and blocks it after restart',
    async () => {
      const members = [
        'a',
        'b',
        'c',
        'd',
      ]
      const cluster = await createCluster(
        members,
        members,
      )
      const leader = await elect(cluster)
      const removed = members.find(id => {
        return id !== leader.nodeId
      })

      await leader.removeNode(removed)
      await cluster.clock.advance(60)

      expect(
        cluster.rafts[removed].snapshot()
          .operationalState,
      ).to.equal('observer')
      expect(
        cluster.rafts[removed].service
          .getDurableState().membership,
      ).to.deep.equal({
        phase: 'stable',
        members: members
          .filter(id => id !== removed)
          .sort(),
      })
      await cluster.network.crash(removed)
      await cluster.network.restart(removed)
      const term = cluster.rafts[removed]
        .term()
      await cluster.clock.advance(100)

      expect(
        cluster.rafts[removed].term(),
      ).to.equal(term)
      expect(
        cluster.rafts[removed].snapshot()
          .role,
      ).to.equal('follower')
      expect(
        cluster.rafts[removed].service
          .getDurableState().membership,
      ).to.deep.equal({
        phase: 'stable',
        members: members
          .filter(id => id !== removed)
          .sort(),
      })
    },
  )

  it(
    'removes the current leader safely',
    async () => {
      const cluster = await createCluster(OLD)
      const oldLeader = await elect(cluster)

      await oldLeader.removeNode(
        oldLeader.nodeId,
      )
      await cluster.clock.advance(100)

      expect(
        oldLeader.snapshot()
          .operationalState,
      ).to.equal('observer')
      expect(oldLeader.snapshot().role)
        .to.equal('follower')
      const current = findLeader(cluster)
      expect(current).to.exist
      expect(current.nodeId)
        .to.not.equal(oldLeader.nodeId)
      expect(current.snapshot().membership)
        .to.not.include(oldLeader.nodeId)
      const expected = OLD.filter(id => {
        return id !== oldLeader.nodeId
      })
      for (const id of OLD) {
        expect(
          cluster.rafts[id].service
            .getDurableState().membership,
        ).to.deep.equal({
          phase: 'stable',
          members: expected,
        })
      }
    },
  )

  it(
    'transfers leadership to an up-to-date voter',
    async () => {
      const cluster = await createCluster(OLD)
      const oldLeader = await elect(cluster)
      await cluster.clock.advance(10)
      const target = OLD.find(id => {
        return id !== oldLeader.nodeId
      })

      const transfer =
        await oldLeader.transferLeadership(
          target,
        )
      expect(transfer).to.include({
        status: 'transferring',
        target,
      })
      await cluster.clock.advance(30)

      expect(
        cluster.rafts[target].snapshot().role,
      ).to.equal('leader')
      expect(oldLeader.snapshot().role)
        .to.equal('follower')
    },
  )

  it(
    'stops and restarts without losing membership',
    async () => {
      const cluster = await createCluster(OLD)
      const leader = await elect(cluster)

      await leader.stop()
      expect(leader.snapshot()).to.include({
        started: false,
        role: 'follower',
        operationalState: 'stopped',
      })

      await leader.start()
      expect(
        leader.service
          .getDurableState().membership,
      ).to.deep.equal({
        phase: 'stable',
        members: OLD,
      })
      expect(leader.snapshot().started)
        .to.equal(true)
    },
  )

  it(
    'reports no-quorum health and metrics',
    async () => {
      const cluster = await createCluster(OLD)
      const leader = await elect(cluster)
      await cluster.clock.advance(10)

      for (const peer of OLD.filter(id => {
        return id !== leader.nodeId
      })) {
        cluster.network.partition(
          leader.nodeId,
          peer,
        )
      }
      await cluster.clock.advance(
        leader.electionTimeoutMax + 1,
      )

      const status = leader.snapshot()
      expect(status.operationalState)
        .to.equal('no-quorum')
      expect(status.quorum.available)
        .to.equal(false)
      expect(status.metrics).to.include({
        term: leader.term(),
        leader: leader.nodeId,
        commitIndex:
          leader.service
            .getDurableState().commitIndex,
        appliedIndex:
          leader.service
            .getDurableState().appliedIndex,
        snapshotFrontier:
          leader.service
            .getDurableState().logBase.index,
      })
      expect(
        status.metrics.peerMatchIndexes,
      ).to.be.an('object')
    },
  )
})

class FailingMembershipStore
  extends MemoryConsensusStore {
  constructor(failures) {
    super()
    this.failures = failures
  }
  async save(
    groupId,
    state,
    expectedRevision,
  ) {
    if (this.failures > 0) {
      this.failures -= 1
      throw new Error(
        'consensus_store_save_failed',
      )
    }
    return super.save(
      groupId,
      state,
      expectedRevision,
    )
  }
}

async function expectError(
  promise,
  message,
) {
  try {
    await promise
    throw new Error('expected_error')
  } catch (error) {
    expect(error.message).to.equal(message)
  }
}
