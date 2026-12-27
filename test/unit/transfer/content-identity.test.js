// test/unit/transfer/content-identity.test.js

const { expect } = require('chai')
const ContentIdentity = require(
  '../../../lib/transfer/content-identity'
)

const V1_HASH = '0123456789abcdef0123456789abcdef01234567'
const V2_HASH =
  '0123456789abcdef0123456789abcdef' +
  '0123456789abcdef0123456789abcdef'

describe('transfer content identity', () => {
  it('derives a deterministic SHA-256 identity from bytes', () => {
    const one = ContentIdentity.fromBytes('hello')
    const two = ContentIdentity.fromBytes('hello')
    expect(one.id).to.equal(two.id)
    expect(one.size).to.equal(5)
    expect(one.hash).to.have.length(64)
  })

  it('changes identity when the content changes', () => {
    const one = ContentIdentity.fromBytes('hello')
    const two = ContentIdentity.fromBytes('hello!')
    expect(one.id).to.not.equal(two.id)
  })

  it('round-trips the canonical identity string', () => {
    const original = ContentIdentity.fromBytes('round-trip')
    const parsed = ContentIdentity.parse(original.id)
    expect(parsed.toJSON()).to.deep.equal(
      original.toJSON(),
    )
  })

  it('verifies matching content without trusting transport metadata', () => {
    const identity = ContentIdentity.fromBytes('verified')
    expect(identity.matches('verified')).to.equal(true)
    expect(identity.matches('changed')).to.equal(false)
  })

  it('fails closed on a content mismatch', () => {
    const identity = ContentIdentity.fromBytes('expected')
    expect(() => identity.assertMatches('wrong'))
      .to.throw('Content identity mismatch')
  })

  it('binds optional torrent metadata without replacing content id', () => {
    const original = ContentIdentity.fromBytes('torrent-data')
    const bound = original.withTorrent({
      infoHash: V1_HASH,
      infoHashV2: V2_HASH,
      magnetURI: 'magnet:?xt=urn:btih:' + V1_HASH,
    })
    expect(bound.id).to.equal(original.id)
    expect(bound.torrent).to.deep.equal({
      infoHash: V1_HASH,
      infoHashV2: V2_HASH,
      magnetURI: 'magnet:?xt=urn:btih:' + V1_HASH,
    })
  })

  it('rejects malformed torrent info hashes', () => {
    const identity = ContentIdentity.fromBytes('torrent-data')
    expect(() => identity.withTorrent({
      infoHash: 'not-an-infohash',
    })).to.throw('Torrent v1 infoHash')
  })

  it('returns detached JSON metadata', () => {
    const identity = ContentIdentity.fromBytes(
      'detached',
      {
        torrent: {
          infoHash: V1_HASH,
        },
      },
    )
    const first = identity.toJSON()
    first.torrent.infoHash = '0'.repeat(40)
    expect(identity.torrent.infoHash).to.equal(V1_HASH)
  })
})
