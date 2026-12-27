// test/unit/transfer/webtorrent-persistence.test.js

const { expect } = require('chai')
const { Events } = require('../../../lib/utils')
const MemStorage = require(
  '../../../lib/storage/mem-storage'
)
const TransferPersistence = require(
  '../../../lib/transfer/persistence'
)
const {
  WebTorrentAdapter,
} = require(
  '../../../lib/transfer/webtorrent-adapter'
)

const CONTENT_ID = `newk:sha256:${'a'.repeat(64)}:6`

function turn() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function fakeTorrent(opts = {}) {
  const events = new Events()
  return {
    infoHash: 'b'.repeat(40),
    magnetURI: 'magnet:test',
    name: 'movie.bin',
    length: opts.length == null ? 6 : opts.length,
    downloaded: opts.downloaded == null
      ? 3
      : opts.downloaded,
    progress: opts.progress == null
      ? 0.5
      : opts.progress,
    done: opts.done === true,
    bitfield: {
      buffer: Uint8Array.from(
        opts.bitfield || [0x80],
      ),
    },
    pieces: [{}, {}, {}, {}, {}, {}],
    files: [{
      name: 'movie.bin',
      path: 'movie.bin',
      length: 6,
      stream(streamOpts = {}) {
        return {
          streamOpts,
        }
      },
      async arrayBuffer() {
        return Uint8Array.from([
          1,
          2,
          3,
          4,
          5,
          6,
        ]).buffer
      },
    }],
    on(name, fn) {
      events.on(name, fn)
      return this
    },
    emit(name, ...args) {
      events.emit(name, ...args)
      return this
    },
  }
}

class FakeWebTorrent {
  constructor() {
    this.removed = []
    this.torrent = fakeTorrent()
  }
  add(id, opts, done) {
    this.addId = id
    this.addOpts = opts
    done(this.torrent)
    return this.torrent
  }
  remove(id, opts, done) {
    this.removed.push({
      id,
      opts,
    })
    done(null)
  }
  destroy(done) {
    done(null)
  }
}

function persistence(opts = {}) {
  const storage = opts.storage || new MemStorage({
    data: opts.data || new Map(),
  })
  return new TransferPersistence({
    storage,
    store: opts.store || null,
    cacheSlots: opts.cacheSlots == null
      ? 4
      : opts.cacheSlots,
  })
}

describe('WebTorrent persistence and resume', () => {
  it('keeps persistence optional', async () => {
    const state = new TransferPersistence()
    expect(state.status()).to.deep.equal({
      enabled: false,
      cacheSlots: 20,
      hasStore: false,
    })
    expect(await state.prepare(CONTENT_ID, {
      private: true,
    })).to.deep.equal({
      private: true,
    })
  })

  it('restores verified piece state with bounded cache policy', async () => {
    function ChunkStore() {}
    const state = persistence({
      store: ChunkStore,
      cacheSlots: 3,
    })
    await state.begin(CONTENT_ID)
    await state.checkpoint(
      CONTENT_ID,
      fakeTorrent({
        bitfield: [0xa0],
      }),
    )

    const opts = await state.prepare(CONTENT_ID, {})
    expect([...opts.bitfield]).to.deep.equal([0xa0])
    expect(opts.store).to.equal(ChunkStore)
    expect(opts.storeCacheSlots).to.equal(3)
    expect(opts.destroyStoreOnDestroy).to.equal(false)
    expect(opts.skipVerify).to.equal(false)
  })

  it('keeps partial checkpoints across persistence restarts', async () => {
    const data = new Map()
    const first = persistence({ data })
    await first.begin(CONTENT_ID, {
      path: 'movie.bin',
    })
    await first.checkpoint(
      CONTENT_ID,
      fakeTorrent({
        downloaded: 3,
        progress: 0.5,
        bitfield: [0x80],
      }),
    )

    const second = persistence({ data })
    const record = await second.load(CONTENT_ID)
    expect(record).to.include({
      contentId: CONTENT_ID,
      path: 'movie.bin',
      state: 'partial',
      downloaded: 3,
      progress: 0.5,
    })
    expect(record.bitfield).to.deep.equal([0x80])
  })

  it('separates downloaded data from canonical completion', async () => {
    const state = persistence()
    await state.begin(CONTENT_ID)
    const record = await state.checkpoint(
      CONTENT_ID,
      fakeTorrent({
        downloaded: 6,
        progress: 1,
        done: true,
        bitfield: [0xfc],
      }),
    )
    expect(record.state).to.equal('downloaded')
    expect(record.verified).not.to.equal(true)
  })

  it('passes durable resume state through the adapter', async () => {
    const data = new Map()
    const state = persistence({ data })
    await state.begin(CONTENT_ID)
    await state.checkpoint(
      CONTENT_ID,
      fakeTorrent({
        bitfield: [0xc0],
      }),
    )
    const client = new FakeWebTorrent()
    const adapter = new WebTorrentAdapter({
      client,
      persistence: state,
      checkpointIntervalMs: 0,
    })

    await adapter.add('magnet:test', {
      resume: {
        contentId: CONTENT_ID,
        path: 'movie.bin',
      },
    })
    expect(adapter.capabilities.resume).to.equal(true)
    expect([...client.addOpts.bitfield])
      .to.deep.equal([0xc0])
    expect(client.addOpts.storeCacheSlots).to.equal(4)
    expect(client.addOpts.destroyStoreOnDestroy)
      .to.equal(false)
  })

  it('bounds ranged streaming without buffering the file', () => {
    const adapter = new WebTorrentAdapter()
    const stream = adapter.streamRange(
      fakeTorrent(),
      'movie.bin',
      {
        start: 2,
        end: 5,
        maxBytes: 2,
      },
    )
    expect(stream.streamOpts).to.deep.equal({
      start: 2,
      end: 3,
    })
  })

  it('marks completion only after Newk verification', async () => {
    const state = persistence()
    const torrent = fakeTorrent({
      downloaded: 6,
      progress: 1,
      done: true,
      bitfield: [0xfc],
    })
    const adapter = new WebTorrentAdapter({
      client: new FakeWebTorrent(),
      persistence: state,
    })
    await state.begin(CONTENT_ID)
    const record = await adapter.completeResume(
      CONTENT_ID,
      torrent,
      {
        verified: true,
        hash: 'a'.repeat(64),
      },
    )
    expect(record).to.include({
      state: 'complete',
      verified: true,
      hash: 'a'.repeat(64),
    })
  })

  it('purges saved pieces only on explicit cleanup', async () => {
    const state = persistence()
    await state.begin(CONTENT_ID)
    const client = new FakeWebTorrent()
    const adapter = new WebTorrentAdapter({
      client,
      persistence: state,
    })
    await adapter.remove('magnet:test', {
      contentId: CONTENT_ID,
      purge: true,
    })
    await turn()

    expect(client.removed).to.deep.equal([{
      id: 'magnet:test',
      opts: {
        destroyStore: true,
      },
    }])
    expect(await state.load(CONTENT_ID)).to.equal(null)
  })
})
