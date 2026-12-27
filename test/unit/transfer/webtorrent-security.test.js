// test/unit/transfer/webtorrent-security.test.js

const { expect } = require('chai')
const ContentIdentity = require(
  '../../../lib/transfer/content-identity'
)
const TransferRouter = require(
  '../../../lib/transfer/router'
)

function bytes(value = 'abc') {
  return new TextEncoder().encode(value)
}

function snapshot(value = bytes()) {
  return {
    infoHash: 'a'.repeat(40),
    magnetURI:
      'magnet:?xt=urn:btih:' + 'a'.repeat(40) +
      '&tr=wss%3A%2F%2Fevil.example',
    name: 'secret.bin',
    length: value.byteLength,
    files: [{
      name: 'file.bin',
      path: 'file.bin',
      size: value.byteLength,
    }],
  }
}

function payload(value = bytes(), overrides = {}) {
  const torrent = snapshot(value)
  const identity = ContentIdentity.fromBytes(
    value,
    {
      torrent,
    },
  )
  return {
    path: 'file.bin',
    dir: '.',
    content: identity.toJSON(),
    torrent,
    ...overrides,
  }
}

class FakeFileSystem {
  constructor(value = bytes()) {
    this.value = value
    this.writes = []
  }
  async read() {
    return this.value
  }
  async write(path, value, opts) {
    this.writes.push({
      path,
      value: new Uint8Array(value),
      opts,
    })
    return true
  }
}

class FakeWebTorrent {
  constructor(value = bytes()) {
    this.value = value
    this.capabilities = {
      webtorrent: true,
      streaming: true,
    }
    this.seedOpts = null
    this.addCalls = []
    this.removes = []
    this.failures = []
    this.pendingAdd = false
  }
  async seed(input, opts) {
    this.seedOpts = opts
    return {
      torrent: {},
      snapshot: snapshot(new Uint8Array(input)),
    }
  }
  async add(id, opts) {
    this.addCalls.push({ id, opts })
    if (this.pendingAdd)
      return new Promise(() => {})
    const value = this.value
    return {
      snapshot: snapshot(value),
      torrent: {
        files: [{
          name: 'file.bin',
          path: 'file.bin',
          length: value.byteLength,
          async arrayBuffer() {
            return value.buffer.slice(
              value.byteOffset,
              value.byteOffset + value.byteLength,
            )
          },
        }],
      },
    }
  }
  async readFile(torrent) {
    const buffer =
      await torrent.files[0].arrayBuffer()
    return new Uint8Array(buffer)
  }
  async remove(id, opts) {
    this.removes.push({ id, opts })
    return true
  }
  async failResume(contentId, err) {
    this.failures.push({ contentId, err })
  }
}

describe('WebTorrent security and privacy integration', () => {
  it('sends only compact torrent metadata and stops seeding', async () => {
    const fs = new FakeFileSystem()
    const webtorrent = new FakeWebTorrent()
    const newk = {
      sent: null,
      async send(peer, action, data) {
        this.sent = { peer, action, data }
        return { ok: true }
      },
    }
    const router = new TransferRouter({
      newk,
      fs,
      webtorrent,
      allowSwarm: true,
      webtorrentPolicy: {
        trackers: ['wss://tracker.example/announce'],
      },
    })

    const out = await router.putWebTorrent(
      'bob',
      'file.bin',
    )

    expect(out.ok).to.equal(true)
    expect(webtorrent.seedOpts.private).to.equal(true)
    expect(webtorrent.seedOpts.announce).to.deep.equal([
      'wss://tracker.example/announce',
    ])
    expect(newk.sent.data.torrent)
      .not.to.have.property('magnetURI')
    expect(newk.sent.data.torrent)
      .not.to.have.property('name')
    expect(webtorrent.removes).to.have.length(1)
    expect(webtorrent.removes[0].id)
      .to.equal('a'.repeat(40))
  })

  it('ignores remote WebTorrent options on receive', async () => {
    const fs = new FakeFileSystem()
    const webtorrent = new FakeWebTorrent()
    const router = new TransferRouter({
      fs,
      webtorrent,
      allowSwarm: true,
      webtorrentPolicy: {
        trackers: ['wss://tracker.example/announce'],
      },
    })
    const data = payload()
    data.webtorrent = {
      private: false,
      announce: ['wss://evil.example/announce'],
      skipVerify: true,
    }

    const out = await router.handleOffer(
      data,
      { src: 'alice' },
    )

    expect(out.ok).to.equal(true)
    expect(webtorrent.addCalls).to.have.length(1)
    const call = webtorrent.addCalls[0]
    expect(call.id).to.equal('a'.repeat(40))
    expect(call.opts.private).to.equal(true)
    expect(call.opts.announce).to.deep.equal([
      'wss://tracker.example/announce',
    ])
    expect(call.opts).not.to.have.property('skipVerify')
    expect(webtorrent.removes).to.have.length(1)
  })

  it('rejects malicious metadata before joining a swarm', async () => {
    const webtorrent = new FakeWebTorrent()
    const router = new TransferRouter({
      fs: new FakeFileSystem(),
      webtorrent,
      allowSwarm: true,
    })
    const data = payload()
    data.torrent = {
      ...data.torrent,
      length: 4,
    }

    let error = null
    try {
      await router.handleOffer(
        data,
        { src: 'alice' },
      )
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('length does not match')
    expect(webtorrent.addCalls).to.have.length(0)
  })

  it('rejects a peer outside the local admission policy', async () => {
    const webtorrent = new FakeWebTorrent()
    const router = new TransferRouter({
      fs: new FakeFileSystem(),
      webtorrent,
      allowSwarm: true,
      webtorrentPolicy: {
        allowedPeers: ['alice'],
      },
    })

    let error = null
    try {
      await router.handleOffer(
        payload(),
        { src: 'mallory' },
      )
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('not allowed')
    expect(webtorrent.addCalls).to.have.length(0)
  })

  it('fails a stalled metadata lookup through policy timeout', async () => {
    const webtorrent = new FakeWebTorrent()
    webtorrent.pendingAdd = true
    const router = new TransferRouter({
      fs: new FakeFileSystem(),
      webtorrent,
      allowSwarm: true,
      webtorrentPolicy: {
        metadataTimeoutMs: 5,
      },
    })

    let error = null
    try {
      await router.handleOffer(
        payload(),
        { src: 'alice' },
      )
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('metadata timed out')
    expect(webtorrent.failures).to.have.length(1)
  })
})
