// test/unit/secure/ratchet-cipher.test.js

const { expect } = require('chai')
const {
  utf8ToBytes,
  bytesToText,
  bytesToHex,
} = require('../../../lib/bytes')
const cipher = require('../../../lib/secure/ratchet-cipher')

function key(value = 0x44) {
  return new Uint8Array(32).fill(value)
}

function mutate(value, index = 0) {
  const out = new Uint8Array(value)
  out[index] ^= 1
  return out
}

describe('secure / ratchet message cipher', () => {
  it('matches the pinned AES-CBC + HMAC vector', () => {
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello ratchet'),
      utf8ToBytes('ad'),
    )

    expect(bytesToHex(packet)).to.equal(
      '899c3aa1844268f049a96f5b27eff9bd' +
      '4a5e0d31b4d06f23f22cee8f4fe6aded' +
      'cd5ccfe93d42047879d55148f66ffce4',
    )
  })
  it('round-trips text', () => {
    const ad = utf8ToBytes('context')
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello'),
      ad,
    )

    expect(
      bytesToText(
        cipher.decrypt(
          key(),
          packet,
          ad,
        ),
      ),
    ).to.equal('hello')
  })
  it('round-trips empty plaintext', () => {
    const packet = cipher.encrypt(
      key(),
      new Uint8Array(0),
      new Uint8Array(0),
    )

    expect(
      cipher.decrypt(
        key(),
        packet,
        new Uint8Array(0),
      ),
    ).to.have.length(0)
  })
  it('round-trips binary plaintext', () => {
    const data = Uint8Array.from([
      0,
      1,
      2,
      0xff,
      4,
      5,
    ])
    const packet = cipher.encrypt(
      key(),
      data,
      utf8ToBytes('binary'),
    )

    expect(
      [...cipher.decrypt(
        key(),
        packet,
        utf8ToBytes('binary'),
      )],
    ).to.deep.equal([...data])
  })
  it('is deterministic for one unique message key', () => {
    const a = cipher.encrypt(
      key(),
      utf8ToBytes('same'),
      utf8ToBytes('ad'),
    )
    const b = cipher.encrypt(
      key(),
      utf8ToBytes('same'),
      utf8ToBytes('ad'),
    )

    expect(bytesToHex(a)).to.equal(
      bytesToHex(b),
    )
  })
  it('changes ciphertext when message key changes', () => {
    const a = cipher.encrypt(
      key(0x44),
      utf8ToBytes('same'),
      utf8ToBytes('ad'),
    )
    const b = cipher.encrypt(
      key(0x45),
      utf8ToBytes('same'),
      utf8ToBytes('ad'),
    )

    expect(bytesToHex(a)).to.not.equal(
      bytesToHex(b),
    )
  })
  it('rejects a one-byte ciphertext mutation', () => {
    const ad = utf8ToBytes('ad')
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello'),
      ad,
    )

    expect(() => {
      cipher.decrypt(
        key(),
        mutate(packet, 0),
        ad,
      )
    }).to.throw(/authentication failed/i)
  })
  it('rejects a one-byte authentication-tag mutation', () => {
    const ad = utf8ToBytes('ad')
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello'),
      ad,
    )

    expect(() => {
      cipher.decrypt(
        key(),
        mutate(
          packet,
          packet.length - 1,
        ),
        ad,
      )
    }).to.throw(/authentication failed/i)
  })
  it('rejects changed associated data', () => {
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello'),
      utf8ToBytes('ad-1'),
    )

    expect(() => {
      cipher.decrypt(
        key(),
        packet,
        utf8ToBytes('ad-2'),
      )
    }).to.throw(/authentication failed/i)
  })
  it('rejects the wrong message key', () => {
    const ad = utf8ToBytes('ad')
    const packet = cipher.encrypt(
      key(0x44),
      utf8ToBytes('hello'),
      ad,
    )

    expect(() => {
      cipher.decrypt(
        key(0x45),
        packet,
        ad,
      )
    }).to.throw(/authentication failed/i)
  })
  it('rejects truncated ciphertext before decrypt', () => {
    expect(() => {
      cipher.decrypt(
        key(),
        new Uint8Array(47),
        new Uint8Array(0),
      )
    }).to.throw(/invalid secure ciphertext/i)
  })
  it('does not expose padding-specific failures', () => {
    const ad = utf8ToBytes('ad')
    const packet = cipher.encrypt(
      key(),
      utf8ToBytes('hello'),
      ad,
    )
    const changed = mutate(
      packet,
      15,
    )

    expect(() => {
      cipher.decrypt(
        key(),
        changed,
        ad,
      )
    }).to.throw(
      'Message authentication failed',
    )
  })
})
