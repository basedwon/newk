// lib/transfer/webtorrent-adapter.js

const { Events } = require('../utils')
const { isBytes, toBytes } = require('../bytes')

function torrentSnapshot(torrent) {
  if (!torrent)
    return null
  return {
    infoHash: torrent.infoHash || null,
    magnetURI: torrent.magnetURI || null,
    name: torrent.name || null,
    length: Number(torrent.length || 0),
    files: (torrent.files || []).map(file => ({
      name: file.name || null,
      path: file.path || file.name || null,
      size: Number(file.length || file.size || 0),
    })),
  }
}

function callbackPromise(run) {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err, value) => {
      if (settled)
        return
      settled = true
      if (err)
        reject(err)
      else
        resolve(value)
    }
    try {
      const value = run(done)
      if (value && typeof value.then === 'function') {
        value.then(
          result => done(null, result),
          done,
        )
      }
    } catch (err) {
      done(err)
    }
  })
}

function torrentCallbackPromise(run) {
  return new Promise((resolve, reject) => {
    let settled = false
    let torrent = null
    const cleanup = () => {
      if (torrent &&
          typeof torrent.removeListener === 'function') {
        torrent.removeListener('error', onError)
      }
    }
    const done = (err, value) => {
      if (settled)
        return
      settled = true
      cleanup()
      if (err)
        reject(err)
      else
        resolve(value)
    }
    const onError = err => done(err)

    try {
      torrent = run(done)
      if (settled)
        return
      if (torrent && typeof torrent.once === 'function')
        torrent.once('error', onError)
    } catch (err) {
      done(err)
    }
  })
}

class PreloadedByteStore {
  constructor(input) {
    this.bytes = Uint8Array.from(toBytes(input))
    this.pieceLength = 0
    this.closed = false
  }
  setPieceLength(value) {
    const pieceLength = Number(value)
    if (!Number.isSafeInteger(pieceLength) ||
        pieceLength <= 0) {
      throw new Error(
        'WebTorrent preloaded store requires piece length',
      )
    }
    this.pieceLength = pieceLength
    return this
  }
  get(index, opts, done = () => {}) {
    if (typeof opts === 'function')
      return this.get(index, null, opts)
    if (this.closed) {
      queueMicrotask(() => {
        done(new Error('Preloaded WebTorrent store is closed'))
      })
      return
    }
    if (!this.pieceLength) {
      queueMicrotask(() => {
        done(new Error(
          'Preloaded WebTorrent store is not bound',
        ))
      })
      return
    }

    const piece = Number(index)
    const start = piece * this.pieceLength
    if (!Number.isSafeInteger(piece) ||
        piece < 0 ||
        start >= this.bytes.length) {
      const err = new Error('Preloaded WebTorrent piece not found')
      err.notFound = true
      queueMicrotask(() => done(err))
      return
    }

    const end = Math.min(
      start + this.pieceLength,
      this.bytes.length,
    )
    const range = opts || {}
    const offset = Number(range.offset || 0)
    const length = range.length == null
      ? end - start - offset
      : Number(range.length)
    if (!Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        start + offset + length > end) {
      queueMicrotask(() => {
        done(new Error('Invalid preloaded WebTorrent range'))
      })
      return
    }

    const value = this.bytes.slice(
      start + offset,
      start + offset + length,
    )
    queueMicrotask(() => done(null, value))
  }
  put(index, value, done = () => {}) {
    queueMicrotask(() => {
      done(new Error('Preloaded WebTorrent store is read only'))
    })
  }
  close(done = () => {}) {
    this.closed = true
    this.bytes = new Uint8Array(0)
    queueMicrotask(() => done(null))
  }
  destroy(done = () => {}) {
    this.close(done)
  }
}

function bindPreloadedStore(torrent, store) {
  if (!torrent || !store)
    return torrent

  const bind = () => {
    store.setPieceLength(torrent.pieceLength)
  }
  if (torrent.pieceLength) {
    bind()
  } else if (typeof torrent.once === 'function') {
    torrent.once('infoHash', bind)
  }
  return torrent
}

function normalizeManualPeers(value) {
  if (value == null)
    return []
  const peers = Array.isArray(value)
    ? value
    : [value]
  return peers.filter(Boolean)
}

function attachManualPeers(torrent, peers = []) {
  if (!peers.length)
    return torrent
  if (!torrent || typeof torrent.addPeer !== 'function') {
    throw new Error(
      'WebTorrent torrent does not expose addPeer()',
    )
  }

  const attach = () => {
    for (const peer of peers)
      torrent.addPeer(peer)
  }

  if (torrent.infoHash) {
    attach()
  } else if (typeof torrent.once === 'function') {
    torrent.once('infoHash', attach)
  } else {
    throw new Error(
      'WebTorrent torrent does not expose infoHash events',
    )
  }
  return torrent
}

