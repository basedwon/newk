// test/unit/group/state-store.test.js

const { expect } = require('chai')
const MemStorage = require(
  '../../../lib/storage/mem-storage'
)
const {
  utf8ToBytes,
  bytesToText,
} = require('../../../lib/bytes')
const crypto = require(
  '../../../lib/secure/crypto'
)
const GroupStateStore = require(
  '../../../lib/group/state-store'
)

function key(value) {
  return crypto.hash(
    utf8ToBytes(value),
  )
}

function makeStore(opts = {}) {
  const storage =
    opts.storage ||
    new MemStorage({
      data: opts.data || new Map(),
    })
  const stateStore =
    new GroupStateStore({
      store: storage,
      storageKey:
        opts.storageKey ||
        key('group-state-key'),
      randomBytes:
        opts.randomBytes,
    })
  return {
    storage,
    stateStore,
  }
}

async function reject(promise, pattern) {
  let err = null
  try {
    await promise
  } catch (cause) {
    err = cause
  }
  expect(err).to.be.an('error')
  expect(err.message).to.match(pattern)
}

describe('group / encrypted MLS state store', () => {
  it('round-trips encrypted bytes', async () => {
    const { stateStore } = makeStore()

    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('secret-state'),
    )
    expect(
      bytesToText(
        await stateStore.load(
          'state',
          'room',
        ),
      ),
    ).to.equal('secret-state')
  })
  it('stores only a versioned encrypted envelope', async () => {
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('classified'),
    )
    const raw = await storage.get(
      stateStore.keyOf(
        'state',
        'room',
      ),
    )

    expect(raw).to.have.keys(
      'v',
      'alg',
      'nonce',
      'data',
    )
    expect(raw.alg).to.equal(
      'xsalsa20-poly1305',
    )
    expect(JSON.stringify(raw)).to.not.include(
      'classified',
    )
  })
  it('separates record scope and id in key derivation', async () => {
    const nonce =
      new Uint8Array(24).fill(4)
    const { stateStore } = makeStore({
      randomBytes: () => nonce,
    })
    const bytes = utf8ToBytes('same')

    const a = stateStore.seal(
      'state',
      'a',
      bytes,
    )
    const b = stateStore.seal(
      'state',
      'b',
      bytes,
    )
    const c = stateStore.seal(
      'package',
      'a',
      bytes,
    )

    expect(a.data).to.not.equal(b.data)
    expect(a.data).to.not.equal(c.data)
  })
  it('uses fresh nonces for normal saves', async () => {
    const {
      storage,
      stateStore,
    } = makeStore()

    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('one'),
    )
    const first = await storage.get(
      stateStore.keyOf(
        'state',
        'room',
      ),
    )
    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('one'),
    )
    const second = await storage.get(
      stateStore.keyOf(
        'state',
        'room',
      ),
    )

    expect(second.nonce).to.not.equal(
      first.nonce,
    )
  })
  it('rejects the wrong storage key', async () => {
    const data = new Map()
    const first = makeStore({
      data,
      storageKey: key('first'),
    })
    await first.stateStore.save(
      'state',
      'room',
      utf8ToBytes('secret'),
    )
    const second = makeStore({
      data,
      storageKey: key('second'),
    })

    await reject(
      second.stateStore.load(
        'state',
        'room',
      ),
      /authentication failed/i,
    )
  })
  it('rejects ciphertext corruption', async () => {
    const {
      storage,
      stateStore,
    } = makeStore()
    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('secret'),
    )
    const keyName =
      stateStore.keyOf(
        'state',
        'room',
      )
    const raw = await storage.get(
      keyName,
    )
    const bytes =
      require('../../../lib/bytes')
        .base64ToBytes(raw.data)
    bytes[0] ^= 1
    raw.data =
      require('../../../lib/bytes')
        .bytesToBase64(bytes)
    await storage.put(keyName, raw)

    await reject(
      stateStore.load(
        'state',
        'room',
      ),
      /authentication failed/i,
    )
  })
  it('rejects unsupported envelope versions', async () => {
    const {
      storage,
      stateStore,
    } = makeStore()
    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('secret'),
    )
    const keyName =
      stateStore.keyOf(
        'state',
        'room',
      )
    const raw = await storage.get(
      keyName,
    )
    raw.v = 2
    await storage.put(keyName, raw)

    await reject(
      stateStore.load(
        'state',
        'room',
      ),
      /unsupported/i,
    )
  })
  it('returns null for a missing record', async () => {
    const { stateStore } = makeStore()

    expect(
      await stateStore.load(
        'state',
        'missing',
      ),
    ).to.equal(null)
  })
  it('removes an encrypted record', async () => {
    const { stateStore } = makeStore()
    await stateStore.save(
      'state',
      'room',
      utf8ToBytes('secret'),
    )

    expect(
      await stateStore.remove(
        'state',
        'room',
      ),
    ).to.equal(true)
    expect(
      await stateStore.load(
        'state',
        'room',
      ),
    ).to.equal(null)
  })
  it('hides the storage key from enumeration', () => {
    const { stateStore } = makeStore()

    expect(
      Object.keys(stateStore),
    ).to.not.include('_key')
    expect(
      JSON.stringify(stateStore),
    ).to.not.match(/storageKey/i)
  })
  it('wipes its storage key on close', () => {
    const { stateStore } = makeStore()
    const ref = stateStore._key

    expect(stateStore.close()).to.equal(true)
    expect([...ref]).to.deep.equal(
      new Array(32).fill(0),
    )
  })
  it('refuses work after close', async () => {
    const { stateStore } = makeStore()
    stateStore.close()

    await reject(
      stateStore.save(
        'state',
        'room',
        utf8ToBytes('secret'),
      ),
      /closed/i,
    )
  })
})
