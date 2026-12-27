// test/unit/secure/x3dh.test.js

const { expect } = require('chai')
const Identity = require('../../../lib/core/identity')
const {
  utf8ToBytes,
  bytesToHex,
} = require('../../../lib/bytes')
const crypto = require('../../../lib/secure/crypto')
const protocol = require('../../../lib/secure/protocol')
const {
  X3DHIdentity,
  verifyBundle,
  makeInitial,
  respond,
} = require('../../../lib/secure/x3dh')

function seed(value) {
  return crypto.hash(
    utf8ToBytes(value),
  )
}

async function sovereign(id) {
  return new Identity({
    id,
    seed: bytesToHex(seed(`${id}-sovereign`)),
  }).init()
}

async function makeOwners() {
  const aliceIdentity = await sovereign('alice')
  const bobIdentity = await sovereign('bob')
  const alice = new X3DHIdentity(
    aliceIdentity,
    {
      identitySeed: seed('alice-x3dh-ik'),
      signedPrekeySeed:
        seed('alice-x3dh-spk'),
      signedPrekeyExpiresAt: 2000000000,
    },
  )
  const bob = new X3DHIdentity(
    bobIdentity,
    {
      identitySeed: seed('bob-x3dh-ik'),
      signedPrekeySeed:
        seed('bob-x3dh-spk'),
      signedPrekeyExpiresAt: 2000000000,
      oneTimePrekeys: [
        {
          id: 7,
          seed: seed('bob-x3dh-otk'),
        },
      ],
    },
  )
  return {
    aliceIdentity,
    bobIdentity,
    alice,
    bob,
  }
}

