// test/unit/bytes.test.js

const { expect } = require('chai')
const {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  bytesToText,
  concatBytes,
  hexToBytes,
  readUint32BE,
  toBytes,
  writeUint32BE,
} = require('../../lib/bytes')
const sha256 = require('../../lib/sha256')

describe('portable bytes', () => {
  it('round-trips utf8, hex and base64', () => {
    const text = 'hello 😀'
    const bytes = toBytes(text)
    expect(bytes).to.be.instanceof(Uint8Array)
    expect(bytesToText(bytes)).to.equal(text)

    const hex = bytesToHex(bytes)
    expect(bytesToHex(hexToBytes(hex))).to.equal(hex)

    const base64 = bytesToBase64(bytes)
    expect(
      bytesToText(base64ToBytes(base64)),
    ).to.equal(text)
  })
  it('concatenates typed-array views', () => {
    expect(
      Array.from(concatBytes([
        Uint8Array.from([1, 2]),
        Uint8Array.from([3, 4]),
      ])),
    ).to.deep.equal([1, 2, 3, 4])
  })
  it('reads and writes big-endian uint32 values', () => {
    const bytes = writeUint32BE(0x12345678)
    expect(Array.from(bytes)).to.deep.equal([
      0x12, 0x34, 0x56, 0x78,
    ])
    expect(readUint32BE(bytes)).to.equal(0x12345678)
  })
  it('matches canonical SHA-256 vectors', () => {
    expect(bytesToHex(sha256(''))).to.equal(
      'e3b0c44298fc1c149afbf4c8996fb924' +
      '27ae41e4649b934ca495991b7852b855',
    )
    expect(bytesToHex(sha256('hello'))).to.equal(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e' +
      '1b161e5c1fa7425e73043362938b9824',
    )
  })
})
