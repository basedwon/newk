// test/unit/transfer/webtorrent-manual-peer.test.js

const { EventEmitter } = require('events')
const { expect } = require('chai')
const {
  WebTorrentAdapter,
  NodeWebTorrentAdapter,
} = require(
  '../../../lib/transfer/webtorrent-adapter'
)

function fakeTorrent(opts = {}) {
  const torrent = new EventEmitter()
  torrent.infoHash = opts.infoHash || null
  torrent.magnetURI = null
  torrent.name = 'manual.bin'
  torrent.length = 3
  torrent.files = []
  torrent.peers = []
  torrent.addPeer = peer => {
    if (!torrent.infoHash) {
      throw new Error(
        'addPeer() must not be called before the infoHash event',
      )
    }
    torrent.peers.push(peer)
    return true
  }
  return torrent
}

class PendingWebTorrent {
  constructor(opts = {}) {
    this.opts = opts
    this.torrentPort = 6881
    this.pending = null
    this.addOpts = null
  }
  add(id, opts, done) {
    this.id = id
    this.addOpts = opts
    const torrent = fakeTorrent({
      infoHash: this.opts.infoHash,
    })
    this.pending = {
      torrent,
      done,
    }
    return torrent
  }
  announceInfoHash(value = 'a'.repeat(40)) {
    this.pending.torrent.infoHash = value
    this.pending.torrent.emit('infoHash', value)
  }
  finish() {
    this.pending.done(this.pending.torrent)
  }
}

describe('WebTorrent manual peer bootstrap', () => {
  it('attaches trusted peers after infoHash and before readiness',
    async () => {
      const client = new PendingWebTorrent()
      const adapter = new WebTorrentAdapter({
        client,
      })
      const pending = adapter.add(
        'a'.repeat(40),
        {
          manualPeers: [
            '127.0.0.1:6881',
          ],
        },
      )

      await Promise.resolve()

      expect(client.pending.torrent.peers).to.deep.equal([])
      expect(client.addOpts).not.to.have.property(
        'manualPeers',
      )

      client.announceInfoHash()
      expect(client.pending.torrent.peers).to.deep.equal([
        '127.0.0.1:6881',
      ])

      client.finish()
      const result = await pending
      expect(result.snapshot.infoHash).to.equal(
        'a'.repeat(40),
      )
    })

  it('attaches immediately when infoHash is already known',
    async () => {
      const client = new PendingWebTorrent({
        infoHash: 'a'.repeat(40),
      })
      const adapter = new WebTorrentAdapter({
        client,
      })
      const pending = adapter.add(
        'a'.repeat(40),
        {
          manualPeers: '127.0.0.1:7000',
        },
      )

      await Promise.resolve()

      expect(client.pending.torrent.peers).to.deep.equal([
        '127.0.0.1:7000',
      ])
      client.finish()
      await pending
    })

  it('exposes the local Node listening address explicitly', () => {
    const adapter = new NodeWebTorrentAdapter({
      client: {
        torrentPort: 6881,
      },
    })
    expect(adapter.peerAddress()).to.equal(
      '127.0.0.1:6881',
    )
    expect(adapter.peerAddress('localhost')).to.equal(
      'localhost:6881',
    )
  })
})
