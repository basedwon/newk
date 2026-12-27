// test/integration/secure-service-failure-matrix.test.js

const { expect } = require('chai')
const Newk = require('../../lib/newk')
const SecureMessagingService = require(
  '../../secure'
)
const ChannelTransport = require(
  '../../lib/transport/channel-transport'
)
const MemoryChannel = require(
  '../../lib/transport/channels/memory-channel'
)
const FaultyChannel = require(
  '../fakes/transport/faulty-channel'
)
const {
  utf8ToBytes,
  bytesToHex,
} = require('../../lib/bytes')
const crypto = require('../../lib/secure/crypto')

function key(name) {
  return crypto.hash(
    utf8ToBytes(`${name}-storage-key`),
  )
}

function transportType(registry) {
  return class SecureTestTransport
    extends ChannelTransport {
    constructor(opts = {}) {
      const addr =
        opts.identity.getAddr()
      const channel =
        new FaultyChannel(
          new MemoryChannel({
            addr,
            registry,
          }),
        )
      super({
        ...opts,
        addr,
        channel,
        replyTimeout: 60,
        sendRetries: 3,
      })
    }
  }
}

async function makePair(suffix) {
  const registry = new Map()
  const Transport =
    transportType(registry)
  const alice = await Newk.init({
    id: `secure-fault-a-${suffix}`,
    transport: Transport,
  })
  const bob = await Newk.init({
    id: `secure-fault-b-${suffix}`,
    transport: Transport,
  })
  await alice.use(
    SecureMessagingService,
    {
      name: 'secure',
      storageKey:
        key(`a-${suffix}`),
      prekeyCount: 4,
    },
  )
  await bob.use(
    SecureMessagingService,
    {
      name: 'secure',
      storageKey:
        key(`b-${suffix}`),
      prekeyCount: 4,
    },
  )

  return {
    alice,
    bob,
    peer: bob.identity.getAddr(),
  }
}

async function stop(ctx) {
  await ctx.alice.stop()
  await ctx.bob.stop()
}

function countEvents(app) {
  const counts = {
    encrypt: 0,
    decrypt: 0,
  }
  app.on('secure:encrypt', () => {
    counts.encrypt += 1
  })
  app.on('secure:decrypt', () => {
    counts.decrypt += 1
  })
  return counts
}

