// test/unit/secure/ratchet-kdf.test.js

const { expect } = require('chai')
const {
  bytesToHex,
} = require('../../../lib/bytes')
const kdf = require('../../../lib/secure/ratchet-kdf')

function fill(value) {
  return new Uint8Array(32).fill(value)
}

describe('secure / ratchet KDF', () => {
  it('matches the pinned root HKDF vector', () => {
    const result = kdf.rootStep(
      fill(0x11),
      fill(0x22),
    )

    expect(bytesToHex(result.rootKey)).to.equal(
      'ce839e11bd86125105556ce3aec5e743' +
      'b3c1435d4f7f91b9c4fd913cc8c72b6f',
    )
    expect(bytesToHex(result.chainKey)).to.equal(
      'a028cc94860c47a33296f530f1166524' +
      '45867d55973e7d4dda006124ea022941',
    )
  })
  it('matches the pinned chain HMAC vector', () => {
    const result = kdf.chainStep(fill(0x33))

    expect(bytesToHex(result.messageKey)).to.equal(
      'da9d2383815d52bf414c540d97e91d0f' +
      'acf9b98729f9a3f437ad4a9b571676a0',
    )
    expect(bytesToHex(result.chainKey)).to.equal(
      'e66a4bfa6a49b2045fe9a7ca29edf799' +
      '1fc43ce97b9bbfcd467723a8a90f623c',
    )
  })
  it('derives distinct message and next-chain keys', () => {
    const result = kdf.chainStep(fill(0x44))

    expect(
      bytesToHex(result.messageKey),
    ).to.not.equal(
      bytesToHex(result.chainKey),
    )
  })
  it('changes root outputs when DH output changes', () => {
    const a = kdf.rootStep(
      fill(0x11),
      fill(0x22),
    )
    const b = kdf.rootStep(
      fill(0x11),
      fill(0x23),
    )

    expect(bytesToHex(a.rootKey)).to.not.equal(
      bytesToHex(b.rootKey),
    )
    expect(bytesToHex(a.chainKey)).to.not.equal(
      bytesToHex(b.chainKey),
    )
  })
  it('changes root outputs when root key changes', () => {
    const a = kdf.rootStep(
      fill(0x11),
      fill(0x22),
    )
    const b = kdf.rootStep(
      fill(0x12),
      fill(0x22),
    )

    expect(bytesToHex(a.rootKey)).to.not.equal(
      bytesToHex(b.rootKey),
    )
  })
  it('rejects malformed root keys', () => {
    expect(() => {
      kdf.rootStep(
        new Uint8Array(31),
        fill(0x22),
      )
    }).to.throw(/root key.*32 bytes/i)
  })
  it('rejects malformed DH output', () => {
    expect(() => {
      kdf.rootStep(
        fill(0x11),
        new Uint8Array(31),
      )
    }).to.throw(/DH output.*32 bytes/i)
  })
  it('rejects malformed chain keys', () => {
    expect(() => {
      kdf.chainStep(
        new Uint8Array(31),
      )
    }).to.throw(/chain key.*32 bytes/i)
  })
})
