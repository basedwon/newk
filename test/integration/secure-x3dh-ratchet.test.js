// test/integration/secure-x3dh-ratchet.test.js

const { expect } = require('chai')
const Identity = require('../../lib/core/identity')
const {
  utf8ToBytes,
  bytesToText,
  bytesToHex,
} = require('../../lib/bytes')
const crypto = require('../../lib/secure/crypto')
const {
  X3DHIdentity,
  makeInitial,
  respond,
} = require('../../lib/secure/x3dh')
const DoubleRatchet = require(
  '../../lib/secure/double-ratchet'
)

function seed(value) {
  return crypto.hash(
    utf8ToBytes(value),
  )
}

async function identity(id) {
  return new Identity({
    id,
    seed: bytesToHex(
      seed(`${id}-sovereign`),
    ),
  }).init()
}

function generator(prefix) {
  let index = 0
  return () => {
    const pair = crypto.curveKeyPair(
      seed(`${prefix}-${index}`),
    )
    index += 1
    return pair
  }
}

async function makePair(opts = {}) {
  const aliceIdentity = await identity('alice')
  const bobIdentity = await identity('bob')
  const aliceX = new X3DHIdentity(
    aliceIdentity,
    {
      identitySeed: seed('alice-x3dh-ik'),
      signedPrekeySeed:
        seed('alice-x3dh-spk'),
      signedPrekeyExpiresAt: 2000000000,
    },
  )
  const bobOpts = {
    identitySeed: seed('bob-x3dh-ik'),
    signedPrekeySeed:
      seed('bob-x3dh-spk'),
    signedPrekeyExpiresAt: 2000000000,
  }
  if (opts.oneTime !== false) {
    bobOpts.oneTimePrekeys = [
      {
        id: 9,
        seed: seed('bob-x3dh-otk'),
      },
    ]
  }
  const bobX = new X3DHIdentity(
    bobIdentity,
    bobOpts,
  )
  const started = makeInitial(
    aliceX,
    bobX.getBundle(),
    {
      now: 1700000000,
      ephemeralSeed:
        seed('alice-x3dh-eph'),
      remoteSovereignPublicKey:
        crypto.identityPublicKey(
          bobIdentity,
        ),
    },
  )
  const accepted = respond(
    bobX,
    started.initial,
    {
      remoteSovereignPublicKey:
        crypto.identityPublicKey(
          aliceIdentity,
        ),
    },
  )

  const alice = DoubleRatchet.initAlice({
    rootKey: started.secret.rootKey,
    remoteRatchetPublic:
      started.secret.remoteRatchetPublic,
    sessionId: started.sessionId,
    associatedData: started.associatedData,
    generateKeyPair:
      generator('alice-double'),
  })
  const bob = DoubleRatchet.initBob({
    rootKey: accepted.secret.rootKey,
    localRatchetKeyPair:
      accepted.secret.localRatchetKeyPair,
    sessionId: accepted.sessionId,
    associatedData: accepted.associatedData,
    generateKeyPair:
      generator('bob-double'),
  })

  return {
    alice,
    bob,
    started,
    accepted,
  }
}

describe('secure X3DH -> Double Ratchet', () => {
  it('boots X3DH and immediately encrypts the first message', async () => {
    const { alice, bob } = await makePair()
    const encrypted = alice.encrypt(
      utf8ToBytes('first secure message'),
    )

    expect(
      bytesToText(
        bob.decrypt(encrypted),
      ),
    ).to.equal('first secure message')
  })
  it('continues bidirectionally after the bootstrap', async () => {
    const { alice, bob } = await makePair()

    for (let i = 0; i < 8; i++) {
      const a = alice.encrypt(
        utf8ToBytes(`alice-${i}`),
      )
      expect(
        bytesToText(bob.decrypt(a)),
      ).to.equal(`alice-${i}`)

      const b = bob.encrypt(
        utf8ToBytes(`bob-${i}`),
      )
      expect(
        bytesToText(alice.decrypt(b)),
      ).to.equal(`bob-${i}`)
    }
  })
  it('works without an optional one-time prekey', async () => {
    const { alice, bob } = await makePair({
      oneTime: false,
    })

    expect(
      bytesToText(
        bob.decrypt(
          alice.encrypt(
            utf8ToBytes('three-DH path'),
          ),
        ),
      ),
    ).to.equal('three-DH path')
  })
  it('binds the ratchet to the X3DH session id', async () => {
    const { alice, bob } = await makePair()
    const message = alice.encrypt(
      utf8ToBytes('bound'),
    )
    message.header.sessionId =
      new Uint8Array(
        message.header.sessionId,
      )
    message.header.sessionId[0] ^= 1

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/session mismatch/i)
  })
  it('binds ciphertext to the X3DH associated data', async () => {
    const {
      alice,
      accepted,
    } = await makePair()
    const wrongBob = DoubleRatchet.initBob({
      rootKey: accepted.secret.rootKey,
      localRatchetKeyPair:
        accepted.secret.localRatchetKeyPair,
      sessionId: accepted.sessionId,
      associatedData:
        utf8ToBytes('wrong transcript'),
      generateKeyPair:
        generator('wrong-bob'),
    })
    const message = alice.encrypt(
      utf8ToBytes('bound'),
    )

    expect(() => {
      wrongBob.decrypt(message)
    }).to.throw(/authentication/i)
  })
  it('does not expose the X3DH root through ratchet public state', async () => {
    const {
      alice,
      started,
    } = await makePair()
    const state = alice.publicState()
    const rootHex = bytesToHex(
      started.secret.rootKey,
    )

    expect(JSON.stringify(state)).to.not.include(
      rootHex,
    )
    expect(state).to.not.have.property(
      'rootKey',
    )
  })
})
