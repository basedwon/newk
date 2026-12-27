// test/unit/secure/ratchet-state-store.test.js

const { expect } = require('chai')
const nacl = require('tweetnacl')
const MemStorage = require(
  '../../../lib/storage/mem-storage'
)
const {
  bytesToBase64,
  base64ToBytes,
} = require('../../../lib/bytes')
const RatchetStateStore = require(
  '../../../lib/secure/ratchet-state-store'
)
const {
  seed,
  generator,
  makePair,
} = require('../../fakes/secure/ratchet-fixture')

function makeStore(opts = {}) {
  const storage = opts.storage ||
    new MemStorage({
      data: opts.data || new Map(),
      name: opts.name || 'ratchets',
    })
  const storageKey =
    opts.storageKey ||
    seed('ratchet-storage-key')

  return {
    storage,
    stateStore: new RatchetStateStore({
      store: storage,
      storageKey,
      randomBytes:
        opts.randomBytes,
    }),
  }
}

function mutateBase64(value, index = 0) {
  const bytes = base64ToBytes(value)
  bytes[index] ^= 1
  return bytesToBase64(bytes)
}

describe('secure / ratchet state store', () => {
  it('matches an upstream TweetNaCl secretbox vector', () => {
    // tweetnacl-js test/data/secretbox.random.js,
    // generated against Go nacl/secretbox.
    const key = base64ToBytes(
      'givKPH4F/eDcIEUZcws1+BIWqcnx35Ul4qkA7Ilxj1c=',
    )
    const nonce = base64ToBytes(
      'crkCCNKADjatFscwlBoDjXw62dhwMNMp',
    )
    const box = nacl.secretbox(
      new Uint8Array(0),
      nonce,
      key,
    )

    expect(bytesToBase64(box)).to.equal(
      'ebNFUe0iT6F8tkYMy5Cg2Q==',
    )
  })
  it('round-trips an encrypted ratchet record', async () => {
    const { alice } = makePair()
    const {
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const restored = await stateStore.load(
      alice.sessionId,
      {
        generateKeyPair:
          generator('persist-alice'),
      },
    )

    expect(restored.publicState()).to.deep.equal(
      alice.publicState(),
    )
  })
  it('stores only an encrypted versioned envelope', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const raw = await storage.get(
      stateStore.keyOf(alice.sessionId),
    )

    expect(raw).to.have.keys(
      'v',
      'alg',
      'nonce',
      'data',
    )
    expect(raw.v).to.equal(1)
    expect(raw.alg).to.equal(
      'xsalsa20-poly1305',
    )

    const json = JSON.stringify(raw)
    expect(json).to.not.match(
      /rootKey|privateKey|chainKey|messageKey|plaintext/i,
    )
  })
  it('does not enumerate the storage master key', () => {
    const {
      stateStore,
    } = makeStore()

    expect(
      Object.keys(stateStore),
    ).to.not.include('_storageKey')
    expect(
      JSON.stringify(stateStore),
    ).to.not.match(/storageKey/i)
  })
  it('uses a fresh nonce for each save', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const key = stateStore.keyOf(
      alice.sessionId,
    )
    const first = await storage.get(key)

    await stateStore.save(alice)
    const second = await storage.get(key)

    expect(second.nonce).to.not.equal(
      first.nonce,
    )
  })
  it('accepts injected entropy for deterministic tests', () => {
    const { alice } = makePair()
    const nonce = new Uint8Array(24).fill(7)
    const {
      stateStore,
    } = makeStore({
      randomBytes: () => nonce,
    })
    const record = alice.exportSecretState()

    try {
      const a = stateStore.seal(record)
      const b = stateStore.seal(record)
      expect(a).to.deep.equal(b)
    } finally {
      alice.constructor.wipeSecretState(record)
    }
  })
  it('rejects the wrong storage key', async () => {
    const { alice } = makePair()
    const data = new Map()
    const first = makeStore({
      data,
      storageKey:
        seed('storage-key-a'),
    })

    await first.stateStore.save(alice)

    const second = makeStore({
      data,
      storageKey:
        seed('storage-key-b'),
    })

    let err = null
    try {
      await second.stateStore.load(
        alice.sessionId,
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal(
      'Ratchet state authentication failed',
    )
  })
  it('rejects one-byte ciphertext corruption', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const key = stateStore.keyOf(
      alice.sessionId,
    )
    const raw = await storage.get(key)
    raw.data = mutateBase64(raw.data)
    await storage.put(key, raw)

    let err = null
    try {
      await stateStore.load(
        alice.sessionId,
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal(
      'Ratchet state authentication failed',
    )
  })
  it('rejects one-byte nonce corruption', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const key = stateStore.keyOf(
      alice.sessionId,
    )
    const raw = await storage.get(key)
    raw.nonce = mutateBase64(raw.nonce)
    await storage.put(key, raw)

    await expectReject(
      stateStore.load(alice.sessionId),
      /authentication failed/i,
    )
  })
  it('rejects an unsupported envelope version', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const key = stateStore.keyOf(
      alice.sessionId,
    )
    const raw = await storage.get(key)
    raw.v = 2
    await storage.put(key, raw)

    await expectReject(
      stateStore.load(alice.sessionId),
      /unsupported ratchet storage envelope/i,
    )
  })
  it('rejects an unsupported envelope algorithm', async () => {
    const { alice } = makePair()
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    const key = stateStore.keyOf(
      alice.sessionId,
    )
    const raw = await storage.get(key)
    raw.alg = 'other'
    await storage.put(key, raw)

    await expectReject(
      stateStore.load(alice.sessionId),
      /unsupported ratchet storage envelope/i,
    )
  })
  it('returns null for a missing session', async () => {
    const {
      stateStore,
    } = makeStore()

    expect(
      await stateStore.load(
        seed('missing-session'),
      ),
    ).to.equal(null)
  })
  it('isolates multiple sessions in one store', async () => {
    const first = makePair({
      session: 'session-a',
    })
    const second = makePair({
      session: 'session-b',
      root: 'root-b',
    })
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(first.alice)
    await stateStore.save(second.alice)

    expect(
      (await storage.list()).length,
    ).to.equal(2)

    const a = await stateStore.load(
      first.sessionId,
      {
        generateKeyPair:
          generator('persist-alice'),
      },
    )
    const b = await stateStore.load(
      second.sessionId,
      {
        generateKeyPair:
          generator('persist-alice'),
      },
    )

    expect(a.publicState().sessionId).to.not.equal(
      b.publicState().sessionId,
    )
  })
  it('removes a persisted session explicitly', async () => {
    const { alice } = makePair()
    const {
      stateStore,
    } = makeStore()

    await stateStore.save(alice)
    expect(
      await stateStore.remove(
        alice.sessionId,
      ),
    ).to.equal(true)
    expect(
      await stateStore.load(
        alice.sessionId,
      ),
    ).to.equal(null)
  })
  it('wipes its owned storage key on close and refuses work', async () => {
    const { alice } = makePair()
    const {
      stateStore,
    } = makeStore()

    const keyRef = stateStore._storageKey
    expect(stateStore.close()).to.equal(true)
    expect([...keyRef]).to.deep.equal(
      new Array(32).fill(0),
    )

    await expectReject(
      stateStore.save(alice),
      /closed/i,
    )
  })
})

async function expectReject(promise, pattern) {
  let err = null
  try {
    await promise
  } catch (cause) {
    err = cause
  }
  expect(err).to.be.an('error')
  expect(err.message).to.match(pattern)
}
