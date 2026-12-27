// test/unit/transfer/webtorrent-runtime.test.js

const { EventEmitter } = require('events')
const { expect } = require('chai')
const {
  WEBTORRENT_PEER_RANGE,
  WEBTORRENT_COMPAT,
  NODE_LISTEN_TIMEOUT_MS,
  ByteChunkStore,
  createPreloadedByteStore,
  loadWebTorrent,
  nodeListeningPort,
  waitForNodeListening,
  createNodeWebTorrent,
  createBrowserWebTorrent,
} = require(
  '../../../lib/transfer/webtorrent-runtime'
)

class FakeWebTorrent {}

function fakeTorrent(name = 'phase07.bin') {
  return {
    infoHash: 'a'.repeat(40),
    magnetURI:
      'magnet:?xt=urn:btih:' + 'a'.repeat(40),
    name,
    length: 6,
    pieceLength: 4,
    files: [{
      name,
      path: name,
      length: 6,
    }],
    addPeer() {
      return true
    },
  }
}

class ListeningWebTorrent extends EventEmitter {
  constructor() {
    super()
    this.listening = false
    this.torrentPort = 0
    queueMicrotask(() => {
      this.listening = true
      this.torrentPort = 49152
      this.emit('listening')
    })
  }
  destroy(done) {
    this.listening = false
    queueMicrotask(() => done(null))
  }
}

class ByteSeedNodeWebTorrent extends ListeningWebTorrent {
  constructor() {
    super()
    this.addCalls = []
  }
  add(id, opts, done) {
    this.addCalls.push({ id, opts })
    const torrent = fakeTorrent()
    queueMicrotask(() => done(torrent))
    return torrent
  }
  seed() {
    throw new Error('native seed must not run for byte input')
  }
}

class ByteSeedBrowserWebTorrent {
  constructor() {
    this.addCalls = []
  }
  add(id, opts, done) {
    this.addCalls.push({ id, opts })
    const torrent = fakeTorrent()
    queueMicrotask(() => done(torrent))
    return torrent
  }
  seed() {
    throw new Error('native seed must not run for byte input')
  }
  destroy(done) {
    queueMicrotask(() => done(null))
  }
}

class SilentWebTorrent extends EventEmitter {
  constructor() {
    super()
    this.listening = false
    this.torrentPort = 0
  }
  destroy(done) {
    queueMicrotask(() => done(null))
  }
}

