// test/integration/webtorrent-real.test.js

const { expect } = require('chai')
const ContentIdentity = require(
  '../../lib/transfer/content-identity'
)
const TransferPersistence = require(
  '../../lib/transfer/persistence'
)
const MemStorage = require(
  '../../lib/storage/mem-storage'
)
const {
  createNodeWebTorrent,
} = require(
  '../../lib/transfer/webtorrent-runtime'
)

const CLIENT_OPTS = Object.freeze({
  tracker: false,
  dht: false,
  lsd: false,
  utPex: false,
  natUpnp: false,
  natPmp: false,
  utp: false,
})

const STAGE_TIMEOUT_MS = 8000

function makePayload(size) {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = (i * 31 + 17) & 0xff
  return bytes
}

function withStageTimeout(value, label, timeoutMs = STAGE_TIMEOUT_MS) {
  let timer = null
  return Promise.race([
    Promise.resolve(value),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(
          `${label} timed out after ${timeoutMs}ms`,
        ))
      }, timeoutMs)
    }),
  ]).finally(() => {
    if (timer)
      clearTimeout(timer)
  })
}

function createSharedStore(backing) {
  return class SharedChunkStore {
    constructor(chunkLength, opts = {}) {
      this.chunkLength = Number(chunkLength)
      this.length = Number(opts.length) || Infinity
      this.closed = false
    }
    put(index, value, done = () => {}) {
      if (this.closed) {
        queueMicrotask(() => {
          done(new Error('Store is closed'))
        })
        return
      }
      backing.set(
        index,
        Buffer.from(value),
      )
      queueMicrotask(() => done(null))
    }
    get(index, opts, done = () => {}) {
      if (typeof opts === 'function')
        return this.get(index, null, opts)
      if (this.closed) {
        queueMicrotask(() => {
          done(new Error('Store is closed'))
        })
        return
      }
      const stored = backing.get(index)
      if (!stored) {
        const err = new Error('Chunk not found')
        err.notFound = true
        queueMicrotask(() => done(err))
        return
      }
      const range = opts || {}
      const offset = Number(range.offset || 0)
      const length = range.length == null
        ? stored.length - offset
        : Number(range.length)
      const value = stored.slice(
        offset,
        offset + length,
      )
      queueMicrotask(() => {
        done(null, value)
      })
    }
    close(done = () => {}) {
      this.closed = true
      queueMicrotask(() => done(null))
    }
    destroy(done = () => {}) {
      this.closed = true
      backing.clear()
      queueMicrotask(() => done(null))
    }
  }
}

async function readWebStream(stream) {
  const chunks = []
  let size = 0

  if (stream &&
      typeof stream.getReader === 'function') {
    const reader = stream.getReader()
    while (true) {
      const next = await reader.read()
      if (next.done)
        break
      const chunk = Buffer.from(next.value)
      chunks.push(chunk)
      size += chunk.length
    }
  } else if (stream &&
      stream[Symbol.asyncIterator]) {
    for await (const value of stream) {
      const chunk = Buffer.from(value)
      chunks.push(chunk)
      size += chunk.length
    }
  } else {
    throw new Error(
      'WebTorrent stream is not readable',
    )
  }

  return new Uint8Array(
    Buffer.concat(chunks, size),
  )
}

async function stopAdapter(adapter, label) {
  if (!adapter)
    return
  try {
    await withStageTimeout(
      adapter.stop(),
      `${label} cleanup`,
      3000,
    )
  } catch (err) {
    if (!/destroy|closed/i.test(err.message))
      throw err
  }
}

describe('WebTorrent real package interoperability', function () {
  this.timeout(30000)

  it('moves, streams, verifies, and reopens a private Node transfer',
    async () => {
      const payload = makePayload(512 * 1024)
      const seedInput = Buffer.from(payload)
      const identity = ContentIdentity.fromBytes(
        payload,
      )
      const backing = new Map()
      const SharedStore = createSharedStore(backing)
      const storage = new MemStorage()
      const resume = {
        contentId: identity.id,
        path: 'phase07.bin',
        dir: '.',
        size: identity.size,
        hash: identity.hash,
      }

      const seeder = await createNodeWebTorrent({
        clientOpts: CLIENT_OPTS,
      })
      const firstPersistence =
        new TransferPersistence({
          storage,
          store: SharedStore,
          cacheSlots: 2,
        })
      const downloader =
        await createNodeWebTorrent({
          clientOpts: CLIENT_OPTS,
          persistence: firstPersistence,
          checkpointIntervalMs: 0,
        })
      let reopened = null

      try {
        const seeded = await withStageTimeout(
          seeder.seed(
            seedInput,
            {
              name: 'phase07.bin',
              private: true,
              announce: [],
            },
          ),
          'WebTorrent seed',
        )
        expect(seeded.torrent.torrentFile)
          .to.be.instanceOf(Uint8Array)
        const torrentFile = new Uint8Array(
          seeded.torrent.torrentFile,
        )
        resume.torrent = seeded.snapshot

        const started = process.hrtime.bigint()
        const added = await withStageTimeout(
          downloader.add(
            torrentFile,
            {
              private: true,
              announce: [],
              manualPeers: [
                seeder.peerAddress(),
              ],
              resume,
            },
          ),
          'WebTorrent initial metadata',
        )
        const received = await withStageTimeout(
          downloader.readFile(
            added.torrent,
          ),
          'WebTorrent initial transfer',
          12000,
        )
        const elapsedNs =
          process.hrtime.bigint() - started

        identity.assertMatches(received)
        expect(received).to.deep.equal(payload)
        expect(Number(elapsedNs)).to.be.greaterThan(0)

        const range = await withStageTimeout(
          readWebStream(
            downloader.streamRange(
              added.torrent,
              null,
              {
                start: 4096,
                end: 12287,
                maxBytes: 4096,
              },
            ),
          ),
          'WebTorrent range stream',
        )
        expect(range).to.deep.equal(
          payload.slice(4096, 8192),
        )

        const saved =
          await firstPersistence.checkpoint(
            identity.id,
            added.torrent,
            resume,
          )
        expect(saved.bitfield).to.be.an('array')
        expect(saved.bitfield.length)
          .to.be.greaterThan(0)
        expect(backing.size).to.be.greaterThan(0)

        await stopAdapter(
          downloader,
          'first downloader',
        )

        const reopenedPersistence =
          new TransferPersistence({
            storage,
            store: SharedStore,
            cacheSlots: 2,
          })
        reopened = await createNodeWebTorrent({
          clientOpts: CLIENT_OPTS,
          persistence: reopenedPersistence,
          checkpointIntervalMs: 0,
        })
        const resumed = await withStageTimeout(
          reopened.add(
            torrentFile,
            {
              private: true,
              announce: [],
              resume,
            },
          ),
          'WebTorrent resume metadata',
        )
        const reopenedBytes = await withStageTimeout(
          reopened.readFile(
            resumed.torrent,
          ),
          'WebTorrent resumed read',
        )

        identity.assertMatches(reopenedBytes)
        expect(reopenedBytes).to.deep.equal(payload)

        const record =
          await reopenedPersistence.load(
            identity.id,
          )
        expect(record.bitfield).to.deep.equal(
          saved.bitfield,
        )
      } finally {
        await stopAdapter(reopened, 'reopened downloader')
        await stopAdapter(downloader, 'first downloader')
        await stopAdapter(seeder, 'seeder')
      }
    })
})
