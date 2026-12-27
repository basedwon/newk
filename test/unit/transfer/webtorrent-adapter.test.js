// test/unit/transfer/webtorrent-adapter.test.js

const { EventEmitter } = require('events')
const { expect } = require('chai')
const {
  WebTorrentAdapter,
  BrowserWebTorrentAdapter,
  NodeWebTorrentAdapter,
  PreloadedByteStore,
} = require(
  '../../../lib/transfer/webtorrent-adapter'
)

function fakeFile(path = 'file.bin') {
  return {
    name: path,
    path,
    length: 3,
    async arrayBuffer() {
      return Uint8Array.from([1, 2, 3]).buffer
    },
    stream(opts = {}) {
      return {
        kind: 'stream',
        opts,
      }
    },
  }
}

function fakeTorrent(path = 'file.bin') {
  return {
    infoHash: 'a'.repeat(40),
    magnetURI: 'magnet:?xt=urn:btih:' + 'a'.repeat(40),
    name: path,
    length: 3,
    files: [fakeFile(path)],
  }
}

function storeGet(store, index, opts = null) {
  return new Promise((resolve, reject) => {
    store.get(index, opts, (err, value) => {
      if (err)
        reject(err)
      else
        resolve(value)
    })
  })
}

class FakeWebTorrent {
  constructor(opts = {}) {
    this.opts = opts
    this.destroyed = false
    this.removed = []
  }
  seed(input, opts, done) {
    this.seedInput = input
    this.seedOpts = opts
    const torrent = fakeTorrent('seed.bin')
    done(torrent)
    return torrent
  }
  add(id, opts, done) {
    this.addId = id
    this.addOpts = opts
    const torrent = fakeTorrent('add.bin')
    done(torrent)
    return torrent
  }
  remove(id, opts, done) {
    this.removed.push({ id, opts })
    done(null)
  }
  destroy(done) {
    this.destroyed = true
    done(null)
  }
}

class FailingWebTorrent extends FakeWebTorrent {
  seed() {
    const torrent = new EventEmitter()
    queueMicrotask(() => {
      torrent.emit('error', new Error('seed failed'))
    })
    return torrent
  }
  add() {
    const torrent = new EventEmitter()
    queueMicrotask(() => {
      torrent.emit('error', new Error('add failed'))
    })
    return torrent
  }
}

describe('WebTorrent transfer adapter', () => {
  it('requires an explicit WebTorrent implementation', async () => {
    const adapter = new WebTorrentAdapter()
    let error = null
    try {
      await adapter.start()
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include('injected WebTorrentType')
  })

  it('owns a lazily created client', async () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FakeWebTorrent,
      clientOpts: {
        tracker: false,
      },
    })
    await adapter.start()
    expect(adapter.client.opts.tracker).to.equal(false)
    expect(adapter.status()).to.include({
      started: true,
      ownsClient: true,
    })
    const client = adapter.client
    await adapter.stop()
    expect(client.destroyed).to.equal(true)
    expect(adapter.client).to.equal(null)
  })

  it('seeds and returns portable torrent metadata', async () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FakeWebTorrent,
    })
    const result = await adapter.seed(
      Uint8Array.of(1, 2, 3),
    )
    expect(result.snapshot.infoHash).to.equal(
      'a'.repeat(40),
    )
    expect(result.snapshot.files).to.deep.equal([
      {
        name: 'seed.bin',
        path: 'seed.bin',
        size: 3,
      },
    ])
  })

  it('preloads byte seeds instead of copying through torrent.load',
    async () => {
      const input = Uint8Array.of(
        1, 2, 3, 4, 5, 6,
      )
      const adapter = new WebTorrentAdapter({
        WebTorrentType: FakeWebTorrent,
      })
      await adapter.seed(input)

      const store = adapter.client.seedOpts.preloadedStore
      expect(store).to.be.instanceOf(PreloadedByteStore)
      expect(adapter.client.seedOpts.storeCacheSlots)
        .to.equal(0)

      store.setPieceLength(4)
      const first = await storeGet(store, 0)
      const last = await storeGet(store, 1)
      const range = await storeGet(
        store,
        0,
        {
          offset: 1,
          length: 2,
        },
      )
      expect([...first]).to.deep.equal([1, 2, 3, 4])
      expect([...last]).to.deep.equal([5, 6])
      expect([...range]).to.deep.equal([2, 3])
    })

  it('rejects a seed error before the ready callback', async () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FailingWebTorrent,
    })
    let error = null
    try {
      await adapter.seed(Uint8Array.of(1))
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.equal('seed failed')
    await adapter.stop()
  })

  it('adds a torrent without leaking client ownership', async () => {
    const client = new FakeWebTorrent()
    const adapter = new WebTorrentAdapter({ client })
    const result = await adapter.add('magnet:test')
    expect(result.snapshot.name).to.equal('add.bin')
    await adapter.stop()
    expect(client.destroyed).to.equal(false)
  })

  it('rejects an add error before the ready callback', async () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FailingWebTorrent,
    })
    let error = null
    try {
      await adapter.add('magnet:test')
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.equal('add failed')
    await adapter.stop()
  })

  it('reads torrent files through ArrayBuffer bytes', async () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FakeWebTorrent,
    })
    const bytes = await adapter.readFile(
      fakeTorrent(),
      'file.bin',
    )
    expect([...bytes]).to.deep.equal([1, 2, 3])
  })

  it('exposes the W3C streaming boundary', () => {
    const adapter = new WebTorrentAdapter({
      WebTorrentType: FakeWebTorrent,
    })
    const stream = adapter.streamFile(
      fakeTorrent(),
      'file.bin',
      {
        start: 1,
      },
    )
    expect(stream).to.deep.equal({
      kind: 'stream',
      opts: {
        start: 1,
      },
    })
  })

  it('removes a torrent through the isolated client', async () => {
    const client = new FakeWebTorrent()
    const adapter = new WebTorrentAdapter({ client })
    await adapter.remove('abc', {
      destroyStore: true,
    })
    expect(client.removed).to.deep.equal([
      {
        id: 'abc',
        opts: {
          destroyStore: true,
        },
      },
    ])
  })

  it('keeps browser discovery capabilities explicit', () => {
    const adapter = new BrowserWebTorrentAdapter()
    expect(adapter.status().capabilities).to.include({
      webtorrent: true,
      streaming: true,
      dht: false,
      tcp: false,
      udp: false,
      webrtc: true,
    })
  })

  it('keeps Node transport capabilities separate', () => {
    const adapter = new NodeWebTorrentAdapter()
    expect(adapter.status().capabilities).to.include({
      webtorrent: true,
      dht: true,
      tcp: true,
      udp: true,
      webrtc: false,
    })
  })
})
