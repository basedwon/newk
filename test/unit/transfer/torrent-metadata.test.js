// test/unit/transfer/torrent-metadata.test.js

const { expect } = require('chai')
const { bytesToText } = require('../../../lib/bytes')
const {
  DEFAULT_PIECE_LENGTH,
  bencode,
  createSingleFileTorrent,
  createSingleFileTorrentDescriptor,
  pieceHashes,
} = require(
  '../../../lib/transfer/torrent-metadata'
)

describe('WebTorrent deterministic torrent metadata', () => {
  it('bencodes dictionaries in canonical key order', () => {
    const encoded = bencode({
      b: 1,
      a: 'x',
    })
    expect(bytesToText(encoded))
      .to.equal('d1:a1:x1:bi1ee')
  })

  it('creates deterministic private single-file metadata', () => {
    const input = Uint8Array.of(1, 2, 3, 4, 5)
    const descriptor = createSingleFileTorrentDescriptor(
      input,
      {
        name: 'phase07.bin',
        private: true,
        pieceLength: 4,
      },
    )
    const first = descriptor.torrentFile
    const second = createSingleFileTorrent(input, {
      name: 'phase07.bin',
      private: true,
      pieceLength: 4,
    })

    expect([...first]).to.deep.equal([...second])
    expect(bytesToText(first)).to.include('phase07.bin')
    expect(bytesToText(first)).to.include('7:privatei1e')
    expect(descriptor.parsedTorrent).to.include({
      name: 'phase07.bin',
      length: 5,
      pieceLength: 4,
      lastPieceLength: 1,
      private: true,
    })
    expect(descriptor.parsedTorrent.infoHash)
      .to.match(/^[0-9a-f]{40}$/)
    expect(descriptor.parsedTorrent.infoHashBuffer)
      .to.have.length(20)
    expect(descriptor.parsedTorrent.pieces)
      .to.have.length(2)
    expect(descriptor.parsedTorrent.files)
      .to.deep.equal([{
        path: 'phase07.bin',
        name: 'phase07.bin',
        length: 5,
        offset: 0,
      }])
  })

  it('hashes every torrent piece with SHA-1', () => {
    const hashes = pieceHashes(
      Uint8Array.from({ length: 9 }, (_, i) => i),
      4,
    )
    expect(hashes.length).to.equal(60)
    expect(DEFAULT_PIECE_LENGTH).to.equal(256 * 1024)
  })

  it('rejects unsafe names and invalid piece lengths', () => {
    expect(() => createSingleFileTorrent(
      Uint8Array.of(1),
      {
        name: '../bad.bin',
      },
    )).to.throw('one safe file name')
    expect(() => createSingleFileTorrent(
      Uint8Array.of(1),
      {
        pieceLength: 0,
      },
    )).to.throw('positive safe integer')
  })
})
