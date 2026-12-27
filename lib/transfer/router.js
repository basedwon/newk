// lib/transfer/router.js

const { Events } = require('../utils')
const ContentIdentity = require('./content-identity')
const TransferContract = require('./contract')
const WebTorrentPolicy = require('./webtorrent-policy')
const { ROUTE } = TransferContract
const {
  request,
} = require('../services/request-result')

class TransferRouter {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.newk = opts.newk || null
    this.fs = opts.fs || opts.filesystem || null
    this.session = opts.session || null
    this.webtorrent = opts.webtorrent || null
    this.allowSwarm = opts.allowSwarm === true
    this.preferWebtorrent =
      opts.preferWebtorrent === true
    this.contract = opts.contract ||
      new TransferContract(opts)
    this.webtorrentPolicy =
      opts.webtorrentPolicy instanceof WebTorrentPolicy
        ? opts.webtorrentPolicy
        : new WebTorrentPolicy(
            opts.webtorrentPolicy || {},
          )
    this.routes = []
    this.started = false
  }
  setNewk(newk) {
    this.newk = newk
    return this
  }
  setFileSystem(fs) {
    this.fs = fs
    return this
  }
  setSession(session) {
    this.session = session
    return this
  }
  setWebTorrent(webtorrent) {
    this.webtorrent = webtorrent
    return this
  }
  requireNewk() {
    if (!this.newk)
      throw new Error('TransferRouter requires Newk')
    return this.newk
  }
  requireFileSystem() {
    if (!this.fs)
      throw new Error(
        'TransferRouter requires filesystem',
      )
    return this.fs
  }
  localCapabilities() {
    const caps = this.webtorrent &&
      this.webtorrent.capabilities || {}
    return {
      // Inline file I/O stays in SyncService; this router owns bulk planes.
      inline: false,
      session: !!this.session,
      webtorrent:
        !!this.webtorrent &&
        this.allowSwarm,
      streaming:
        !!this.webtorrent &&
        caps.streaming !== false,
      resume:
        !!this.webtorrent &&
        caps.resume === true,
      swarm: this.webtorrentPolicy.status(),
    }
  }
  bind(action, handler) {
    const dispose = this.requireNewk().route(
      action,
      handler,
    )
    this.routes.push(dispose)
    return dispose
  }
  async start() {
    if (this.started)
      return this
    this.bind(
      'transfer/capabilities',
      async () => this.localCapabilities(),
    )
    this.bind(
      'transfer/offer',
      async (data, msg) => {
        return this.handleOffer(
          data,
          msg,
        )
      },
    )
    this.bind(
      'transfer/request',
      async (data, msg) => {
        return this.handleRequest(
          data,
          msg,
        )
      },
    )
    this.started = true
    this.events.emit('start', this)
    return this
  }
  async stop() {
    for (const dispose of this.routes.splice(0)) {
      if (typeof dispose === 'function')
        dispose()
    }
    this.started = false
    this.events.emit('stop', this)
    return this
  }
  async remoteCapabilities(peer) {
    await this.start()
    return request(
      this.requireNewk(),
      peer,
      'transfer/capabilities',
      {},
    )
  }
  async negotiate(peer, file = {}, opts = {}) {
    const local = {
      ...(opts.localCapabilities || this.localCapabilities()),
      inline: false,
    }
    const remote =
      opts.remoteCapabilities ||
      await this.remoteCapabilities(peer)
    const selected = this.contract.select(
      file,
      local,
      remote,
      {
        ...opts,
        allowSwarm:
          this.allowSwarm &&
          opts.allowSwarm === true,
        preferWebtorrent:
          opts.preferWebtorrent == null
            ? this.preferWebtorrent
            : opts.preferWebtorrent,
      },
    )
    return {
      ...selected,
      local,
      remote,
    }
  }
  async put(peer, path, meta = {}, opts = {}) {
    const file = {
      ...meta,
      path,
    }
    const plan = await this.negotiate(
      peer,
      file,
      opts,
    )
    if (plan.route === ROUTE.SESSION) {
      return this.putSession(
        peer,
        path,
        meta,
        opts,
      )
    }
    if (plan.route === ROUTE.WEBTORRENT) {
      try {
        return await this.putWebTorrent(
          peer,
          path,
          meta,
          opts,
        )
      } catch (err) {
        if (opts.route ||
            !this.session) {
          throw err
        }
        this.events.emit(
          'fallback',
          ROUTE.WEBTORRENT,
          ROUTE.SESSION,
          err,
          this,
        )
        return this.putSession(
          peer,
          path,
          meta,
          opts,
        )
      }
    }
    throw new Error(
      `TransferRouter does not own ${plan.route}`,
    )
  }
  async get(peer, path, meta = {}, opts = {}) {
    const file = {
      ...meta,
      path,
    }
    const plan = await this.negotiate(
      peer,
      file,
      opts,
    )
    if (plan.route === ROUTE.SESSION) {
      return this.getSession(
        peer,
        path,
        meta,
        opts,
      )
    }
    if (plan.route === ROUTE.WEBTORRENT) {
      try {
        return await request(
          this.requireNewk(),
          peer,
          'transfer/request',
          {
            path,
            dir: opts.dir || '.',
            file,
          },
        )
      } catch (err) {
        if (opts.route ||
            !this.session) {
          throw err
        }
        this.events.emit(
          'fallback',
          ROUTE.WEBTORRENT,
          ROUTE.SESSION,
          err,
          this,
        )
        return this.getSession(
          peer,
          path,
          meta,
          opts,
        )
      }
    }
    throw new Error(
      `TransferRouter does not own ${plan.route}`,
    )
  }
  async putSession(peer, path, meta, opts) {
    if (!this.session ||
        typeof this.session.put !== 'function') {
      throw new Error(
        'Session transfer unavailable',
      )
    }
    const out = await this.session.put(
      peer,
      path,
      meta,
      opts,
    )
    return {
      ...out,
      route: ROUTE.SESSION,
    }
  }
  async getSession(peer, path, meta, opts) {
    if (!this.session ||
        typeof this.session.get !== 'function') {
      throw new Error(
        'Session transfer unavailable',
      )
    }
    const out = await this.session.get(
      peer,
      path,
      meta,
      opts,
    )
    return {
      ...out,
      route: ROUTE.SESSION,
    }
  }
  async cleanupWebTorrent(torrentId, opts = {}) {
    if (!torrentId ||
        !this.webtorrent ||
        typeof this.webtorrent.remove !== 'function') {
      return false
    }
    try {
      await this.webtorrent.remove(
        torrentId,
        opts,
      )
      return true
    } catch (err) {
      this.events.emit(
        'cleanupError',
        err,
        torrentId,
        this,
      )
      return false
    }
  }
  async putWebTorrent(
    peer,
    path,
    meta = {},
    opts = {},
  ) {
    if (!this.allowSwarm)
      throw new Error('WebTorrent swarm disabled')
    if (!this.webtorrent)
      throw new Error('WebTorrent transfer unavailable')
    await this.webtorrentPolicy.assertPeer(
      peer,
      {
        direction: 'send',
        path,
      },
    )

    const fs = this.requireFileSystem()
    const bytes = await fs.read(
      path,
      {
        dir: opts.dir || '.',
      },
    )
    const seeded = await this.webtorrent.seed(
      bytes,
      this.webtorrentPolicy.torrentOptions(
        opts.webtorrent || {},
      ),
    )
    const snapshot = this.webtorrentPolicy.offerSnapshot(
      seeded.snapshot || {},
    )
    const torrentId =
      snapshot.infoHash ||
      snapshot.infoHashV2
    const identity =
      ContentIdentity.fromBytes(bytes, {
        torrent: snapshot,
      })

    try {
      const reply = await request(
        this.requireNewk(),
        peer,
        'transfer/offer',
        {
          path,
          dir: opts.dir || '.',
          mtimeMs: meta.mtimeMs || 0,
          content: identity.toJSON(),
          torrent: snapshot,
        },
      )
      if (!reply ||
          reply.ok !== true) {
        throw new Error(
          reply && reply.error ||
          'WebTorrent transfer rejected',
        )
      }
      return {
        ...reply,
        route: ROUTE.WEBTORRENT,
        contentId: identity.id,
      }
    } finally {
      if (!this.webtorrentPolicy.keepSeeding) {
        await this.cleanupWebTorrent(
          torrentId,
          {
            purge: false,
          },
        )
      }
    }
  }
  async handleOffer(data = {}, msg = {}) {
    if (!this.allowSwarm)
      throw new Error('WebTorrent swarm disabled')
    if (!this.webtorrent)
      throw new Error('WebTorrent transfer unavailable')
    const peer = await this.webtorrentPolicy.assertPeer(
      msg.src,
      {
        direction: 'receive',
        path: data.path,
      },
    )

    const content = data.content || {}
    const torrent = data.torrent ||
      content.torrent || {}
    const identity = ContentIdentity.parse(
      content.id,
      {
        torrent,
      },
    )
    this.webtorrentPolicy.assertOffer(
      content,
      torrent,
      data.path,
    )
    const torrentId =
      torrent.infoHash ||
      torrent.infoHashV2
    const resume = {
      contentId: identity.id,
      peer,
      path: data.path,
      dir: data.dir || '.',
      size: identity.size,
      hash: identity.hash,
      torrent,
    }
    let added = null
    try {
      added = await this.webtorrentPolicy.withTimeout(
        this.webtorrent.add(
          torrentId,
          {
            ...this.webtorrentPolicy.torrentOptions(),
            resume,
          },
        ),
        'WebTorrent metadata',
        this.webtorrentPolicy.metadataTimeoutMs,
      )
      const bytes = await this.webtorrentPolicy.withTimeout(
        this.webtorrent.readFile(
          added.torrent,
          null,
        ),
        'WebTorrent transfer',
        this.webtorrentPolicy.transferTimeoutMs,
      )
      identity.assertMatches(bytes)

      const fs = this.requireFileSystem()
      await fs.write(
        data.path,
        bytes,
        {
          dir: data.dir || '.',
          mtimeMs: data.mtimeMs || 0,
          hash: identity.hash,
        },
      )
      if (typeof this.webtorrent.completeResume ===
          'function') {
        await this.webtorrent.completeResume(
          identity.id,
          added.torrent,
          {
            ...resume,
            verified: true,
          },
        )
      }

      const out = {
        ok: true,
        path: data.path,
        size: identity.size,
        hash: identity.hash,
        contentId: identity.id,
        route: ROUTE.WEBTORRENT,
      }
      this.events.emit(
        'receive',
        out,
        this,
      )
      return out
    } catch (err) {
      if (typeof this.webtorrent.failResume ===
          'function') {
        await this.webtorrent.failResume(
          identity.id,
          err,
          resume,
        )
      }
      throw err
    } finally {
      if (!this.webtorrentPolicy.keepSharing) {
        await this.cleanupWebTorrent(
          torrentId,
          {
            contentId: identity.id,
            purge: false,
          },
        )
      }
    }
  }
  async handleRequest(data = {}, msg = {}) {
    if (!this.allowSwarm)
      throw new Error('WebTorrent swarm disabled')
    const peer = await this.webtorrentPolicy.assertPeer(
      msg.src,
      {
        direction: 'request',
        path: data.path,
      },
    )
    return this.putWebTorrent(
      peer,
      data.path,
      data.file || {},
      {
        dir: data.dir || '.',
        allowSwarm: true,
        preferWebtorrent: true,
      },
    )
  }
}

module.exports = TransferRouter
module.exports.TransferRouter = TransferRouter
