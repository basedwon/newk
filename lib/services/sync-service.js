// lib/services/sync-service.js

const { Events, Crypto, toArray } = require('../utils')
const FileSystem = require('../fs/filesystem')
const { isBytes, normalizePath, toBytes } = FileSystem
const NknSession = require('../nkn/session')
const SessionFileTransfer = require('./session-file-transfer')
const { request } = require('./request-result')

class SyncService {
  constructor(opts = {}) {
    this.opts = {
      root: '',
      exclude: ['.git', 'node_modules'],
      syncAddrs: [],
      inlineLimit: 64 * 1024,
      session: true,
      ...opts,
    }
    this.events = opts.events || new Events(opts)
    this.newk = opts.newk || null
    this.store = opts.store || null
    this.root = normalizePath(this.opts.root || '')
    this.exclude = this.toArray(this.opts.exclude)
    this.syncAddrs = this.toArray(this.opts.syncAddrs)
    this.routesBound = false
    this.fs = null
    this.transfer = opts.transfer || null
    this.transferClient = null
    this.transferInjected = !!opts.transfer
    this.methods = [
      'addPeer',
      'removePeer',
      'getPeers',
      'ping',
      'manifest',
      'push',
      'pull',
      'sync',
    ]

    if (opts.fs || opts.filesystem)
      this.setFileSystem(opts.fs || opts.filesystem)
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events)
      this.events = opts.events
    if (opts.newk)
      this.newk = opts.newk
    if (opts.store)
      this.store = opts.store
    if (opts.root != null)
      this.root = normalizePath(opts.root)
    if (opts.fs || opts.filesystem)
      this.setFileSystem(opts.fs || opts.filesystem)
    if (opts.transfer) {
      this.transfer = opts.transfer
      this.transferInjected = true
      this.transferClient = null
    }
    this.exclude = this.toArray(this.opts.exclude || this.exclude)
    this.syncAddrs = this.toArray(this.opts.syncAddrs || this.syncAddrs)
    if (this.newk)
      this.bindRoutes()
    return this
  }
  getInlineLimit(opts = {}) {
    return opts.inlineLimit != null
      ? opts.inlineLimit
      : this.opts.inlineLimit
  }
  getSdkSessionClient() {
    const transport = this.newk &&
      this.newk.transport
    const client = transport &&
      transport.client &&
      transport.client.client

    if (!client ||
        typeof client.dial !== 'function' ||
        typeof client.listen !== 'function' ||
        typeof client.onSession !== 'function') {
      return null
    }
    return client
  }
  createTransfer() {
    if (this.transferInjected)
      return this.transfer
    if (this.opts.session === false)
      return null

    const client = this.getSdkSessionClient()
    if (!client)
      return null
    if (this.transfer &&
        this.transferClient === client) {
      return this.transfer
    }

    this.transferClient = client
    this.transfer = new SessionFileTransfer({
      events: this.events,
      fs: this.getFileSystem(),
      session: new NknSession({
        events: this.events,
        client,
      }),
      chunkSize: this.opts.chunkSize,
    })
    return this.transfer
  }
  getTransfer(required = false) {
    const transfer = this.transfer ||
      this.createTransfer()

    if (required && !transfer) {
      throw new Error(
        'Large sync file requires NKN session transfer',
      )
    }
    return transfer
  }
  shouldUseSession(file = {}, opts = {}) {
    if (opts.session === false)
      return false
    if (opts.session === true)
      return true

    return Number(file.size || 0) >
      this.getInlineLimit(opts)
  }
  async start() {
    const transfer = this.getTransfer(false)
    if (transfer &&
        typeof transfer.start === 'function') {
      await transfer.start()
    }
    return this
  }
  async stop() {
    if (this.transfer &&
        typeof this.transfer.stop === 'function') {
      await this.transfer.stop()
    }
    return this
  }
  setFileSystem(provider) {
    if (provider instanceof FileSystem) {
      this.fs = provider
      if (this.transfer &&
          typeof this.transfer.setFileSystem ===
            'function') {
        this.transfer.setFileSystem(this.fs)
      }
      return this
    }
    this.fs = new FileSystem({ provider, root: this.root })
    if (this.transfer &&
        typeof this.transfer.setFileSystem === 'function') {
      this.transfer.setFileSystem(this.fs)
    }
    return this
  }
  getFileSystem() {
    if (!this.fs)
      throw new Error('SyncService requires an injected filesystem provider')
    return this.fs
  }
  attach(newk) {
    if (newk)
      this.newk = newk
    const self = this
    const sync = async function (peer, dir, opts = {}) {
      return self.sync(peer, dir, opts)
    }
    sync.addPeer = this.addPeer.bind(this)
    sync.removePeer = this.removePeer.bind(this)
    sync.getPeers = this.getPeers.bind(this)
    sync.ping = this.ping.bind(this)
    sync.manifest = this.manifest.bind(this)
    sync.push = this.push.bind(this)
    sync.pull = this.pull.bind(this)
    sync.sync = this.sync.bind(this)
    newk.sync = sync
    return this
  }
  bindRoutes() {
    if (!this.newk || this.routesBound)
      return this
    this.newk.route('sync/ping', async data => ({
      ok: true,
      pong: true,
      at: Date.now(),
      data,
    }))
    this.newk.route('sync/manifest', async data => {
      const dir = data && data.dir ? data.dir : '.'
      return this.manifest(dir, data || {})
    })
    this.newk.route('sync/file/get', async data => {
      return this.readFileRecord(data.path, data || {})
    }, { path: 'string' })
    this.newk.route('sync/file/put', async data => {
      return this.writeFileRecord(data, data || {})
    }, {
      path: 'string',
      data: value => isBytes(value) || 'sync/file/put data must be bytes',
      mtimeMs: 'number?',
      size: 'number?',
      hash: 'string?',
    })
    this.routesBound = true
    return this
  }
  toArray(value) {
    return toArray(value).filter(Boolean)
  }
  addPeer(addr) {
    if (addr && !this.syncAddrs.includes(addr))
      this.syncAddrs.push(addr)
    return this
  }
  removePeer(addr) {
    this.syncAddrs = this.syncAddrs.filter(value => value !== addr)
    return this
  }
  getPeers() {
    return [...this.syncAddrs]
  }
  safeRel(value) {
    return normalizePath(value)
  }
  shouldExclude(relPath) {
    relPath = this.safeRel(relPath)
    return this.exclude.some(pattern => {
      pattern = this.safeRel(pattern)
      return relPath === pattern ||
        relPath.startsWith(`${pattern}/`) ||
        relPath.includes(`/${pattern}/`)
    })
  }
  async scan(dir = '.', opts = {}) {
    const manifest = await this.getFileSystem().manifest(dir, opts)
    const out = {}
    for (const relPath of Object.keys(manifest)) {
      if (this.shouldExclude(relPath))
        continue
      out[relPath] = { ...manifest[relPath], path: relPath }
    }
    return out
  }
  async manifest(dir = '.', opts = {}) {
    return this.scan(dir, opts)
  }
  isNewer(a, b) {
    if (!b)
      return true
    if ((a.mtimeMs || 0) > (b.mtimeMs || 0))
      return true
    if ((a.mtimeMs || 0) < (b.mtimeMs || 0))
      return false
    return (a.size || 0) !== (b.size || 0)
  }
  diffPush(local = {}, remote = {}) {
    const out = []
    for (const relPath of Object.keys(local)) {
      if (this.isNewer(local[relPath], remote[relPath]))
        out.push(local[relPath])
    }
    return out
  }
  diffPull(local = {}, remote = {}) {
    const out = []
    for (const relPath of Object.keys(remote)) {
      if (this.isNewer(remote[relPath], local[relPath]))
        out.push(remote[relPath])
    }
    return out
  }
  diffSync(local = {}, remote = {}) {
    return {
      push: this.diffPush(local, remote),
      pull: this.diffPull(local, remote),
    }
  }
  async ping(peer, data = {}) {
    return request(
      this.newk,
      peer,
      'sync/ping',
      data,
    )
  }
  async requestManifest(peer, dir = '.', opts = {}) {
    return request(
      this.newk,
      peer,
      'sync/manifest',
      {
        dir,
        ...opts,
      },
    )
  }
  async requestFile(peer, relPath, opts = {}) {
    if (this.shouldUseSession(opts, opts)) {
      return this.getTransfer(true).get(
        peer,
        relPath,
        opts,
        opts,
      )
    }
    return request(
      this.newk,
      peer,
      'sync/file/get',
      {
        path: relPath,
        ...opts,
      },
    )
  }
  async sendFile(peer, file, opts = {}) {
    if (this.shouldUseSession(file, opts)) {
      return this.getTransfer(true).put(
        peer,
        file.path,
        file,
        opts,
      )
    }
    return request(
      this.newk,
      peer,
      'sync/file/put',
      {
        ...file,
        ...opts,
      },
    )
  }
  async readFileRecord(relPath, opts = {}) {
    relPath = this.safeRel(relPath)
    const fs = this.getFileSystem()
    const data = await fs.read(relPath, { dir: opts.dir || '.' })
    const stat = await fs.stat(relPath, { dir: opts.dir || '.' }) || {}
    return {
      path: relPath,
      data,
      size: data.byteLength,
      mtimeMs: stat.mtimeMs || 0,
      hash: Crypto.hash(data),
    }
  }
  async writeFileRecord(file, opts = {}) {
    const relPath = this.safeRel(file.path)
    const data = toBytes(file.data)
    await this.getFileSystem().write(relPath, data, {
      dir: opts.dir || '.',
      mtimeMs: file.mtimeMs,
      hash: file.hash,
    })
    return {
      ok: true,
      path: relPath,
      size: data.byteLength,
      mtimeMs: file.mtimeMs || Date.now(),
    }
  }
  async push(peer, dir = '.', opts = {}) {
    const local = await this.manifest(dir, opts)
    const remote = await this.requestManifest(peer, dir, opts)
    const changes = this.diffPush(local, remote)
    const out = []
    for (const file of changes) {
      let result
      if (this.shouldUseSession(file, opts)) {
        result = await this.getTransfer(true).put(
          peer,
          file.path,
          file,
          {
            ...opts,
            dir,
          },
        )
      } else {
        const record = await this.readFileRecord(
          file.path,
          {
            dir,
          },
        )
        result = await this.sendFile(
          peer,
          record,
          {
            ...opts,
            dir,
          },
        )
      }
      out.push({
        path: file.path,
        result,
      })
    }
    this.events.emit('push', peer, out, this)
    return out
  }
  async pull(peer, dir = '.', opts = {}) {
    const local = await this.manifest(dir, opts)
    const remote = await this.requestManifest(peer, dir, opts)
    const changes = this.diffPull(local, remote)
    const out = []
    for (const file of changes) {
      let result
      if (this.shouldUseSession(file, opts)) {
        result = await this.getTransfer(true).get(
          peer,
          file.path,
          file,
          {
            ...opts,
            dir,
          },
        )
      } else {
        const record = await this.requestFile(
          peer,
          file.path,
          {
            ...opts,
            dir,
            size: file.size,
          },
        )
        result = await this.writeFileRecord(
          record,
          {
            dir,
          },
        )
      }
      out.push({
        path: file.path,
        result,
      })
    }
    this.events.emit('pull', peer, out, this)
    return out
  }
  async sync(peer, dir = '.', opts = {}) {
    const local = await this.manifest(dir, opts)
    const remote = await this.requestManifest(
      peer,
      dir,
      opts,
    )
    const diff = this.diffSync(
      local,
      remote,
    )
    const pushed = []
    const pulled = []

    for (const file of diff.push) {
      let result
      if (this.shouldUseSession(file, opts)) {
        result = await this.getTransfer(true).put(
          peer,
          file.path,
          file,
          {
            ...opts,
            dir,
          },
        )
      } else {
        const record = await this.readFileRecord(
          file.path,
          {
            dir,
          },
        )
        result = await this.sendFile(
          peer,
          record,
          {
            ...opts,
            dir,
          },
        )
      }
      pushed.push({
        path: file.path,
        result,
      })
    }

    for (const file of diff.pull) {
      let result
      if (this.shouldUseSession(file, opts)) {
        result = await this.getTransfer(true).get(
          peer,
          file.path,
          file,
          {
            ...opts,
            dir,
          },
        )
      } else {
        const record = await this.requestFile(
          peer,
          file.path,
          {
            ...opts,
            dir,
            size: file.size,
          },
        )
        result = await this.writeFileRecord(
          record,
          {
            dir,
          },
        )
      }
      pulled.push({
        path: file.path,
        result,
      })
    }

    const out = {
      pushed,
      pulled,
    }
    this.events.emit(
      'sync',
      peer,
      out,
      this,
    )
    return out
  }
}

module.exports = SyncService