describe('secure service / transport failure matrix', () => {
  it('dropped request retries ciphertext without reratchet', async () => {
    const ctx = await makePair('drop-request')
    ctx.bob.secure.route(
      'fault/echo',
      async data => data,
    )
    await ctx.alice.secure.connect(ctx.peer)

    const aliceCounts =
      countEvents(ctx.alice)
    const bobCounts =
      countEvents(ctx.bob)
    const wire = []
    const channel =
      ctx.alice.transport.channel
    const deliver =
      channel.deliver.bind(channel)
    channel.deliver = async (to, bytes) => {
      wire.push(bytesToHex(bytes))
      return deliver(to, bytes)
    }
    channel.plan = ['drop']

    const out = await ctx.alice.secure.send(
      ctx.peer,
      'fault/echo',
      {
        value: 'request',
      },
    )

    expect(out.value).to.equal('request')
    expect(aliceCounts.encrypt).to.equal(1)
    expect(aliceCounts.decrypt).to.equal(1)
    expect(bobCounts.decrypt).to.equal(1)
    expect(bobCounts.encrypt).to.equal(1)
    expect(wire.length).to.be.greaterThan(1)
    expect(
      new Set(wire).size,
    ).to.equal(1)

    await stop(ctx)
  })
  it('dropped reply replays ciphertext without reratchet', async () => {
    const ctx = await makePair('drop-reply')
    let called = 0
    ctx.bob.secure.route(
      'fault/reply',
      async () => {
        called += 1
        return {
          called,
        }
      },
    )
    await ctx.alice.secure.connect(ctx.peer)

    const aliceCounts =
      countEvents(ctx.alice)
    const bobCounts =
      countEvents(ctx.bob)
    const wire = []
    const channel =
      ctx.bob.transport.channel
    const deliver =
      channel.deliver.bind(channel)
    channel.deliver = async (to, bytes) => {
      wire.push(bytesToHex(bytes))
      return deliver(to, bytes)
    }
    channel.plan = ['drop']

    const out = await ctx.alice.secure.send(
      ctx.peer,
      'fault/reply',
      {},
    )

    expect(out.called).to.equal(1)
    expect(called).to.equal(1)
    expect(aliceCounts.encrypt).to.equal(1)
    expect(aliceCounts.decrypt).to.equal(1)
    expect(bobCounts.decrypt).to.equal(1)
    expect(bobCounts.encrypt).to.equal(1)
    expect(wire.length).to.be.greaterThan(1)
    expect(
      new Set(wire).size,
    ).to.equal(1)

    await stop(ctx)
  })
  it('duplicate delivery executes the secure handler once', async () => {
    const ctx = await makePair('duplicate')
    let called = 0
    ctx.bob.secure.route(
      'fault/duplicate',
      async data => {
        called += 1
        return data
      },
    )
    await ctx.alice.secure.connect(ctx.peer)

    const bobCounts =
      countEvents(ctx.bob)
    ctx.alice.transport.channel.plan = [
      'dupe',
    ]

    const out = await ctx.alice.secure.send(
      ctx.peer,
      'fault/duplicate',
      {
        ok: true,
      },
    )

    expect(out.ok).to.equal(true)
    expect(called).to.equal(1)
    expect(bobCounts.decrypt).to.equal(1)
    expect(bobCounts.encrypt).to.equal(1)

    await stop(ctx)
  })
  it('dropped encrypted error reply does not rerun handler', async () => {
    const ctx = await makePair('error-reply')
    let called = 0
    ctx.bob.secure.route(
      'fault/error',
      async () => {
        called += 1
        const err = new Error(
          'private remote failure',
        )
        err.code = 'private_code'
        throw err
      },
    )
    await ctx.alice.secure.connect(ctx.peer)

    const bobCounts =
      countEvents(ctx.bob)
    ctx.bob.transport.channel.plan = [
      'drop',
    ]

    let err = null
    try {
      await ctx.alice.secure.send(
        ctx.peer,
        'fault/error',
        {},
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal(
      'private remote failure',
    )
    expect(err.code).to.equal(
      'private_code',
    )
    expect(called).to.equal(1)
    expect(bobCounts.decrypt).to.equal(1)
    expect(bobCounts.encrypt).to.equal(1)

    await stop(ctx)
  })
  it('secure cast duplicate is deduped before ratchet decrypt', async () => {
    const ctx = await makePair('cast-dupe')
    let called = 0
    ctx.bob.secure.route(
      'fault/cast',
      async () => {
        called += 1
        return true
      },
    )
    await ctx.alice.secure.connect(ctx.peer)

    const bobCounts =
      countEvents(ctx.bob)
    ctx.alice.transport.channel.plan = [
      'dupe',
    ]

    await ctx.alice.secure.cast(
      ctx.peer,
      'fault/cast',
      {},
    )
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })

    expect(called).to.equal(1)
    expect(bobCounts.decrypt).to.equal(1)
    expect(bobCounts.encrypt).to.equal(0)

    await stop(ctx)
  })
  it('lost bootstrap ack replays without a second session', async () => {
    const ctx = await makePair('bootstrap-reply')
    let sessions = 0
    ctx.bob.on('secure:session', () => {
      sessions += 1
    })

    ctx.bob.transport.channel.plan = [
      'pass',
      'drop',
    ]

    const connected =
      await ctx.alice.secure.connect(
        ctx.peer,
      )

    expect(connected.sessionId).to.be.a('string')
    expect(sessions).to.equal(1)
    expect(
      ctx.bob.secure.status(
        ctx.alice.identity.getAddr(),
      ).sessionId,
    ).to.equal(connected.sessionId)

    await stop(ctx)
  })
  it('later connect retry reuses pending X3DH bootstrap', async () => {
    const ctx = await makePair('bootstrap-later')
    let sessions = 0
    ctx.bob.on('secure:session', () => {
      sessions += 1
    })

    ctx.bob.transport.channel.plan = [
      'pass',
      'drop',
      'drop',
      'drop',
      'drop',
    ]

    let err = null
    try {
      await ctx.alice.secure.connect(
        ctx.peer,
      )
    } catch (cause) {
      err = cause
    }
    expect(err).to.be.an('error')
    expect(sessions).to.equal(1)

    const pending =
      ctx.alice.getService('secure')
        .pending.get(ctx.peer)
    expect(pending).to.be.an('object')
    const expected = bytesToHex(
      pending.sessionId,
    )

    ctx.bob.transport.channel.plan = []
    const connected =
      await ctx.alice.secure.connect(
        ctx.peer,
      )

    expect(connected.sessionId).to.equal(
      expected,
    )
    expect(sessions).to.equal(1)

    await stop(ctx)
  })
  it('preserves durable pending bootstrap across service stop', async () => {
    const ctx = await makePair('pending-stop')

    ctx.bob.transport.channel.plan = [
      'pass',
      'drop',
      'drop',
      'drop',
      'drop',
    ]

    try {
      await ctx.alice.secure.connect(
        ctx.peer,
      )
    } catch (err) {}

    const service =
      ctx.alice.getService('secure')
    const pending =
      service.pending.get(ctx.peer)
    expect(pending).to.be.an('object')
    const sessionId =
      new Uint8Array(pending.sessionId)

    await service.stop()

    expect(service.pending.size).to.equal(0)
    const stored =
      await service.stateStore.load(
        sessionId,
      )
    expect(stored).to.be.an('object')
    stored.close()
    expect(
      await service.pendingStore.get(
        service.peerKey(ctx.peer),
      ),
    ).to.be.a('string')

    await service.start()
    const resumed =
      await service.loadPending(ctx.peer)
    expect(resumed).to.be.an('object')
    expect(
      bytesToHex(resumed.sessionId),
    ).to.equal(bytesToHex(sessionId))

    await stop(ctx)
  })
  it('forget destroys durable pending bootstrap state', async () => {
    const ctx = await makePair('pending-forget')

    ctx.bob.transport.channel.plan = [
      'pass',
      'drop',
      'drop',
      'drop',
      'drop',
    ]

    try {
      await ctx.alice.secure.connect(
        ctx.peer,
      )
    } catch (err) {}

    const service =
      ctx.alice.getService('secure')
    const pending =
      service.pending.get(ctx.peer)
    expect(pending).to.be.an('object')
    const sessionId =
      new Uint8Array(pending.sessionId)

    await service.forget(ctx.peer)

    expect(service.pending.size).to.equal(0)
    expect(
      await service.stateStore.load(
        sessionId,
      ),
    ).to.equal(null)
    expect(
      await service.pendingStore.get(
        service.peerKey(ctx.peer),
      ),
    ).to.equal(null)

    await stop(ctx)
  })
  it('survives transport reconnect with the same session', async () => {
    const ctx = await makePair('reconnect')
    ctx.bob.secure.route(
      'fault/reconnect',
      async data => data,
    )

    const connected =
      await ctx.alice.secure.connect(
        ctx.peer,
      )
    await ctx.alice.transport.reconnect()

    const out = await ctx.alice.secure.send(
      ctx.peer,
      'fault/reconnect',
      {
        after: true,
      },
      {
        autoConnect: false,
      },
    )
    const after =
      ctx.alice.secure.status(ctx.peer)

    expect(out.after).to.equal(true)
    expect(after.sessionId).to.equal(
      connected.sessionId,
    )

    await stop(ctx)
  })
  it('exhausted transport failure advances ratchet once', async () => {
    const ctx = await makePair('exhaust')
    ctx.bob.secure.route(
      'fault/exhaust',
      async data => data,
    )
    await ctx.alice.secure.connect(ctx.peer)

    const counts = countEvents(ctx.alice)
    ctx.alice.transport.channel.plan = [
      'drop',
      'drop',
      'drop',
      'drop',
    ]

    let err = null
    try {
      await ctx.alice.secure.send(
        ctx.peer,
        'fault/exhaust',
        {
          lost: true,
        },
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(counts.encrypt).to.equal(1)
    expect(counts.decrypt).to.equal(0)

    await stop(ctx)
  })
  it('next message after exhausted send uses advanced state', async () => {
    const ctx = await makePair('exhaust-next')
    ctx.bob.secure.route(
      'fault/next',
      async data => data,
    )
    await ctx.alice.secure.connect(ctx.peer)

    ctx.alice.transport.channel.plan = [
      'drop',
      'drop',
      'drop',
      'drop',
    ]
    try {
      await ctx.alice.secure.send(
        ctx.peer,
        'fault/next',
        {
          lost: true,
        },
      )
    } catch (err) {}

    ctx.alice.transport.channel.plan = []
    const out = await ctx.alice.secure.send(
      ctx.peer,
      'fault/next',
      {
        recovered: true,
      },
    )

    expect(out.recovered).to.equal(true)

    await stop(ctx)
  })
})