function storePut(store, index, value) {
  return new Promise((resolve, reject) => {
    store.put(index, value, err => {
      if (err)
        reject(err)
      else
        resolve()
    })
  })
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

describe('WebTorrent optional runtime boundary', () => {
  it('pins the supported WebTorrent peer and byte-utility closure', () => {
    expect(WEBTORRENT_PEER_RANGE)
      .to.equal('2.8.5')
    expect(WEBTORRENT_COMPAT)
      .to.deep.equal({
        '@thaunknown/simple-peer': '10.1.1',
        '@thaunknown/simple-websocket': '9.1.4',
        '@thaunknown/thirty-two': '1.0.5',
        'create-torrent': '6.1.0',
        'magnet-uri': '7.0.7',
        'parse-torrent': '11.0.18',
        'uint8-util': '2.2.6',
      })
    expect(NODE_LISTEN_TIMEOUT_MS).to.equal(5000)
  })

  it('accepts an explicitly injected implementation', async () => {
    const type = await loadWebTorrent({
      WebTorrentType: FakeWebTorrent,
    })
    expect(type).to.equal(FakeWebTorrent)
  })

  it('unwraps an ESM default export lazily', async () => {
    let requested = null
    const type = await loadWebTorrent({
      importer: async name => {
        requested = name
        return {
          default: FakeWebTorrent,
        }
      },
    })
    expect(requested).to.equal('webtorrent')
    expect(type).to.equal(FakeWebTorrent)
  })

  it('fails clearly when the optional peer is absent', async () => {
    let err = null
    try {
      await loadWebTorrent({
        importer: async () => {
          throw new Error('missing')
        },
      })
    } catch (cause) {
      err = cause
    }
    expect(err).to.be.instanceOf(Error)
    expect(err.code).to.equal('NEWK_WEBTORRENT_MISSING')
    expect(err.message).to.include('webtorrent@2.8.5')
  })

  it('recognizes only a real Node listening port', () => {
    expect(nodeListeningPort({
      listening: true,
      torrentPort: 43000,
    })).to.equal(43000)
    expect(nodeListeningPort({
      listening: false,
      torrentPort: 43000,
    })).to.equal(0)
  })

  it('waits for the Node client listening lifecycle', async () => {
    const client = new ListeningWebTorrent()
    const port = await waitForNodeListening(client, 50)
    expect(port).to.equal(49152)
  })

  it('bounds a missing Node listening lifecycle', async () => {
    const client = new SilentWebTorrent()
    let error = null
    try {
      await waitForNodeListening(client, 5)
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include(
      'did not start listening after 5ms',
    )
  })

  it('implements a writable abstract chunk store', async () => {
    const store = new ByteChunkStore(4, {
      length: 6,
    })
    expect(store.chunkLength).to.equal(4)
    await storePut(
      store,
      0,
      Uint8Array.of(1, 2, 3, 4),
    )
    const full = await storeGet(store, 0)
    const range = await storeGet(
      store,
      0,
      {
        offset: 1,
        length: 2,
      },
    )
    expect([...full]).to.deep.equal([1, 2, 3, 4])
    expect([...range]).to.deep.equal([2, 3])
  })

  it('preloads exact torrent pieces before add readiness', async () => {
    const store = createPreloadedByteStore(
      Uint8Array.of(1, 2, 3, 4, 5, 6),
      4,
    )
    expect(store).to.be.instanceOf(ByteChunkStore)
    expect([...await storeGet(store, 0)])
      .to.deep.equal([1, 2, 3, 4])
    expect([...await storeGet(store, 1)])
      .to.deep.equal([5, 6])
  })

  it('creates an explicit Node adapter', async () => {
    const adapter = await createNodeWebTorrent({
      WebTorrentType: ListeningWebTorrent,
    })
    expect(adapter.kind).to.equal('node')
    expect(adapter.WebTorrentType).to.equal(ListeningWebTorrent)
    expect(adapter.capabilities).to.include({
      dht: true,
      tcp: true,
      udp: true,
    })
    await adapter.start()
    expect(adapter.peerAddress()).to.equal('127.0.0.1:49152')
    await adapter.stop()
  })

  it('routes Node byte seeds through parsed preloaded add', async () => {
    const adapter = await createNodeWebTorrent({
      WebTorrentType: ByteSeedNodeWebTorrent,
    })
    const result = await adapter.seed(
      Uint8Array.of(1, 2, 3, 4, 5, 6),
      {
        name: 'phase07.bin',
        private: true,
        pieceLength: 4,
      },
    )
    const call = adapter.client.addCalls[0]
    expect(call.id).to.include({
      name: 'phase07.bin',
      length: 6,
      pieceLength: 4,
      private: true,
    })
    expect(call.id.infoHash).to.match(/^[0-9a-f]{40}$/)
    expect(call.id.infoHashBuffer).to.have.length(20)
    expect(call.opts.preloadedStore)
      .to.be.instanceOf(ByteChunkStore)
    expect(call.opts).to.include({
      private: true,
      skipVerify: true,
      storeCacheSlots: 0,
    })
    expect(call.opts).to.not.have.property('name')
    expect(call.opts).to.not.have.property('pieceLength')
    expect([
      ...await storeGet(call.opts.preloadedStore, 0),
    ]).to.deep.equal([1, 2, 3, 4])
    expect([
      ...await storeGet(call.opts.preloadedStore, 1),
    ]).to.deep.equal([5, 6])
    expect(result.snapshot.name).to.equal('phase07.bin')
    await adapter.stop()
  })

  it('fails Node adapter start when listening never arrives', async () => {
    const adapter = await createNodeWebTorrent({
      WebTorrentType: SilentWebTorrent,
      listenTimeoutMs: 5,
    })
    let error = null
    try {
      await adapter.start()
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.include(
      'did not start listening after 5ms',
    )
    expect(adapter.started).to.equal(false)
  })

  it('creates an explicit browser adapter', async () => {
    const adapter = await createBrowserWebTorrent({
      WebTorrentType: FakeWebTorrent,
    })
    expect(adapter.kind).to.equal('browser')
    expect(adapter.WebTorrentType).to.equal(FakeWebTorrent)
    expect(adapter.capabilities).to.include({
      dht: false,
      tcp: false,
      udp: false,
      webrtc: true,
    })
  })

  it('routes browser byte seeds through parsed preloaded add', async () => {
    const adapter = await createBrowserWebTorrent({
      WebTorrentType: ByteSeedBrowserWebTorrent,
    })
    const result = await adapter.seed(
      Uint8Array.of(1, 2, 3, 4, 5, 6),
      {
        name: 'phase07.bin',
        private: true,
        pieceLength: 4,
      },
    )
    const call = adapter.client.addCalls[0]
    expect(call.id).to.include({
      name: 'phase07.bin',
      length: 6,
      pieceLength: 4,
      private: true,
    })
    expect(call.id.infoHash).to.match(/^[0-9a-f]{40}$/)
    expect(call.opts.preloadedStore)
      .to.be.instanceOf(ByteChunkStore)
    expect(call.opts.skipVerify).to.equal(true)
    expect(result.snapshot.name).to.equal('phase07.bin')
    await adapter.stop()
  })
})
