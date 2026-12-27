// test/integration/consensus-service.test.js

const { expect } = require('chai')
const Newk = require('../../lib/node')
const ConsensusHostService =
  require('../../lib/services/consensus-service')
const MemoryConsensusStore =
  require('../../lib/consensus/memory-store')
const {
  SimClock,
} = require('../fakes/consensus/sim-network')

function machine() {
  const state = {
    value: 0,
  }
  return {
    state,
    async apply(command) {
      state.value += Number(
        command && command.delta,
      ) || 0
      return state.value
    },
    async read(query, context) {
      return {
        value: state.value,
        query,
        index: context.index,
      }
    },
    async snapshot() {
      return { ...state }
    },
    async restore(snapshot) {
      state.value =
        Number(snapshot && snapshot.value) || 0
    },
  }
}

async function peer(
  name,
  registryKey,
  clock,
) {
  const app = await Newk.init({
    id: name,
    brain: 'consensus-' + name,
    registryKey,
  })
  await app.use(
    ConsensusHostService,
    {
      name: 'consensus',
      clock,
    },
  )
  return app
}

function address(app) {
  return app.identity.getAddr()
}

async function settle(apps) {
  for (let round = 0; round < 20; round++) {
    await Promise.all(
      apps.map(app => {
        return app.getService(
          'consensus',
        ).flush()
      }),
    )
    await Promise.resolve()
    const pending = apps.reduce(
      (total, app) => {
        return total +
          app.getService('consensus')
            .pendingProtocol.size
      },
      0,
    )
    if (!pending)
      return
  }
  throw new Error(
    'consensus protocol did not settle',
  )
}

function leader(apps, groupId) {
  return apps.find(app => {
    return app.consensus
      .status(groupId)
      .raft.role === 'leader'
  })
}

async function host(
  apps,
  groupId,
  membership,
  clock,
) {
  for (
    let index = 0;
    index < apps.length;
    index++
  ) {
    await apps[index].consensus.host(
      groupId,
      {
        membership,
        stateMachine: machine(),
        clock,
        electionTimeoutMin:
          10 + index * 10,
        electionTimeoutMax:
          10 + index * 10,
        heartbeatInterval: 5,
        random: () => 0,
      },
    )
  }
}

