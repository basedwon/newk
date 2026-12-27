// lib/transfer/webtorrent-runtime.js

const { isBytes, toBytes } = require('../bytes')
const TransferPersistence = require('./persistence')
const WebTorrentPolicy = require('./webtorrent-policy')
const {
  BrowserWebTorrentAdapter,
  NodeWebTorrentAdapter,
} = require('./webtorrent-adapter')
const {
  createSingleFileTorrentDescriptor,
  normalizePieceLength,
} = require('./torrent-metadata')

const {
  WEBTORRENT_VERSION,
  WEBTORRENT_COMPAT,
} = require('./webtorrent-compat')

const WEBTORRENT_PEER_RANGE = WEBTORRENT_VERSION
const NODE_LISTEN_TIMEOUT_MS = 5000

async function defaultImporter(name) {
  return import(name)
}

function resolveType(mod) {
  const value = mod &&
    (mod.default || mod.WebTorrent || mod)
  if (typeof value !== 'function') {
    throw new Error(
      'Optional WebTorrent peer did not export a constructor',
    )
  }
  return value
}

function nodeListeningPort(client) {
  if (!client || client.listening !== true)
    return 0

  let port = Number(client.torrentPort || 0)
  if (!port && typeof client.address === 'function') {
    const address = client.address()
    port = Number(address && address.port || 0)
  }
  return Number.isSafeInteger(port) && port > 0
    ? port
    : 0
}

function waitForNodeListening(
  client,
  timeoutMs = NODE_LISTEN_TIMEOUT_MS,
) {
  const port = nodeListeningPort(client)
  if (port)
    return Promise.resolve(port)
  if (!client || typeof client.once !== 'function') {
    return Promise.reject(new Error(
      'WebTorrent Node client does not expose listening events',
    ))
  }

  const ms = Number(timeoutMs)
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    return Promise.reject(new TypeError(
      'WebTorrent Node listen timeout must be positive',
    ))
  }

  return new Promise((resolve, reject) => {
    let timer = null
    const cleanup = () => {
      if (timer)
        clearTimeout(timer)
      client.removeListener('listening', onListening)
      client.removeListener('error', onError)
    }
    const finish = (err, value) => {
      cleanup()
      if (err)
        reject(err)
      else
        resolve(value)
    }
    const onListening = () => {
      const readyPort = nodeListeningPort(client)
      if (!readyPort) {
        finish(new Error(
          'WebTorrent Node client listened without a torrent port',
        ))
        return
      }
      finish(null, readyPort)
    }
    const onError = err => finish(err)

    client.once('listening', onListening)
    client.once('error', onError)
    timer = setTimeout(() => {
      finish(new Error(
        `WebTorrent Node client did not start listening after ${ms}ms`,
      ))
    }, ms)
  })
}

class ByteChunkStore {
  constructor(chunkLength, opts = {}) {
    const length = Number(chunkLength)
    if (!Number.isSafeInteger(length) || length <= 0) {
      throw new TypeError(
        'WebTorrent byte store requires positive chunk length',
      )
    }
    this.chunkLength = length
    this.length = Number(opts.length || 0)
    this.chunks = new Map()
    this.closed = false
  }
  put(index, value, done = () => {}) {
    if (this.closed) {
      queueMicrotask(() => {
        done(new Error('WebTorrent byte store is closed'))
      })
      return
    }
    this.chunks.set(
      Number(index),
      Uint8Array.from(toBytes(value)),
    )
    queueMicrotask(() => done(null))
  }
  get(index, opts, done = () => {}) {
    if (typeof opts === 'function')
      return this.get(index, null, opts)
    if (this.closed) {
      queueMicrotask(() => {
        done(new Error('WebTorrent byte store is closed'))
      })
      return
    }

    const stored = this.chunks.get(Number(index))
    if (!stored) {
      const err = new Error('WebTorrent byte chunk not found')
      err.notFound = true
      queueMicrotask(() => done(err))
      return
    }

    const range = opts || {}
    const offset = Number(range.offset || 0)
    const length = range.length == null
      ? stored.length - offset
      : Number(range.length)
    if (!Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        offset + length > stored.length) {
      queueMicrotask(() => {
        done(new Error('Invalid WebTorrent byte-store range'))
      })
      return
    }

    queueMicrotask(() => {
      done(
        null,
        stored.slice(offset, offset + length),
      )
    })
  }
  close(done = () => {}) {
    this.closed = true
    queueMicrotask(() => done(null))
  }
  destroy(done = () => {}) {
    this.closed = true
    this.chunks.clear()
    queueMicrotask(() => done(null))
  }
}