describe('secure / X3DH bootstrap', () => {
  it('matches the pinned X25519 + HKDF transcript vector', async () => {
    const {
      aliceIdentity,
      bobIdentity,
      alice,
      bob,
    } = await makeOwners()
    const bundle = bob.getBundle()
    const started = makeInitial(
      alice,
      bundle,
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
      bob,
      started.initial,
      {
        remoteSovereignPublicKey:
          crypto.identityPublicKey(
            aliceIdentity,
          ),
      },
    )

    const expected =
      'cb7375e74ef60a57cd55d26177352f0b' +
      '41f010efe8418a5ea5382f5a79608ad7'

    expect(
      bytesToHex(started.secret.rootKey),
    ).to.equal(expected)
    expect(
      bytesToHex(accepted.secret.rootKey),
    ).to.equal(expected)
    expect(
      bytesToHex(started.sessionId),
    ).to.equal(
      bytesToHex(accepted.sessionId),
    )
    expect(
      bytesToHex(started.associatedData),
    ).to.equal(
      bytesToHex(accepted.associatedData),
    )
  })
  it('reserves one-time prekeys when publishing bundles', async () => {
    const {
      bob,
    } = await makeOwners()

    const first = bob.getBundle({
      reserveOneTime: true,
    })
    const second = bob.getBundle({
      reserveOneTime: true,
    })

    expect(first.oneTimePrekey).to.be.an(
      'object',
    )
    expect(second.oneTimePrekey).to.equal(null)
    expect(
      bob._secret.oneTime.has(
        first.oneTimePrekey.id,
      ),
    ).to.equal(true)
    expect(
      bob._secret.reserved.has(
        first.oneTimePrekey.id,
      ),
    ).to.equal(true)
  })
  it('rejects a mutated signed prekey', async () => {
    const {
      bobIdentity,
      bob,
    } = await makeOwners()
    const bundle = bob.getBundle()
    bundle.signedPrekey.publicKey =
      crypto.copy(
        bundle.signedPrekey.publicKey,
      )
    bundle.signedPrekey.publicKey[0] ^= 1

    expect(() => {
      verifyBundle(
        bundle,
        crypto.identityPublicKey(
          bobIdentity,
        ),
        {
          now: 1700000000,
        },
      )
    }).to.throw(/signed prekey/i)
  })
  it('rejects the wrong sovereign peer identity', async () => {
    const {
      aliceIdentity,
      bob,
    } = await makeOwners()

    expect(() => {
      verifyBundle(
        bob.getBundle(),
        crypto.identityPublicKey(
          aliceIdentity,
        ),
        {
          now: 1700000000,
        },
      )
    }).to.throw(/sovereign identity/i)
  })
  it('rejects stale signed prekeys', async () => {
    const bobIdentity = await sovereign('bob')
    const bob = new X3DHIdentity(
      bobIdentity,
      {
        identitySeed: seed('stale-ik'),
        signedPrekeySeed:
          seed('stale-spk'),
        signedPrekeyExpiresAt: 100,
      },
    )

    expect(() => {
      verifyBundle(
        bob.getBundle(),
        crypto.identityPublicKey(
          bobIdentity,
        ),
        {
          now: 101,
        },
      )
    }).to.throw(/stale/i)
  })
  it('rejects replay and consumes a one-time prekey', async () => {
    const {
      aliceIdentity,
      bobIdentity,
      alice,
      bob,
    } = await makeOwners()
    const bundle = bob.getBundle()
    const first = makeInitial(
      alice,
      bundle,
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
    const opts = {
      remoteSovereignPublicKey:
        crypto.identityPublicKey(
          aliceIdentity,
        ),
    }

    respond(
      bob,
      first.initial,
      opts,
    )

    expect(() => {
      respond(
        bob,
        first.initial,
        opts,
      )
    }).to.throw(/replay/i)

    const second = makeInitial(
      alice,
      bundle,
      {
        now: 1700000000,
        ephemeralSeed:
          seed('alice-x3dh-eph-2'),
        remoteSovereignPublicKey:
          crypto.identityPublicKey(
            bobIdentity,
          ),
      },
    )

    expect(() => {
      respond(
        bob,
        second.initial,
        opts,
      )
    }).to.throw(/one-time prekey/i)
  })
  it('rejects transcript mutation before state commit', async () => {
    const {
      aliceIdentity,
      bobIdentity,
      alice,
      bob,
    } = await makeOwners()
    const started = makeInitial(
      alice,
      bob.getBundle(),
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
    const changed = {
      ...started.initial,
      ephemeralKey:
        crypto.copy(
          started.initial.ephemeralKey,
        ),
    }
    changed.ephemeralKey[0] ^= 1

    expect(() => {
      respond(
        bob,
        changed,
        {
          remoteSovereignPublicKey:
            crypto.identityPublicKey(
              aliceIdentity,
            ),
        },
      )
    }).to.throw(/bootstrap id/i)
  })
  it('keeps secret owners out of normal enumeration', async () => {
    const {
      alice,
    } = await makeOwners()

    expect(Object.keys(alice)).to.not.include(
      'identity',
    )
    expect(Object.keys(alice)).to.not.include(
      '_secret',
    )
    expect(JSON.stringify(alice)).to.not.match(
      /privateKey|rootKey|oneTime/i,
    )
  })
  it('rejects an unsupported protocol version', async () => {
    const {
      bobIdentity,
      bob,
    } = await makeOwners()
    const bundle = bob.getBundle()
    bundle.version = 2

    expect(() => {
      verifyBundle(
        bundle,
        crypto.identityPublicKey(
          bobIdentity,
        ),
        {
          now: 1700000000,
        },
      )
    }).to.throw(/version/i)
  })
  it('wipes X3DH private material on close', async () => {
    const {
      alice,
    } = await makeOwners()
    const ik = alice._secret.ik.privateKey
    const spk = alice._secret.spk.privateKey
    const oneTime = [
      ...alice._secret.oneTime.values(),
    ].map(pair => pair.privateKey)

    expect(alice.close()).to.equal(true)
    expect([...ik]).to.deep.equal(
      new Array(32).fill(0),
    )
    expect([...spk]).to.deep.equal(
      new Array(32).fill(0),
    )
    for (const key of oneTime) {
      expect([...key]).to.deep.equal(
        new Array(32).fill(0),
      )
    }
    expect(alice._secret.oneTime.size).to.equal(0)
    expect(alice._secret.seen.size).to.equal(0)
  })
  it('freezes the v1 header shape and MAX_SKIP', () => {
    const header = protocol.encodeRatchetHeader({
      version: protocol.VERSION,
      sessionId: new Uint8Array(32),
      dh: new Uint8Array(32),
      pn: 2,
      n: 3,
    })

    expect(protocol.VERSION).to.equal(1)
    expect(protocol.MAX_SKIP).to.equal(1000)
    expect(header.byteLength).to.equal(73)
  })
})
