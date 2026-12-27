// test/unit/secure/ratchet-state.test.js

const { expect } = require('chai')
const {
  utf8ToBytes,
  bytesToText,
} = require('../../../lib/bytes')
const DoubleRatchet = require(
  '../../../lib/secure/double-ratchet'
)
const {
  generator,
  makePair,
} = require('../../fakes/secure/ratchet-fixture')

function text(value) {
  return utf8ToBytes(value)
}

function read(value) {
  return bytesToText(value)
}

describe('secure / durable ratchet state', () => {
  it('exports and restores the same operational state', () => {
    const { alice } = makePair()
    alice.encrypt(text('one'))
    alice.encrypt(text('two'))

    const record = alice.exportSecretState()
    let restored
    try {
      restored = DoubleRatchet.fromSecretState(
        record,
        {
          generateKeyPair:
            generator('persist-alice'),
        },
      )
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }

    expect(restored.publicState()).to.deep.equal(
      alice.publicState(),
    )
  })
  it('forks without sharing mutable ratchet state', () => {
    const { alice } = makePair()
    const fork = alice.fork()

    const first = fork.encrypt(text('fork'))
    expect(first.header.n).to.equal(0)
    expect(fork.publicState().ns).to.equal(1)
    expect(alice.publicState().ns).to.equal(0)
  })
  it('restores skipped keys and decrypts them later', () => {
    const { alice, bob } = makePair()
    const zero = alice.encrypt(text('zero'))
    const one = alice.encrypt(text('one'))

    expect(read(bob.decrypt(one))).to.equal('one')
    expect(bob.publicState().skipped).to.equal(1)

    const record = bob.exportSecretState()
    let restored
    try {
      restored = DoubleRatchet.fromSecretState(
        record,
        {
          generateKeyPair:
            generator('persist-bob'),
        },
      )
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }

    expect(restored.publicState().skipped).to.equal(1)
    expect(read(restored.decrypt(zero))).to.equal(
      'zero',
    )
    expect(restored.publicState().skipped).to.equal(0)
  })
  it('restores the replay ledger', () => {
    const { alice, bob } = makePair()
    const message = alice.encrypt(text('once'))
    bob.decrypt(message)

    const record = bob.exportSecretState()
    let restored
    try {
      restored = DoubleRatchet.fromSecretState(
        record,
        {
          generateKeyPair:
            generator('persist-bob'),
        },
      )
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }

    expect(() => {
      restored.decrypt(message)
    }).to.throw(/replay/i)
  })
  it('bounds the durable replay ledger', () => {
    const { alice, bob } = makePair({
      maxReplay: 3,
    })

    for (let i = 0; i < 8; i++) {
      bob.decrypt(
        alice.encrypt(text(`m-${i}`)),
      )
    }

    const record = bob.exportSecretState()
    try {
      expect(record.state.replay).to.have.length(3)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('expires skipped keys by accepted receive events', () => {
    const { alice, bob } = makePair({
      skippedRetention: 2,
    })
    const messages = []
    for (let i = 0; i < 4; i++) {
      messages.push(
        alice.encrypt(text(`m-${i}`)),
      )
    }

    expect(read(bob.decrypt(messages[2]))).to.equal(
      'm-2',
    )
    expect(bob.publicState().skipped).to.equal(2)

    expect(read(bob.decrypt(messages[3]))).to.equal(
      'm-3',
    )
    expect(bob.publicState().skipped).to.equal(0)

    expect(() => {
      bob.decrypt(messages[0])
    }).to.throw(/replay/i)
  })
  it('does not expire skipped keys on failed decrypts', () => {
    const { alice, bob } = makePair({
      skippedRetention: 2,
    })
    const zero = alice.encrypt(text('zero'))
    const one = alice.encrypt(text('one'))

    bob.decrypt(one)
    const changed = {
      header: {
        ...zero.header,
        sessionId:
          new Uint8Array(zero.header.sessionId),
        dh: new Uint8Array(zero.header.dh),
      },
      ciphertext:
        new Uint8Array(zero.ciphertext),
    }
    changed.ciphertext[0] ^= 1

    expect(() => {
      bob.decrypt(changed)
    }).to.throw(/authentication/i)

    expect(bob.publicState().skipped).to.equal(1)
    expect(read(bob.decrypt(zero))).to.equal('zero')
  })
  it('rejects unsupported state versions', () => {
    const { alice } = makePair()
    const record = alice.exportSecretState()
    record.stateVersion = 2

    try {
      expect(() => {
        DoubleRatchet.fromSecretState(record)
      }).to.throw(/state version/i)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('rejects unsupported protocol versions', () => {
    const { alice } = makePair()
    const record = alice.exportSecretState()
    record.protocolVersion = 2

    try {
      expect(() => {
        DoubleRatchet.fromSecretState(record)
      }).to.throw(/protocol version/i)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('rejects malformed secret key lengths', () => {
    const { alice } = makePair()
    const record = alice.exportSecretState()
    record.state.rootKey = new Uint8Array(31)

    try {
      expect(() => {
        DoubleRatchet.fromSecretState(record)
      }).to.throw(/root key.*32 bytes/i)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('rejects skipped-key records beyond maxSkip', () => {
    const { alice } = makePair({
      maxSkip: 1,
    })
    const record = alice.exportSecretState()
    record.state.skipped = [
      {
        id: 'a:0',
        key: new Uint8Array(32),
        receivedAt: 0,
      },
      {
        id: 'a:1',
        key: new Uint8Array(32),
        receivedAt: 0,
      },
    ]

    try {
      expect(() => {
        DoubleRatchet.fromSecretState(record)
      }).to.throw(/exceeds limit/i)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('rejects replay records beyond the window', () => {
    const { alice } = makePair({
      maxReplay: 1,
    })
    const record = alice.exportSecretState()
    record.state.replay = [
      {
        id: 'a:0',
        receivedAt: 0,
      },
      {
        id: 'a:1',
        receivedAt: 1,
      },
    ]

    try {
      expect(() => {
        DoubleRatchet.fromSecretState(record)
      }).to.throw(/replay record exceeds/i)
    } finally {
      DoubleRatchet.wipeSecretState(record)
    }
  })
  it('wipes exported secret byte buffers on request', () => {
    const { alice } = makePair()
    const record = alice.exportSecretState()
    const root = record.state.rootKey
    const privateKey =
      record.state.dhs.privateKey

    DoubleRatchet.wipeSecretState(record)

    expect([...root]).to.deep.equal(
      new Array(32).fill(0),
    )
    expect([...privateKey]).to.deep.equal(
      new Array(32).fill(0),
    )
  })
})