describe(
  'Newk consensus service / multi-group',
  () => {
    it(
      'stays optional until explicitly installed',
      async () => {
        const app = await Newk.init({
          id: 'optional',
          brain: 'optional-consensus',
          registryKey:
            'consensus-optional',
        })

        expect(app.consensus)
          .to.equal(undefined)

        await app.use(
          ConsensusHostService,
          { name: 'consensus' },
        )
        expect(app.consensus)
          .to.be.a('function')

        await app.stop()
      },
    )

    it(
      'fails closed when a pre-hosted group cannot start',
      async () => {
        const clock = new SimClock()
        const app = await Newk.init({
          id: 'failed-host',
          brain: 'failed-consensus-host',
          registryKey:
            'consensus-failed-host',
          autoStart: false,
        })
        const host = await app.use(
          ConsensusHostService,
          {
            name: 'consensus',
            clock,
          },
        )
        const self = address(app)
        const store = {
          async load() {
            return null
          },
          async save() {
            throw new Error(
              'consensus_store_save_failed',
            )
          },
        }

        await app.consensus.host(
          'failed',
          {
            membership: [self],
            stateMachine: machine(),
            store,
            clock,
          },
        )

        let message
        try {
          await app.start()
        } catch (error) {
          message = error.message
        }

        expect(message).to.equal(
          'consensus_store_save_failed',
        )
        expect(host.started).to.equal(false)
        expect(
          host.status('failed')
            .raft.started,
        ).to.equal(false)

        await app.transport.stop()
        await app.store.stop()
      },
    )

    it(
      'hosts multiple independent groups in one process',
      async () => {
        const clock = new SimClock()
        const app = await peer(
          'solo',
          'consensus-multigroup',
          clock,
        )
        const self = address(app)

        await app.consensus.host(
          'alpha',
          {
            membership: [self],
            stateMachine: machine(),
            clock,
            electionTimeoutMin: 10,
            electionTimeoutMax: 10,
            random: () => 0,
          },
        )
        await app.consensus.host(
          'beta',
          {
            membership: [self],
            stateMachine: machine(),
            clock,
            electionTimeoutMin: 20,
            electionTimeoutMax: 20,
            random: () => 0,
          },
        )

        await clock.advance(25)

        await app.consensus.propose(
          'alpha',
          { delta: 2 },
          { idempotencyKey: 'a-1' },
        )
        await app.consensus.propose(
          'beta',
          { delta: 7 },
          { idempotencyKey: 'b-1' },
        )

        const alpha =
          await app.consensus.read(
            'alpha',
            { kind: 'value' },
            { consistency: 'stale' },
          )
        const beta =
          await app.consensus.read(
            'beta',
            { kind: 'value' },
            { consistency: 'stale' },
          )

        expect(alpha).to.include({
          consistency: 'stale',
          index: 1,
        })
        expect(alpha.result.value).to.equal(2)
        expect(beta).to.include({
          consistency: 'stale',
          index: 1,
        })
        expect(beta.result.value).to.equal(7)
        expect(app.consensus.groups())
          .to.have.length(2)

        await app.stop()
      },
    )

    it(
      'routes one group across three Newk peers',
      async () => {
        const clock = new SimClock()
        const key = 'consensus-three-peer'
        const apps = [
          await peer('a', key, clock),
          await peer('b', key, clock),
          await peer('c', key, clock),
        ]
        const membership =
          apps.map(address)

        await host(
          apps,
          'orders',
          membership,
          clock,
        )
        await clock.advance(50)
        await settle(apps)

        const current =
          leader(apps, 'orders')
        expect(current).to.exist

        await current.consensus.propose(
          'orders',
          { delta: 3 },
          { idempotencyKey: 'order-1' },
        )
        await settle(apps)

        for (const app of apps) {
          expect(
            app.consensus
              .status('orders')
              .raft.commitIndex,
          ).to.equal(1)
        }

        for (const app of apps)
          await app.stop()
      },
    )

    it(
      'keeps group membership independent per peer host',
      async () => {
        const clock = new SimClock()
        const key = 'consensus-group-isolation'
        const apps = [
          await peer('a', key, clock),
          await peer('b', key, clock),
          await peer('c', key, clock),
        ]
        const all = apps.map(address)
        const pair = [
          address(apps[1]),
          address(apps[2]),
        ]

        await host(
          apps,
          'all',
          all,
          clock,
        )
        await host(
          apps,
          'pair',
          pair,
          clock,
        )
        await clock.advance(60)
        await settle(apps)

        expect(
          apps[0].consensus
            .status('pair')
            .raft.operationalState,
        ).to.equal('observer')
        expect(
          leader(apps, 'all'),
        ).to.exist
        expect(
          leader(apps, 'pair'),
        ).to.exist

        for (const app of apps)
          await app.stop()
      },
    )

    it(
      'binds Raft envelope identity to Newk transport source',
      async () => {
        const clock = new SimClock()
        const key = 'consensus-source-binding'
        const a = await peer('a', key, clock)
        const b = await peer('b', key, clock)
        const membership = [
          address(a),
          address(b),
        ]

        await a.consensus.host(
          'secure-source',
          {
            membership,
            stateMachine: machine(),
            clock,
          },
        )
        await b.consensus.host(
          'secure-source',
          {
            membership,
            stateMachine: machine(),
            clock,
          },
        )

        const service =
          b.getService('consensus')
        let message
        try {
          await service.acceptProtocol(
            {
              version: 1,
              type: 'vote-request',
              groupId: 'secure-source',
              from: address(a),
              to: address(b),
              id: 'forged',
              sentAt: 0,
              payload: {
                term: 1,
                lastLogIndex: 0,
                lastLogTerm: 0,
              },
            },
            {
              src: 'forged-peer',
            },
          )
        } catch (error) {
          message = error.message
        }

        expect(message).to.equal(
          'Newk consensus protocol source mismatch',
        )

        await a.stop()
        await b.stop()
      },
    )

    it(
      'creates an explicit consensus store per group',
      async () => {
        const clock = new SimClock()
        const stores = []
        const app = await Newk.init({
          id: 'stores',
          brain: 'consensus-stores',
          registryKey: 'consensus-stores',
        })
        await app.use(
          ConsensusHostService,
          {
            name: 'consensus',
            clock,
            storeFactory(detail) {
              stores.push(detail.groupId)
              return new MemoryConsensusStore()
            },
          },
        )
        const self = address(app)

        await app.consensus.host(
          'one',
          {
            membership: [self],
            stateMachine: machine(),
          },
        )
        await app.consensus.host(
          'two',
          {
            membership: [self],
            stateMachine: machine(),
          },
        )

        expect(stores).to.deep.equal([
          'one',
          'two',
        ])

        await app.stop()
      },
    )
  },
)
