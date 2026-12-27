// test/unit/consensus/sim-network.test.js
const { expect } = require('chai')
const {
  SimClock,
  SimConsensusNode,
  SimConsensusNetwork,
} = require('../../fakes/consensus/sim-network')

describe('SimConsensusNetwork', () => {
  it('orders equal-time jobs stably and supports cancellation', async () => {
    const clock = new SimClock()
    const seen = []
    clock.setTimeout(() => seen.push('first'), 5)
    const cancelled = clock.setTimeout(() => seen.push('cancelled'), 5)
    clock.setTimeout(() => seen.push('last'), 5)
    clock.cancel(cancelled)
    await clock.advance(5)
    expect(seen).to.deep.equal(['first', 'last'])
    expect(clock.now()).to.equal(5)
  })

  it('runs next, flushes work, and bounds runaway timers', async () => {
    const clock = new SimClock()
    clock.setTimeout(() => {}, 2)
    clock.setTimeout(() => {}, 4)
    expect(await clock.runNext()).to.equal(true)
    expect(clock.now()).to.equal(2)
    expect(await clock.flush()).to.equal(1)
    clock.setTimeout(() => clock.setTimeout(() => {}, 0), 0)
    await expectLimit(clock.flush({ maxJobs: 1 }), 'sim_clock_flush_limit')
  })

  it('replays seeded random choices', () => {
    const first = new SimConsensusNetwork({ seed: 99 })
    const second = new SimConsensusNetwork({ seed: 99 })
    const values = ['a', 'b', 'c', 'd']
    const one = Array.from({ length: 6 }, () => first.choice(values))
    const two = Array.from({ length: 6 }, () => second.choice(values))
    expect(one).to.deep.equal(two)
    expect(() => first.choice([])).to.throw('sim_choice_values_required')
  })

  it('models partition, fault plans, and deterministic reordering',
    async () => {
      const received = []
      const network = new SimConsensusNetwork({ seed: 99 })
      network.addNode(new SimConsensusNode({
        id: 'b',
        onMessage: message => received.push(message.payload),
      }))
      network.partition('a', 'b')
      network.send('a', 'b', 'partitioned')
      network.heal('a', 'b')
      network.drop('a', 'b')
      network.send('a', 'b', 'dropped')
      network.delay('a', 'b', 5)
      network.send('a', 'b', 'delayed')
      network.reorder('a', 'b', 2)
      network.send('a', 'b', 'first')
      network.send('a', 'b', 'second')
      network.duplicate('a', 'b')
      network.send('a', 'b', 'twice')
      await network.flush()
      expect(received).to.deep.equal([
        'second',
        'first',
        'twice',
        'twice',
        'delayed',
      ])
      expect(network.trace[0]).to.include({ type: 'partition', seed: 99 })
    })

  it('releases a lone reordered message during flush', async () => {
    const received = []
    const network = new SimConsensusNetwork()
    network.addNode(new SimConsensusNode({
      id: 'b',
      onMessage: message => received.push(message.payload),
    }))
    network.reorder('a', 'b')
    network.send('a', 'b', 'held')
    await network.flush()
    expect(received).to.deep.equal(['held'])
  })

  it('awaits crash and restart barriers before advancing delivery', async () => {
    const seen = []
    const received = []
    const network = new SimConsensusNetwork()
    network.addNode(new SimConsensusNode({
      id: 'b',
      onMessage: message => received.push(message.payload),
      async onCrash() {
        await Promise.resolve()
        seen.push('crash-cleanup')
      },
      async onRestart() {
        await Promise.resolve()
        seen.push('restart-loaded')
      },
    }))
    network.delay('a', 'b', 1)
    network.send('a', 'b', 'lost-on-crash')
    await network.crash('b')
    expect(seen).to.deep.equal(['crash-cleanup'])
    await network.flush()
    await network.restart('b')
    expect(seen).to.deep.equal(['crash-cleanup', 'restart-loaded'])
    network.send('a', 'b', 'after-restart')
    await network.flush()
    expect(received).to.deep.equal(['after-restart'])
    expect(network.trace.map(event => event.type)).to.include.members([
      'crash',
      'restart',
      'deliver',
    ])
  })
})

async function expectLimit(promise, message) {
  try {
    await promise
    throw new Error('expected_limit')
  } catch (error) {
    expect(error.message).to.equal(message)
  }
}
