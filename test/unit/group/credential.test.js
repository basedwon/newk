// test/unit/group/credential.test.js

const { expect } = require('chai')
const Identity = require(
  '../../../lib/core/identity'
)
const credential = require(
  '../../../lib/group/credential'
)
const crypto = require(
  '../../../lib/secure/crypto'
)
const {
  utf8ToBytes,
} = require('../../../lib/bytes')

async function identity(id) {
  return new Identity({
    id,
  }).init()
}

describe('group / MLS sovereign credential', () => {
  it('binds an MLS signature key to a Newk sovereign address', async () => {
    const owner = await identity(
      'mls-credential-alice',
    )
    const key = crypto.randomBytes(32)
    const value = credential.create(
      owner,
      key,
    )
    const parsed = credential.parse(
      value.identity,
    )

    expect(parsed.addr).to.equal(
      owner.getAddr(),
    )
    expect(
      crypto.equal(
        parsed.mlsPublicKey,
        key,
      ),
    ).to.equal(true)
    expect(
      credential.verify(
        value,
        key,
      ),
    ).to.equal(true)
  })
  it('rejects a different MLS signature key', async () => {
    const owner = await identity(
      'mls-credential-bob',
    )
    const value = credential.create(
      owner,
      crypto.randomBytes(32),
    )

    expect(
      credential.verify(
        value,
        crypto.randomBytes(32),
      ),
    ).to.equal(false)
  })
  it('rejects one-byte sovereign signature mutation', async () => {
    const owner = await identity(
      'mls-credential-carol',
    )
    const key = crypto.randomBytes(32)
    const value = credential.create(
      owner,
      key,
    )
    const changed = {
      ...value,
      identity:
        new Uint8Array(value.identity),
    }
    changed.identity[
      changed.identity.length - 1
    ] ^= 1

    expect(
      credential.verify(
        changed,
        key,
      ),
    ).to.equal(false)
  })
  it('rejects a forged sovereign address', async () => {
    const alice = await identity(
      'mls-credential-dana',
    )
    const bob = await identity(
      'mls-credential-erin',
    )
    const key = crypto.randomBytes(32)
    const value = credential.create(
      alice,
      key,
    )
    const forged = {
      ...value,
      identity:
        new Uint8Array(value.identity),
    }
    const bobAddress =
      utf8ToBytes(bob.getAddr())
    const parsed =
      credential.parse(
        value.identity,
      )
    const oldAddress =
      utf8ToBytes(parsed.addr)

    expect(bobAddress.byteLength).to.equal(
      oldAddress.byteLength,
    )
    forged.identity.set(
      bobAddress,
      5,
    )

    expect(
      credential.verify(
        forged,
        key,
      ),
    ).to.equal(false)
  })
  it('rejects unsupported credential versions', async () => {
    const owner = await identity(
      'mls-credential-version',
    )
    const key = crypto.randomBytes(32)
    const value = credential.create(
      owner,
      key,
    )
    value.identity =
      new Uint8Array(value.identity)
    value.identity[0] = 2

    expect(
      credential.verify(
        value,
        key,
      ),
    ).to.equal(false)
    expect(() => {
      credential.parse(value.identity)
    }).to.throw(/version/i)
  })
  it('rejects malformed credential lengths', () => {
    expect(() => {
      credential.parse(
        new Uint8Array(32),
      )
    }).to.throw(/credential/i)
  })
  it('returns the bound sovereign address', async () => {
    const owner = await identity(
      'mls-credential-address',
    )
    const value = credential.create(
      owner,
      crypto.randomBytes(32),
    )

    expect(
      credential.address(value),
    ).to.equal(owner.getAddr())
  })
  it('rejects non-basic MLS credentials', () => {
    expect(
      credential.verify(
        {
          credentialType: 'x509',
          certificates: [],
        },
        crypto.randomBytes(32),
      ),
    ).to.equal(false)
  })
})