function boundedRange(file, opts = {}) {
  const size = Number(file.length || file.size || 0)
  const start = opts.start == null
    ? 0
    : Number(opts.start)
  const requestedEnd = opts.end == null
    ? size - 1
    : Number(opts.end)
  if (!Number.isInteger(start) || start < 0)
    throw new Error('Invalid torrent stream start')
  if (!Number.isInteger(requestedEnd) ||
      requestedEnd < start) {
    throw new Error('Invalid torrent stream end')
  }
  if (size > 0 && start >= size)
    throw new Error('Torrent stream start exceeds file size')

  let end = size > 0
    ? Math.min(requestedEnd, size - 1)
    : requestedEnd
  if (opts.maxBytes != null) {
    const maxBytes = Number(opts.maxBytes)
    if (!Number.isInteger(maxBytes) || maxBytes <= 0)
      throw new Error('Invalid torrent stream maxBytes')
    end = Math.min(end, start + maxBytes - 1)
  }
  return {
    start,
    end,
  }
}

class WebTorrentAdapter {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.WebTorrentType = opts.WebTorrentType || null
    this.client = opts.client || null
    this.ownsClient = !opts.client
    this.persistence = opts.persistence || null
    this.checkpointIntervalMs =
      opts.checkpointIntervalMs == null
        ? 1000
        : Number(opts.checkpointIntervalMs)
    this.started = false
    this.kind = opts.kind || 'portable'
    this.capabilities = {
      webtorrent: true,
      streaming: true,
      resume: !!(
        this.persistence &&
        this.persistence.enabled
      ),
      ...(opts.capabilities || {}),
    }
  }
  requireType() {
    if (typeof this.WebTorrentType !== 'function') {
      throw new Error(
        'WebTorrentAdapter requires injected WebTorrentType',
      )
    }
    return this.WebTorrentType
  }
  async start() {
    if (this.started)
      return this
    if (this.persistence &&
        typeof this.persistence.start === 'function') {
      await this.persistence.start()
    }
    if (!this.client) {
      const WebTorrentType = this.requireType()
      this.client = new WebTorrentType(
        this.opts.clientOpts || {},
      )
    }
    this.started = true
    this.events.emit('start', this)
    return this
  }
  async stop() {
    const client = this.client
    this.started = false
    if (!client || !this.ownsClient)
      return this

    await callbackPromise(done => {
      const value = client.destroy(done)
      if (client.destroy.length === 0)
        done(null, value)
      return value
    })
    this.client = null
    this.events.emit('stop', this)
    return this
  }
  async seed(input, opts = {}) {
    await this.start()
    const seedOpts = {
      ...opts,
    }
    let preloadedStore = null
    if (isBytes(input) && seedOpts.preloadedStore == null) {
      preloadedStore = new PreloadedByteStore(input)
      seedOpts.preloadedStore = preloadedStore
      if (seedOpts.storeCacheSlots == null)
        seedOpts.storeCacheSlots = 0
    }

    const torrent = await torrentCallbackPromise(done => {
      const pending = this.client.seed(
        input,
        seedOpts,
        value => done(null, value),
      )
      bindPreloadedStore(
        pending,
        preloadedStore,
      )
      return pending
    })
    const snapshot = torrentSnapshot(torrent)
    this.events.emit('seed', snapshot, torrent, this)
    return {
      torrent,
      snapshot,
    }
  }
  async add(torrentId, opts = {}) {
    await this.start()
    const resume = opts.resume || null
    const manualPeers = normalizeManualPeers(
      opts.manualPeers,
    )
    let addOpts = {
      ...opts,
    }
    delete addOpts.resume
    delete addOpts.manualPeers

    if (resume && this.persistence) {
      await this.persistence.begin(
        resume.contentId,
        resume,
      )
      addOpts = await this.persistence.prepare(
        resume.contentId,
        addOpts,
      )
    }

    const torrent = await torrentCallbackPromise(done => {
      const pending = this.client.add(
        torrentId,
        addOpts,
        value => done(null, value),
      )
      attachManualPeers(
        pending,
        manualPeers,
      )
      return pending
    })
    if (resume && this.persistence)
      this.trackResume(torrent, resume)

    const snapshot = torrentSnapshot(torrent)
    this.events.emit('add', snapshot, torrent, this)
    return {
      torrent,
      snapshot,
    }
  }
  trackResume(torrent, resume) {
    if (!torrent ||
        typeof torrent.on !== 'function' ||
        !resume ||
        !resume.contentId ||
        !this.persistence) {
      return torrent
    }

    let lastCheckpoint = 0
    const checkpoint = force => {
      const now = Date.now()
      if (!force &&
          now - lastCheckpoint <
            this.checkpointIntervalMs) {
        return
      }
      lastCheckpoint = now
      Promise.resolve(
        this.persistence.checkpoint(
          resume.contentId,
          torrent,
          resume,
        ),
      ).catch(err => {
        this.events.emit(
          'persistenceError',
          err,
          resume,
          this,
        )
      })
    }

    torrent.on('download', () => checkpoint(false))
    torrent.on('done', () => checkpoint(true))
    torrent.on('close', () => checkpoint(true))
    checkpoint(true)
    return torrent
  }
  async completeResume(contentId, torrent, meta = {}) {
    if (!this.persistence)
      return null
    const record = await this.persistence.complete(
      contentId,
      torrent,
      meta,
    )
    this.events.emit('complete', record, this)
    return record
  }
  async failResume(contentId, err, meta = {}) {
    if (!this.persistence)
      return null
    const record = await this.persistence.fail(
      contentId,
      err,
      meta,
    )
    this.events.emit('resumeError', record, err, this)
    return record
  }
  findFile(torrent, path = null) {
    const files = torrent && torrent.files || []
    if (path == null && files.length === 1)
      return files[0]
    return files.find(file => {
      return file.path === path ||
        file.name === path
    }) || null
  }
  async readFile(torrent, path = null, opts = {}) {
    const file = this.findFile(torrent, path)
    if (!file)
      throw new Error(`Missing torrent file: ${path || ''}`)
    if (typeof file.arrayBuffer !== 'function') {
      throw new Error(
        'WebTorrent file does not expose arrayBuffer()',
      )
    }
    return toBytes(
      await file.arrayBuffer(opts),
    )
  }
  streamFile(torrent, path = null, opts = {}) {
    const file = this.findFile(torrent, path)
    if (!file)
      throw new Error(`Missing torrent file: ${path || ''}`)
    if (typeof file.stream !== 'function') {
      throw new Error(
        'WebTorrent file does not expose stream()',
      )
    }
    return file.stream(opts)
  }
  streamRange(torrent, path = null, opts = {}) {
    const file = this.findFile(torrent, path)
    if (!file)
      throw new Error(`Missing torrent file: ${path || ''}`)
    if (typeof file.stream !== 'function') {
      throw new Error(
        'WebTorrent file does not expose stream()',
      )
    }
    return file.stream(
      boundedRange(file, opts),
    )
  }
  async remove(torrentId, opts = {}) {
    await this.start()
    const contentId = opts.contentId || null
    const purge = opts.purge === true
    const removeOpts = {
      ...opts,
    }
    delete removeOpts.contentId
    delete removeOpts.purge
    if (purge && removeOpts.destroyStore == null)
      removeOpts.destroyStore = true

    await callbackPromise(done => {
      const value = this.client.remove(
        torrentId,
        removeOpts,
        err => done(err, true),
      )
      if (value && typeof value.then === 'function')
        return value.then(() => true)
      return value
    })
    if (purge && contentId && this.persistence)
      await this.persistence.remove(contentId)
    this.events.emit('remove', torrentId, this)
    return true
  }
  status() {
    return {
      kind: this.kind,
      started: this.started,
      ownsClient: this.ownsClient,
      capabilities: {
        ...this.capabilities,
      },
      persistence: this.persistence &&
        typeof this.persistence.status === 'function'
        ? this.persistence.status()
        : null,
    }
  }
}

