// test/unit/secure/persistent-ratchet.test.js

const { expect } = require('chai')
const MemStorage = require(
  '../../../lib/storage/mem-storage'
)
const {
  utf8ToBytes,
  bytesToText,
} = require('../../../lib/bytes')
const RatchetStateStore = require(
  '../../../lib/secure/ratchet-state-store'
)
const PersistentRatchet = require(
  '../../../lib/secure/persistent-ratchet'
)
const {
  seed,
  generator,
  makePair,
} = require('../../fakes/secure/ratchet-fixture')

function text(value) {
  return utf8ToBytes(value)
}

function read(value) {
  return bytesToText(value)
}

class FaultStore {
  constructor(base) {
    this.base = base
    this.mode = null
    this.puts = 0
  }
  async get(key) {
    return this.base.get(key)
  }
  async put(key, value) {
    this.puts += 1
    if (this.mode === 'before')
      throw new Error('put failed before write')

    await this.base.put(key, value)

    if (this.mode === 'after')
      throw new Error('put failed after write')

    return value
  }
  async del(key) {
    return this.base.del(key)
  }
}

function stateStore(name, opts = {}) {
  const base = opts.base ||
    new MemStorage({
      name,
      data: opts.data || new Map(),
    })
  const store = opts.fault
    ? new FaultStore(base)
    : base
  const owner = new RatchetStateStore({
    store,
    storageKey:
      opts.storageKey ||
      seed(`${name}-storage-key`),
  })
  return {
    base,
    store,
    owner,
  }
}

async function persistentPair(opts = {}) {
  const pair = makePair(opts)
  const aliceStore = stateStore(
    'alice-ratchet',
    {
      fault: opts.aliceFault,
    },
  )
  const bobStore = stateStore(
    'bob-ratchet',
    {
      fault: opts.bobFault,
    },
  )
  const aliceHooks = opts.aliceHooks || {}
  const bobHooks = opts.bobHooks || {}

  const alice = await PersistentRatchet.create({
    ratchet: pair.alice,
    stateStore: aliceStore.owner,
    hooks: aliceHooks,
  })
  const bob = await PersistentRatchet.create({
    ratchet: pair.bob,
    stateStore: bobStore.owner,
    hooks: bobHooks,
  })

  return {
    ...pair,
    alice,
    bob,
    aliceStore,
    bobStore,
  }
}

async function reopen(owner, sessionId, prefix, hooks = {}) {
  return PersistentRatchet.open({
    stateStore: owner,
    sessionId,
    generateKeyPair:
      generator(prefix),
    hooks,
  })
}

async function expectReject(promise, pattern) {
  let err = null
  try {
    await promise
  } catch (cause) {
    err = cause
  }
  expect(err).to.be.an('error')
  expect(err.message).to.match(pattern)
  return err
}

