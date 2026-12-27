// test/unit/secure/double-ratchet.test.js

const { expect } = require('chai')
const {
  utf8ToBytes,
  bytesToText,
  bytesToHex,
} = require('../../../lib/bytes')
const crypto = require('../../../lib/secure/crypto')
const DoubleRatchet = require('../../../lib/secure/double-ratchet')

function seed(value) {
  return crypto.hash(
    utf8ToBytes(value),
  )
}

function generator(prefix) {
  let index = 0
  return () => {
    const value = seed(
      `${prefix}-${index}`,
    )
    index += 1
    return crypto.curveKeyPair(value)
  }
}

function text(value) {
  return utf8ToBytes(value)
}

function read(value) {
  return bytesToText(value)
}

function mutate(value, index = 0) {
  const out = new Uint8Array(value)
  out[index] ^= 1
  return out
}

function copyMessage(message) {
  return {
    header: {
      ...message.header,
      sessionId: new Uint8Array(
        message.header.sessionId,
      ),
      dh: new Uint8Array(
        message.header.dh,
      ),
    },
    ciphertext: new Uint8Array(
      message.ciphertext,
    ),
  }
}

function makePair(opts = {}) {
  const rootKey = seed('ratchet-root')
  const sessionId = seed('ratchet-session')
  const bobInitial = crypto.curveKeyPair(
    seed('bob-initial-ratchet'),
  )
  const aliceAD = text(
    opts.aliceAD || 'newk-pair-ad',
  )
  const bobAD = text(
    opts.bobAD || 'newk-pair-ad',
  )
  const maxSkip = opts.maxSkip

  const alice = DoubleRatchet.initAlice({
    rootKey,
    remoteRatchetPublic:
      bobInitial.publicKey,
    sessionId,
    associatedData: aliceAD,
    generateKeyPair:
      generator('alice-ratchet'),
    maxSkip,
  })
  const bob = DoubleRatchet.initBob({
    rootKey,
    localRatchetKeyPair: bobInitial,
    sessionId,
    associatedData: bobAD,
    generateKeyPair:
      generator('bob-ratchet'),
    maxSkip,
  })

  return {
    alice,
    bob,
    sessionId,
  }
}

function expectStateEqual(actual, expected) {
  expect(actual).to.deep.equal(expected)
}

