// test/integration/secure-ratchet-levelplane.test.js

const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const os = require('os')
const LevelStorage = require(
  '../../lib/storage/level-storage'
)
const {
  utf8ToBytes,
  bytesToText,
} = require('../../lib/bytes')
const RatchetStateStore = require(
  '../../lib/secure/ratchet-state-store'
)
const PersistentRatchet = require(
  '../../lib/secure/persistent-ratchet'
)
const {
  seed,
  generator,
  makePair,
} = require('../fakes/secure/ratchet-fixture')

function text(value) {
  return utf8ToBytes(value)
}

function read(value) {
  return bytesToText(value)
}

describe('secure ratchet persistence / Levelplane', () => {
  let dir
  let storage

  beforeEach(async () => {
    dir = await fs.promises.mkdtemp(
      path.join(
        os.tmpdir(),
        'newk-ratchet-',
      ),
    )
  })
  afterEach(async () => {
    if (storage) {
      try {
        await storage.stop()
      } catch (err) {}
      storage = null
    }
    await fs.promises.rm(
      dir,
      {
        recursive: true,
        force: true,
      },
    )
  })

  async function openStorage() {
    storage = await new LevelStorage({
      dbName: 'ratchet',
      prefix: dir,
    }).init()
    return storage
  }

  function stateStore(store, side) {
    return new RatchetStateStore({
      store: store.sub(
        `secure:${side}`,
      ),
      storageKey:
        seed(`${side}-level-storage-key`),
    })
  }

  it('reopens encrypted ratchet state from disk', async () => {
    const pair = makePair()
    let db = await openStorage()
    let owner = stateStore(db, 'alice')

    const wrapped = await PersistentRatchet.create({
      ratchet: pair.alice,
      stateStore: owner,
    })
    await wrapped.encrypt(text('one'))
    wrapped.close()

    await db.stop()
    storage = null

    db = await openStorage()
    owner = stateStore(db, 'alice')
    const reopened = await PersistentRatchet.open({
      stateStore: owner,
      sessionId: pair.sessionId,
      generateKeyPair:
        generator('persist-alice'),
    })

    expect(reopened.publicState().ns).to.equal(1)
    expect(
      (await reopened.encrypt(text('two'))).header.n,
    ).to.equal(1)
  })
  it('keeps secret fields out of the raw Levelplane value', async () => {
    const pair = makePair()
    const db = await openStorage()
    const owner = stateStore(db, 'alice')

    await owner.save(pair.alice)
    const raw = await db
      .sub('secure:alice')
      .get(owner.keyOf(pair.sessionId))
    const json = JSON.stringify(raw)

    expect(json).to.not.match(
      /rootKey|privateKey|chainKey|messageKey|plaintext/i,
    )
    expect(raw.alg).to.equal(
      'xsalsa20-poly1305',
    )
  })
  it('persists skipped keys and consumes them after reopen', async () => {
    const pair = makePair()
    let db = await openStorage()
    const aliceOwner = stateStore(db, 'alice')
    let bobOwner = stateStore(db, 'bob')

    const alice = await PersistentRatchet.create({
      ratchet: pair.alice,
      stateStore: aliceOwner,
    })
    let bob = await PersistentRatchet.create({
      ratchet: pair.bob,
      stateStore: bobOwner,
    })

    const zero = await alice.encrypt(text('zero'))
    const one = await alice.encrypt(text('one'))
    expect(read(await bob.decrypt(one))).to.equal(
      'one',
    )
    expect(bob.publicState().skipped).to.equal(1)
    bob.close()

    await db.stop()
    storage = null

    db = await openStorage()
    bobOwner = stateStore(db, 'bob')
    bob = await PersistentRatchet.open({
      stateStore: bobOwner,
      sessionId: pair.sessionId,
      generateKeyPair:
        generator('persist-bob'),
    })

    expect(bob.publicState().skipped).to.equal(1)
    expect(read(await bob.decrypt(zero))).to.equal(
      'zero',
    )
    expect(bob.publicState().skipped).to.equal(0)
  })
  it('fails closed on a corrupted persisted record', async () => {
    const pair = makePair()
    const db = await openStorage()
    const owner = stateStore(db, 'alice')

    await owner.save(pair.alice)
    const bucket = db.sub('secure:alice')
    const key = owner.keyOf(pair.sessionId)
    const raw = await bucket.get(key)
    raw.data = raw.data.slice(0, -4) + 'AAAA'
    await bucket.put(key, raw)

    let err = null
    try {
      await owner.load(pair.sessionId)
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /authentication failed/i,
    )
  })
})