describe('secure / persistent Double Ratchet', () => {
  it('persists the initial state before returning the wrapper', async () => {
    const pair = makePair()
    const storage = stateStore('initial')

    const wrapped = await PersistentRatchet.create({
      ratchet: pair.alice,
      stateStore: storage.owner,
    })
    const loaded = await storage.owner.load(
      pair.sessionId,
      {
        generateKeyPair:
          generator('persist-alice'),
      },
    )

    expect(loaded.publicState()).to.deep.equal(
      wrapped.publicState(),
    )
  })
  it('persists send state before ciphertext is returned', async () => {
    let persistedNs = null
    const pair = makePair()
    const storage = stateStore('send-order')
    const wrapped = await PersistentRatchet.create({
      ratchet: pair.alice,
      stateStore: storage.owner,
      hooks: {
        async afterPersist() {
          const loaded = await storage.owner.load(
            pair.sessionId,
            {
              generateKeyPair:
                generator('persist-alice'),
            },
          )
          persistedNs = loaded.publicState().ns
          loaded.close()
        },
      },
    })

    const message = await wrapped.encrypt(
      text('hello'),
    )

    expect(message.header.n).to.equal(0)
    expect(persistedNs).to.equal(1)
  })
  it('persists receive state before plaintext is returned', async () => {
    let persistedNr = null
    const pair = makePair()
    const bobStorage = stateStore('receive-order')
    const bob = await PersistentRatchet.create({
      ratchet: pair.bob,
      stateStore: bobStorage.owner,
      hooks: {
        async afterPersist() {
          const loaded = await bobStorage.owner.load(
            pair.sessionId,
            {
              generateKeyPair:
                generator('persist-bob'),
            },
          )
          persistedNr = loaded.publicState().nr
          loaded.close()
        },
      },
    })
    const message = pair.alice.encrypt(
      text('hello'),
    )

    expect(
      read(await bob.decrypt(message)),
    ).to.equal('hello')
    expect(persistedNr).to.equal(1)
  })
  it('continues normally after both sides reopen', async () => {
    const ctx = await persistentPair()
    const a0 = await ctx.alice.encrypt(
      text('a0'),
    )
    expect(
      read(await ctx.bob.decrypt(a0)),
    ).to.equal('a0')

    const b0 = await ctx.bob.encrypt(
      text('b0'),
    )
    expect(
      read(await ctx.alice.decrypt(b0)),
    ).to.equal('b0')

    ctx.alice.close()
    ctx.bob.close()

    const alice = await reopen(
      ctx.aliceStore.owner,
      ctx.sessionId,
      'persist-alice',
    )
    const bob = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )

    const a1 = await alice.encrypt(text('a1'))
    expect(read(await bob.decrypt(a1))).to.equal(
      'a1',
    )
    const b1 = await bob.encrypt(text('b1'))
    expect(read(await alice.decrypt(b1))).to.equal(
      'b1',
    )
  })
  it('can retry safely after failure before persistence starts', async () => {
    let fail = true
    const ctx = await persistentPair({
      aliceHooks: {
        beforePersist() {
          if (fail)
            throw new Error('simulated pre-write crash')
        },
      },
    })

    await expectReject(
      ctx.alice.encrypt(text('first')),
      /pre-write crash/i,
    )
    expect(ctx.alice.status().open).to.equal(true)
    expect(ctx.alice.publicState().ns).to.equal(0)

    fail = false
    const message = await ctx.alice.encrypt(
      text('first'),
    )
    expect(message.header.n).to.equal(0)
  })
  it('fails closed when persistence fails before writing', async () => {
    const ctx = await persistentPair({
      aliceFault: true,
    })
    ctx.aliceStore.store.mode = 'before'

    await expectReject(
      ctx.alice.encrypt(text('first')),
      /reopen required/i,
    )
    expect(
      ctx.alice.status().reopenRequired,
    ).to.equal(true)

    ctx.aliceStore.store.mode = null
    const reopened = await reopen(
      ctx.aliceStore.owner,
      ctx.sessionId,
      'persist-alice',
    )
    const message = await reopened.encrypt(
      text('retry'),
    )
    expect(message.header.n).to.equal(0)
  })
  it('recovers when a write commits and then reports failure', async () => {
    const ctx = await persistentPair({
      aliceFault: true,
    })
    ctx.aliceStore.store.mode = 'after'

    await expectReject(
      ctx.alice.encrypt(text('lost-return')),
      /reopen required/i,
    )

    ctx.aliceStore.store.mode = null
    const reopened = await reopen(
      ctx.aliceStore.owner,
      ctx.sessionId,
      'persist-alice',
    )

    expect(reopened.publicState().ns).to.equal(1)
    const next = await reopened.encrypt(
      text('next'),
    )
    expect(next.header.n).to.equal(1)
  })
  it('recovers after a crash immediately after send persistence', async () => {
    let crash = true
    const ctx = await persistentPair({
      aliceHooks: {
        afterPersist() {
          if (crash)
            throw new Error('simulated post-write crash')
        },
      },
    })

    await expectReject(
      ctx.alice.encrypt(text('lost-return')),
      /post-write crash/i,
    )
    expect(
      ctx.alice.status().reopenRequired,
    ).to.equal(true)

    crash = false
    const reopened = await reopen(
      ctx.aliceStore.owner,
      ctx.sessionId,
      'persist-alice',
    )

    expect(reopened.publicState().ns).to.equal(1)
    expect(
      (await reopened.encrypt(text('next'))).header.n,
    ).to.equal(1)
  })
  it('does not persist an authentication failure', async () => {
    const ctx = await persistentPair({
      bobFault: true,
    })
    const beforePuts = ctx.bobStore.store.puts
    const message = await ctx.alice.encrypt(
      text('safe'),
    )
    message.ciphertext =
      new Uint8Array(message.ciphertext)
    message.ciphertext[0] ^= 1

    await expectReject(
      ctx.bob.decrypt(message),
      /authentication/i,
    )

    expect(ctx.bobStore.store.puts).to.equal(
      beforePuts,
    )
    expect(ctx.bob.status().open).to.equal(true)
  })
  it('can retry receive after failure before persistence', async () => {
    let fail = true
    const ctx = await persistentPair({
      bobHooks: {
        beforePersist() {
          if (fail)
            throw new Error('receive pre-write crash')
        },
      },
    })
    const message = await ctx.alice.encrypt(
      text('safe'),
    )

    await expectReject(
      ctx.bob.decrypt(message),
      /pre-write crash/i,
    )
    expect(ctx.bob.publicState().nr).to.equal(0)

    fail = false
    expect(
      read(await ctx.bob.decrypt(message)),
    ).to.equal('safe')
  })
  it('fails closed on ambiguous receive persistence', async () => {
    const ctx = await persistentPair({
      bobFault: true,
    })
    const message = await ctx.alice.encrypt(
      text('safe'),
    )
    ctx.bobStore.store.mode = 'after'

    await expectReject(
      ctx.bob.decrypt(message),
      /reopen required/i,
    )
    expect(
      ctx.bob.status().reopenRequired,
    ).to.equal(true)

    ctx.bobStore.store.mode = null
    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )

    await expectReject(
      reopened.decrypt(message),
      /replay/i,
    )
  })
  it('recovers after a crash immediately after receive persistence', async () => {
    let crash = true
    const ctx = await persistentPair({
      bobHooks: {
        afterPersist() {
          if (crash)
            throw new Error('receive post-write crash')
        },
      },
    })
    const message = await ctx.alice.encrypt(
      text('safe'),
    )

    await expectReject(
      ctx.bob.decrypt(message),
      /post-write crash/i,
    )

    crash = false
    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )
    await expectReject(
      reopened.decrypt(message),
      /replay/i,
    )
  })
  it('persists skipped keys across restart', async () => {
    const ctx = await persistentPair()
    const messages = []
    for (let i = 0; i < 3; i++) {
      messages.push(
        await ctx.alice.encrypt(
          text(`m-${i}`),
        ),
      )
    }

    expect(
      read(await ctx.bob.decrypt(messages[2])),
    ).to.equal('m-2')
    expect(ctx.bob.publicState().skipped).to.equal(2)

    ctx.bob.close()
    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )

    expect(reopened.publicState().skipped).to.equal(2)
    expect(
      read(await reopened.decrypt(messages[0])),
    ).to.equal('m-0')
    expect(
      read(await reopened.decrypt(messages[1])),
    ).to.equal('m-1')
  })
  it('durably removes a consumed skipped key', async () => {
    const ctx = await persistentPair()
    const zero = await ctx.alice.encrypt(
      text('zero'),
    )
    const one = await ctx.alice.encrypt(
      text('one'),
    )

    await ctx.bob.decrypt(one)
    await ctx.bob.decrypt(zero)
    ctx.bob.close()

    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )
    await expectReject(
      reopened.decrypt(zero),
      /replay/i,
    )
  })
  it('durably expires old skipped keys by receive events', async () => {
    const ctx = await persistentPair({
      skippedRetention: 2,
    })
    const messages = []
    for (let i = 0; i < 4; i++) {
      messages.push(
        await ctx.alice.encrypt(
          text(`m-${i}`),
        ),
      )
    }

    await ctx.bob.decrypt(messages[2])
    await ctx.bob.decrypt(messages[3])
    expect(ctx.bob.publicState().skipped).to.equal(0)

    ctx.bob.close()
    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )

    expect(reopened.publicState().skipped).to.equal(0)
    await expectReject(
      reopened.decrypt(messages[0]),
      /replay/i,
    )
  })
  it('durably rejects a replay after restart', async () => {
    const ctx = await persistentPair()
    const message = await ctx.alice.encrypt(
      text('once'),
    )
    await ctx.bob.decrypt(message)
    ctx.bob.close()

    const reopened = await reopen(
      ctx.bobStore.owner,
      ctx.sessionId,
      'persist-bob',
    )

    await expectReject(
      reopened.decrypt(message),
      /replay/i,
    )
  })
  it('reports only non-secret wrapper status', async () => {
    const ctx = await persistentPair()
    const status = ctx.alice.status()
    const json = JSON.stringify(status)

    expect(status.open).to.equal(true)
    expect(json).to.not.match(
      /rootKey|chainKey|messageKey|privateKey/i,
    )
  })
  it('requires an existing record on open', async () => {
    const storage = stateStore('missing-open')

    await expectReject(
      PersistentRatchet.open({
        stateStore: storage.owner,
        sessionId: seed('missing'),
        generateKeyPair:
          generator('missing'),
      }),
      /state not found/i,
    )
  })
  it('refuses work after close', async () => {
    const ctx = await persistentPair()

    expect(ctx.alice.close()).to.equal(true)
    await expectReject(
      ctx.alice.encrypt(text('closed')),
      /closed/i,
    )
  })
})