describe('secure / Double Ratchet', () => {
  it('delivers Alice first message to Bob', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(
      text('hello bob'),
    )

    expect(read(bob.decrypt(message))).to.equal(
      'hello bob',
    )
  })
  it('does not let Bob send before the first Alice message', () => {
    const { bob } = makePair()

    expect(() => {
      bob.encrypt(text('too early'))
    }).to.throw(/sending chain/i)
  })
  it('supports the first Bob reply and Alice receive ratchet', () => {
    const { alice, bob } = makePair()
    bob.decrypt(
      alice.encrypt(text('hello')),
    )
    const reply = bob.encrypt(
      text('world'),
    )

    expect(read(alice.decrypt(reply))).to.equal(
      'world',
    )
  })
  it('supports repeated bidirectional traffic', () => {
    const { alice, bob } = makePair()

    for (let i = 0; i < 12; i++) {
      const a = alice.encrypt(
        text(`a-${i}`),
      )
      expect(read(bob.decrypt(a))).to.equal(
        `a-${i}`,
      )

      const b = bob.encrypt(
        text(`b-${i}`),
      )
      expect(read(alice.decrypt(b))).to.equal(
        `b-${i}`,
      )
    }
  })
  it('supports a burst on one sending chain', () => {
    const { alice, bob } = makePair()
    const messages = []

    for (let i = 0; i < 20; i++) {
      messages.push(
        alice.encrypt(
          text(`burst-${i}`),
        ),
      )
    }

    for (let i = 0; i < messages.length; i++) {
      expect(
        read(bob.decrypt(messages[i])),
      ).to.equal(`burst-${i}`)
    }
  })
  it('decrypts same-chain messages out of order', () => {
    const { alice, bob } = makePair()
    const messages = []

    for (let i = 0; i < 5; i++) {
      messages.push(
        alice.encrypt(
          text(`order-${i}`),
        ),
      )
    }

    for (const i of [4, 0, 2, 1, 3]) {
      expect(
        read(bob.decrypt(messages[i])),
      ).to.equal(`order-${i}`)
    }

    expect(bob.publicState().skipped).to.equal(0)
  })
  it('uses a skipped key only once', () => {
    const { alice, bob } = makePair()
    const first = alice.encrypt(text('first'))
    const second = alice.encrypt(text('second'))

    expect(read(bob.decrypt(second))).to.equal(
      'second',
    )
    expect(read(bob.decrypt(first))).to.equal(
      'first',
    )

    expect(() => {
      bob.decrypt(first)
    }).to.throw(/replay/i)
  })
  it('rejects an immediate duplicate', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('once'))

    bob.decrypt(message)

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/replay/i)
  })
  it('accepts the exact configured skip boundary', () => {
    const { alice, bob } = makePair({
      maxSkip: 3,
    })
    const messages = []

    for (let i = 0; i < 4; i++) {
      messages.push(
        alice.encrypt(text(`m-${i}`)),
      )
    }

    expect(
      read(bob.decrypt(messages[3])),
    ).to.equal('m-3')
    expect(bob.publicState().skipped).to.equal(3)
  })
  it('rejects messages beyond the skip bound', () => {
    const { alice, bob } = makePair({
      maxSkip: 2,
    })
    const messages = []

    for (let i = 0; i < 4; i++)
      messages.push(alice.encrypt(text(`m-${i}`)))

    const before = bob.publicState()

    expect(() => {
      bob.decrypt(messages[3])
    }).to.throw(/skip limit/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
  })
  it('preserves delayed old-chain keys across a DH ratchet', () => {
    const { alice, bob } = makePair()
    const a0 = alice.encrypt(text('a0'))
    const a1 = alice.encrypt(text('a1'))

    expect(read(bob.decrypt(a0))).to.equal('a0')

    const b0 = bob.encrypt(text('b0'))
    expect(read(alice.decrypt(b0))).to.equal('b0')

    const a2 = alice.encrypt(text('a2'))
    expect(a2.header.pn).to.equal(2)
    expect(a2.header.n).to.equal(0)
    expect(read(bob.decrypt(a2))).to.equal('a2')

    expect(read(bob.decrypt(a1))).to.equal('a1')
  })
  it('rejects a replay from an older DH chain without state change', () => {
    const { alice, bob } = makePair()
    const old = alice.encrypt(text('old'))
    bob.decrypt(old)

    const reply = bob.encrypt(text('reply'))
    alice.decrypt(reply)

    const fresh = alice.encrypt(text('fresh'))
    bob.decrypt(fresh)
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(old)
    }).to.throw()

    expectStateEqual(
      bob.publicState(),
      before,
    )
  })
  it('changes ratchet public keys through ping-pong DH steps', () => {
    const { alice, bob } = makePair()
    const aliceStart = alice.publicState().dh
    const bobStart = bob.publicState().dh

    const a0 = alice.encrypt(text('a0'))
    bob.decrypt(a0)
    const bobAfter = bob.publicState().dh

    expect(bobAfter).to.not.equal(bobStart)

    const b0 = bob.encrypt(text('b0'))
    alice.decrypt(b0)

    expect(alice.publicState().dh).to.not.equal(
      aliceStart,
    )
  })
  it('tracks independent send and receive counters', () => {
    const { alice, bob } = makePair()

    bob.decrypt(alice.encrypt(text('a0')))
    bob.decrypt(alice.encrypt(text('a1')))

    expect(alice.publicState().ns).to.equal(2)
    expect(bob.publicState().nr).to.equal(2)

    alice.decrypt(bob.encrypt(text('b0')))

    expect(alice.publicState().nr).to.equal(1)
    expect(bob.publicState().ns).to.equal(1)
  })
  it('uses a different message key for repeated plaintext', () => {
    const { alice } = makePair()

    const a = alice.encrypt(text('same'))
    const b = alice.encrypt(text('same'))

    expect(bytesToHex(a.ciphertext)).to.not.equal(
      bytesToHex(b.ciphertext),
    )
  })
  it('round-trips empty plaintext', () => {
    const { alice, bob } = makePair()

    expect(
      bob.decrypt(
        alice.encrypt(new Uint8Array(0)),
      ),
    ).to.have.length(0)
  })
  it('round-trips arbitrary binary payloads', () => {
    const { alice, bob } = makePair()
    const input = Uint8Array.from([
      0,
      1,
      2,
      3,
      0xff,
      0,
      127,
    ])

    expect([
      ...bob.decrypt(
        alice.encrypt(input),
      ),
    ]).to.deep.equal([...input])
  })
  it('round-trips a 64 KiB payload', () => {
    const { alice, bob } = makePair()
    const input = new Uint8Array(
      64 * 1024,
    )

    for (let i = 0; i < input.length; i++)
      input[i] = i & 0xff

    expect([
      ...bob.decrypt(
        alice.encrypt(input),
      ),
    ]).to.deep.equal([...input])
  })
  it('rolls back state after ciphertext mutation', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('safe'))
    const changed = copyMessage(message)
    changed.ciphertext[0] ^= 1
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
    expect(read(bob.decrypt(message))).to.equal(
      'safe',
    )
  })
  it('rolls back state after tag mutation', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('safe'))
    const changed = copyMessage(message)
    const last =
      changed.ciphertext.length - 1
    changed.ciphertext[last] ^= 1
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
    expect(read(bob.decrypt(message))).to.equal(
      'safe',
    )
  })
  it('rolls back skipped-key work after header-number mutation', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('safe'))
    const changed = copyMessage(message)
    changed.header.n = 2
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
    expect(read(bob.decrypt(message))).to.equal(
      'safe',
    )
  })
  it('rolls back a candidate DH ratchet after header-key mutation', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('safe'))
    const changed = copyMessage(message)
    changed.header.dh = mutate(
      changed.header.dh,
    )
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
    expect(read(bob.decrypt(message))).to.equal(
      'safe',
    )
  })
  it('rejects a session-id mutation before state work', () => {
    const { alice, bob } = makePair()
    const message = copyMessage(
      alice.encrypt(text('safe')),
    )
    message.header.sessionId[0] ^= 1
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/session mismatch/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
  })
  it('rejects an unsupported ratchet version', () => {
    const { alice, bob } = makePair()
    const message = copyMessage(
      alice.encrypt(text('safe')),
    )
    message.header.version = 2

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/version/i)
  })
  it('rejects malformed ratchet public keys', () => {
    const { alice, bob } = makePair()
    const message = copyMessage(
      alice.encrypt(text('safe')),
    )
    message.header.dh = new Uint8Array(31)

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/ratchet public key.*32 bytes/i)
  })
  it('rejects invalid message counters', () => {
    const { alice, bob } = makePair()
    const message = copyMessage(
      alice.encrypt(text('safe')),
    )
    message.header.n = -1

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/n must be uint32/i)

    message.header.n = 0
    message.header.pn = 0x100000000

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/pn must be uint32/i)
  })
  it('binds ciphertext to pair associated data', () => {
    const { alice, bob } = makePair({
      bobAD: 'wrong-pair-ad',
    })
    const message = alice.encrypt(text('safe'))
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
  })
  it('rejects a missing message header', () => {
    const { bob } = makePair()

    expect(() => {
      bob.decrypt({
        ciphertext: new Uint8Array(48),
      })
    }).to.throw(/message required/i)
  })
  it('rejects truncated ciphertext without committing state', () => {
    const { alice, bob } = makePair()
    const message = copyMessage(
      alice.encrypt(text('safe')),
    )
    message.ciphertext =
      message.ciphertext.slice(0, 20)
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(message)
    }).to.throw(/invalid secure ciphertext/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
  })
  it('does not consume a skipped key on failed authentication', () => {
    const { alice, bob } = makePair()
    const first = alice.encrypt(text('first'))
    const second = alice.encrypt(text('second'))

    bob.decrypt(second)
    expect(bob.publicState().skipped).to.equal(1)

    const changed = copyMessage(first)
    changed.ciphertext[0] ^= 1
    const before = bob.publicState()

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expectStateEqual(
      bob.publicState(),
      before,
    )
    expect(read(bob.decrypt(first))).to.equal(
      'first',
    )
    expect(bob.publicState().skipped).to.equal(0)
  })
  it('continues bidirectionally after a failed candidate DH ratchet', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('safe'))
    const changed = copyMessage(message)
    changed.header.dh = mutate(
      changed.header.dh,
    )

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expect(read(bob.decrypt(message))).to.equal(
      'safe',
    )

    const reply = bob.encrypt(text('still-good'))
    expect(read(alice.decrypt(reply))).to.equal(
      'still-good',
    )
  })
  it('recovers normally after a skip-limit rejection', () => {
    const { alice, bob } = makePair({
      maxSkip: 2,
    })
    const messages = []

    for (let i = 0; i < 4; i++)
      messages.push(alice.encrypt(text(`m-${i}`)))

    expect(() => {
      bob.decrypt(messages[3])
    }).to.throw(/skip limit/i)

    expect(read(bob.decrypt(messages[0]))).to.equal(
      'm-0',
    )
    expect(read(bob.decrypt(messages[1]))).to.equal(
      'm-1',
    )
  })
  it('recovers after a stale endpoint-state compromise and fresh DH ratchet', () => {
    const { alice, bob } = makePair()

    const opening =
      alice.encrypt(text('opening'))
    expect(read(bob.decrypt(opening))).to.equal(
      'opening',
    )

    const attacker = alice.fork()
    const exposed =
      bob.encrypt(text('compromise-window'))

    expect(
      read(attacker.decrypt(exposed)),
    ).to.equal('compromise-window')
    expect(
      read(alice.decrypt(exposed)),
    ).to.equal('compromise-window')

    const fresh =
      alice.encrypt(text('fresh-honest-dh'))
    expect(read(bob.decrypt(fresh))).to.equal(
      'fresh-honest-dh',
    )

    const recovered =
      bob.encrypt(text('after-recovery'))
    expect(
      read(alice.decrypt(recovered)),
    ).to.equal('after-recovery')

    expect(() => {
      attacker.decrypt(recovered)
    }).to.throw(/authentication/i)

    attacker.close()
  })
  it('keeps secret ratchet state out of normal enumeration', () => {
    const { alice } = makePair()
    const json = JSON.stringify(alice)

    expect(Object.keys(alice)).to.not.include(
      '_state',
    )
    expect(json).to.not.match(
      /rootKey|chainKey|messageKey|privateKey/i,
    )
  })
  it('exposes only non-secret operational state', () => {
    const { alice } = makePair()
    const state = alice.publicState()

    expect(state).to.have.keys(
      'version',
      'sessionId',
      'dh',
      'remoteDh',
      'ns',
      'nr',
      'pn',
      'skipped',
    )
    expect(state).to.not.have.property('rootKey')
    expect(state).to.not.have.property('cks')
    expect(state).to.not.have.property('ckr')
  })
  it('refuses work after close', () => {
    const { alice } = makePair()

    expect(alice.close()).to.equal(true)
    expect(() => {
      alice.encrypt(text('closed'))
    }).to.throw(/closed/i)
    expect(() => {
      alice.publicState()
    }).to.throw(/closed/i)
  })
})
