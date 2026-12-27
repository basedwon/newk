// test/unit/transfer/router.test.js

const { expect } = require('chai')
const Newk = require('../../../lib/newk')
const { Crypto } = require('../../../lib/utils')
const TransferRouter =
  require('../../../lib/transfer/router')
const MemoryFileSystem =
  require('../../fakes/fs/memory-fs')

function text(value) {
  return new TextDecoder().decode(value)
}

class FakeWebTorrent {
  constructor(registry, opts = {}) {
    this.registry = registry
    this.failSeed = opts.failSeed === true
    this.capabilities = {
      webtorrent: true,
      streaming: true,
      resume: false,
    }
  }
  async seed(value) {
    if (this.failSeed)
      throw new Error('fake swarm unavailable')
    const bytes = new Uint8Array(value)
    const infoHash =
      Crypto.hash(bytes).slice(0, 40)
    const magnetURI =
      `magnet:?xt=urn:btih:${infoHash}`
    const stored = new Uint8Array(bytes)
    this.registry.set(infoHash, stored)
    this.registry.set(magnetURI, stored)
    return {
      torrent: {},
      snapshot: {
        infoHash,
        magnetURI,
        name: 'content.bin',
        length: bytes.byteLength,
        files: [{
          name: 'content.bin',
          path: 'content.bin',
          size: bytes.byteLength,
        }],
      },
    }
  }
  async add(torrentId) {
    const bytes = this.registry.get(torrentId)
    if (!bytes)
      throw new Error('fake torrent missing')
    return {
      snapshot: {
        infoHash: torrentId,
      },
      torrent: {
        files: [{
          name: 'content.bin',
          path: 'content.bin',
          async arrayBuffer() {
            return bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset +
                bytes.byteLength,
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
}

function fakeSession() {
  return {
    puts: [],
    gets: [],
    async put(peer, path, meta, opts) {
      this.puts.push({
        peer,
        path,
        meta,
        opts,
      })
      return {
        ok: true,
        path,
        session: true,
      }
    },
    async get(peer, path, meta, opts) {
      this.gets.push({
        peer,
        path,
        meta,
        opts,
      })
      return {
        ok: true,
        path,
        session: true,
      }
    },
  }
}

describe('TransferRouter coordination', () => {
  let alice
  let bob
  let fsA
  let fsB
  let routerA
  let routerB

  afterEach(async () => {
    if (routerA)
      await routerA.stop()
    if (routerB)
      await routerB.stop()
    if (alice)
      await alice.stop()
    if (bob)
      await bob.stop()
  })

  async function setup(opts = {}) {
    const registry = new Map()
    fsA = new MemoryFileSystem()
    fsB = new MemoryFileSystem()
    alice = await Newk.init({
      id: 'transfer-alice',
    })
    bob = await Newk.init({
      id: 'transfer-bob',
    })
    routerA = new TransferRouter({
      newk: alice,
      fs: fsA,
      session: opts.sessionA || null,
      webtorrent:
        opts.webtorrentA ||
        new FakeWebTorrent(registry),
      allowSwarm: opts.allowSwarmA === true,
      preferWebtorrent:
        opts.preferWebtorrentA === true,
      webtorrentMinBytes: 1,
    })
    routerB = new TransferRouter({
      newk: bob,
      fs: fsB,
      session: opts.sessionB || null,
      webtorrent:
        opts.webtorrentB ||
        new FakeWebTorrent(registry),
      allowSwarm: opts.allowSwarmB === true,
      preferWebtorrent:
        opts.preferWebtorrentB === true,
      webtorrentMinBytes: 1,
    })
    await routerA.start()
    await routerB.start()
  }

  it('keeps the private session default', async () => {
    const sessionA = fakeSession()
    const sessionB = fakeSession()
    await setup({
      sessionA,
      sessionB,
      allowSwarmA: true,
      allowSwarmB: true,
    })

    const peer = bob.identity.getAddr()
    const plan = await routerA.negotiate(
      peer,
      {
        path: 'private.bin',
        size: 4,
      },
      {
        allowSwarm: true,
      },
    )

    expect(plan.route).to.equal('session')
    expect(plan.reason)
      .to.equal('private-session-default')
    expect(plan.local.inline).to.equal(false)
    expect(plan.remote.inline).to.equal(false)
    const meta = { size: 4 }
    const put = await routerA.put(peer, 'private.bin', meta)
    const get = await routerA.get(peer, 'private.bin', meta)
    expect([put.route, get.route]).to.deep.equal(['session', 'session'])
  })

  it('coordinates an explicit WebTorrent push', async () => {
    await setup({
      allowSwarmA: true,
      allowSwarmB: true,
      preferWebtorrentA: true,
    })
    await fsA.write(
      'movie.bin',
      'abcd',
      {
        mtimeMs: 10,
      },
    )

    const out = await routerA.put(
      bob.identity.getAddr(),
      'movie.bin',
      {
        size: 4,
        mtimeMs: 10,
      },
      {
        allowSwarm: true,
        preferWebtorrent: true,
      },
    )

    expect(out.route).to.equal('webtorrent')
    expect(out.contentId)
      .to.match(/^newk:sha256:/)
    expect(text(await fsB.read('movie.bin')))
      .to.equal('abcd')
  })

  it('coordinates an explicit WebTorrent pull', async () => {
    await setup({
      allowSwarmA: true,
      allowSwarmB: true,
      preferWebtorrentA: true,
      preferWebtorrentB: true,
    })
    await fsB.write(
      'remote.bin',
      'from-bob',
      {
        mtimeMs: 20,
      },
    )

    const out = await routerA.get(
      bob.identity.getAddr(),
      'remote.bin',
      {
        size: 8,
        mtimeMs: 20,
      },
      {
        allowSwarm: true,
        preferWebtorrent: true,
      },
    )

    expect(out.route).to.equal('webtorrent')
    expect(text(await fsA.read('remote.bin')))
      .to.equal('from-bob')
  })

  it('falls back to session after swarm failure', async () => {
    const registry = new Map()
    const sessionA = fakeSession()
    await setup({
      sessionA,
      sessionB: fakeSession(),
      webtorrentA:
        new FakeWebTorrent(
          registry,
          {
            failSeed: true,
          },
        ),
      webtorrentB:
        new FakeWebTorrent(registry),
      allowSwarmA: true,
      allowSwarmB: true,
      preferWebtorrentA: true,
    })
    await fsA.write(
      'fallback.bin',
      'abcd',
    )

    const out = await routerA.put(
      bob.identity.getAddr(),
      'fallback.bin',
      {
        size: 4,
      },
      {
        allowSwarm: true,
        preferWebtorrent: true,
      },
    )

    expect(out.route).to.equal('session')
    expect(sessionA.puts).to.have.length(1)
  })

  it('never advertises swarm without local policy', async () => {
    await setup({
      allowSwarmA: false,
      allowSwarmB: true,
    })

    const remote =
      await routerB.remoteCapabilities(
        alice.identity.getAddr(),
      )

    expect(remote.webtorrent).to.equal(false)
  })
})