function createPreloadedByteStore(input, pieceLength) {
  const bytes = toBytes(input)
  const store = new ByteChunkStore(
    pieceLength,
    {
      length: bytes.length,
    },
  )

  let index = 0
  for (let offset = 0;
    offset < bytes.length;
    offset += pieceLength) {
    store.chunks.set(
      index++,
      Uint8Array.from(bytes.subarray(
        offset,
        Math.min(offset + pieceLength, bytes.length),
      )),
    )
  }
  return store
}

async function seedByteTorrent(adapter, input, opts = {}) {
  const pieceLength = normalizePieceLength(
    opts.pieceLength,
  )
  const descriptor = createSingleFileTorrentDescriptor(
    input,
    {
      name: opts.name,
      private: opts.private,
      pieceLength,
    },
  )
  const addOpts = {
    ...opts,
    preloadedStore: opts.preloadedStore ||
      createPreloadedByteStore(
        input,
        pieceLength,
      ),
    skipVerify: true,
  }
  if (addOpts.storeCacheSlots == null)
    addOpts.storeCacheSlots = 0
  delete addOpts.resume
  delete addOpts.manualPeers

  for (const key of [
    'name',
    'pieceLength',
    'maxPieceLength',
    'createdBy',
    'creationDate',
    'comment',
  ]) {
    delete addOpts[key]
  }

  const result = await adapter.add(
    descriptor.parsedTorrent,
    addOpts,
  )
  adapter.events.emit(
    'seed',
    result.snapshot,
    result.torrent,
    adapter,
  )
  return result
}

class ReadyNodeWebTorrentAdapter extends NodeWebTorrentAdapter {
  async start() {
    if (this.started && nodeListeningPort(this.client))
      return this

    await super.start()
    try {
      await waitForNodeListening(
        this.client,
        this.opts.listenTimeoutMs || NODE_LISTEN_TIMEOUT_MS,
      )
    } catch (err) {
      await super.stop().catch(() => null)
      throw err
    }
    return this
  }
  async seed(input, opts = {}) {
    if (isBytes(input))
      return seedByteTorrent(this, input, opts)
    return super.seed(input, opts)
  }
}

class RuntimeBrowserWebTorrentAdapter extends BrowserWebTorrentAdapter {
  async seed(input, opts = {}) {
    if (isBytes(input))
      return seedByteTorrent(this, input, opts)
    return super.seed(input, opts)
  }
}

async function loadWebTorrent(opts = {}) {
  if (typeof opts.WebTorrentType === 'function')
    return opts.WebTorrentType

  const importer = opts.importer || defaultImporter
  try {
    return resolveType(
      await importer('webtorrent'),
    )
  } catch (cause) {
    const err = new Error(
      'Optional WebTorrent peer is unavailable; install webtorrent@2.8.5',
    )
    err.code = 'NEWK_WEBTORRENT_MISSING'
    err.cause = cause
    throw err
  }
}

async function createNodeWebTorrent(opts = {}) {
  const WebTorrentType =
    await loadWebTorrent(opts)
  return new ReadyNodeWebTorrentAdapter({
    ...opts,
    WebTorrentType,
  })
}

async function createBrowserWebTorrent(opts = {}) {
  const WebTorrentType =
    await loadWebTorrent(opts)
  return new RuntimeBrowserWebTorrentAdapter({
    ...opts,
    WebTorrentType,
  })
}

module.exports = {
  WEBTORRENT_PEER_RANGE,
  WEBTORRENT_VERSION,
  WEBTORRENT_COMPAT,
  NODE_LISTEN_TIMEOUT_MS,
  ByteChunkStore,
  TransferPersistence,
  WebTorrentPolicy,
  createPreloadedByteStore,
  loadWebTorrent,
  nodeListeningPort,
  waitForNodeListening,
  seedByteTorrent,
  createNodeWebTorrent,
  createBrowserWebTorrent,
}
