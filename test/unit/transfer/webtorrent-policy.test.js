// test/unit/transfer/webtorrent-policy.test.js

const { expect } = require('chai')
const WebTorrentPolicy = require(
  '../../../lib/transfer/webtorrent-policy'
)
const {
  DISCOVERY,
  normalizeTrackers,
} = WebTorrentPolicy

function offer(overrides = {}) {
  return {
    infoHash: 'a'.repeat(40),
    magnetURI:
      'magnet:?xt=urn:btih:' + 'a'.repeat(40) +
      '&tr=wss%3A%2F%2Fevil.example',
    name: 'secret-name.bin',
    length: 3,
    files: [{
      name: 'file.bin',
      path: 'file.bin',
      size: 3,
    }],
    ...overrides,
  }
}

function content(overrides = {}) {
  return {
    size: 3,
    torrent: {
      infoHash: 'a'.repeat(40),
    },
    ...overrides,
  }
}

describe('WebTorrent privacy and discovery policy', () => {
  it('defaults to a private swarm without hidden trackers', () => {
    const policy = new WebTorrentPolicy()
    expect(policy.torrentOptions()).to.deep.equal({
      private: true,
      announce: [],
    })
    expect(policy.status()).to.include({
      mode: DISCOVERY.PRIVATE,
      private: true,
      trackerCount: 0,
    })
  })

  it('uses only locally configured trusted trackers', () => {
    const policy = new WebTorrentPolicy({
      trackers: [
        'wss://tracker.example/announce',
        'wss://tracker.example/announce',
      ],
    })
    const opts = policy.torrentOptions({
      private: false,
      announce: ['wss://evil.example/announce'],
    })
    expect(opts.private).to.equal(true)
    expect(opts.announce).to.deep.equal([
      'wss://tracker.example/announce',
    ])
  })

  it('makes public discovery an explicit opt-in', () => {
    const policy = new WebTorrentPolicy({
      mode: DISCOVERY.PUBLIC,
      useDefaultTrackers: true,
    })
    const opts = policy.torrentOptions()
    expect(opts.private).to.equal(false)
    expect(opts).not.to.have.property('announce')
  })

  it('rejects tracker protocols outside the allowed surface', () => {
    expect(() => {
      normalizeTrackers('file:///tmp/tracker')
    }).to.throw('Unsupported WebTorrent tracker protocol')
  })

  it('rejects credentials embedded in tracker URLs', () => {
    expect(() => {
      normalizeTrackers('wss://user:pass@tracker.example/')
    }).to.throw('credentials are not allowed')
  })

  it('strips magnet and name metadata from network offers', () => {
    const policy = new WebTorrentPolicy()
    expect(policy.offerSnapshot(offer())).to.deep.equal({
      infoHash: 'a'.repeat(40),
      infoHashV2: null,
      length: 3,
      files: [{
        path: 'file.bin',
        size: 3,
      }],
    })
  })

  it('rejects magnet-only metadata as an untrusted locator', () => {
    const policy = new WebTorrentPolicy()
    expect(() => {
      policy.offerSnapshot({
        magnetURI: 'magnet:?xt=urn:btih:' + 'a'.repeat(40),
      })
    }).to.throw('requires an info hash')
  })

  it('rejects metadata whose length disagrees with content', () => {
    const policy = new WebTorrentPolicy()
    expect(() => {
      policy.assertOffer(
        content(),
        offer({ length: 4 }),
        'file.bin',
      )
    }).to.throw('length does not match content')
  })

  it('rejects multi-file expansion beyond local policy', () => {
    const policy = new WebTorrentPolicy()
    const torrent = offer({
      files: [
        { path: 'a.bin', size: 1 },
        { path: 'b.bin', size: 2 },
      ],
    })
    expect(() => {
      policy.assertOffer(
        content(),
        torrent,
        'file.bin',
      )
    }).to.throw('file-count policy')
  })

  it('rejects torrent path traversal before storage work', () => {
    const policy = new WebTorrentPolicy()
    const torrent = offer({
      files: [{
        path: '../escape.bin',
        size: 3,
      }],
    })
    expect(() => {
      policy.assertOffer(
        content(),
        torrent,
        'file.bin',
      )
    }).to.throw('unsafe traversal')
  })

  it('enforces local peer admission independently of swarm data', async () => {
    const policy = new WebTorrentPolicy({
      allowedPeers: ['alice'],
      allowPeer: async peer => peer === 'alice',
    })
    expect(await policy.assertPeer('alice')).to.equal('alice')

    let error = null
    try {
      await policy.assertPeer('mallory')
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('not allowed')
  })

  it('bounds policy-controlled waits without hiding timeouts', async () => {
    const policy = new WebTorrentPolicy({
      transferTimeoutMs: 5,
    })
    let error = null
    try {
      await policy.withTimeout(
        new Promise(() => {}),
        'WebTorrent transfer',
      )
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('timed out')
  })
})