class BrowserWebTorrentAdapter extends WebTorrentAdapter {
  constructor(opts = {}) {
    super({
      ...opts,
      kind: 'browser',
      capabilities: {
        dht: false,
        tcp: false,
        udp: false,
        webrtc: true,
        ...(opts.capabilities || {}),
      },
    })
  }
}

class NodeWebTorrentAdapter extends WebTorrentAdapter {
  constructor(opts = {}) {
    super({
      ...opts,
      kind: 'node',
      capabilities: {
        dht: true,
        tcp: true,
        udp: true,
        webrtc: opts.webrtc === true,
        ...(opts.capabilities || {}),
      },
    })
  }
  peerAddress(host = '127.0.0.1') {
    if (!this.client) {
      throw new Error(
        'Node WebTorrent client is not started',
      )
    }
    let port = Number(this.client.torrentPort || 0)
    if (!port &&
        typeof this.client.address === 'function') {
      const address = this.client.address()
      port = Number(address && address.port || 0)
    }
    if (!Number.isSafeInteger(port) || port <= 0) {
      throw new Error(
        'Node WebTorrent client has no listening port',
      )
    }
    return `${host}:${port}`
  }
}

module.exports = WebTorrentAdapter
module.exports.WebTorrentAdapter = WebTorrentAdapter
module.exports.BrowserWebTorrentAdapter = BrowserWebTorrentAdapter
module.exports.NodeWebTorrentAdapter = NodeWebTorrentAdapter
module.exports.PreloadedByteStore = PreloadedByteStore
module.exports.torrentSnapshot = torrentSnapshot
module.exports.boundedRange = boundedRange
module.exports.bindPreloadedStore = bindPreloadedStore
module.exports.normalizeManualPeers = normalizeManualPeers
module.exports.attachManualPeers = attachManualPeers
