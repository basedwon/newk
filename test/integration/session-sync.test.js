// test/integration/session-sync.test.js

const { expect } = require('chai')
const FileSystem = require('../../lib/fs/filesystem')
const SyncService = require(
  '../../lib/services/sync-service',
)
const SessionFileTransfer = require(
  '../../lib/services/session-file-transfer',
)
const MemoryFileSystem = require(
  '../fakes/fs/memory-fs',
)

class MessageStream {
  constructor() {
    this.queue = []
    this.waiters = []
    this.peer = null
    this.closed = false
  }
  async writeMessage(value) {
    const bytes = Uint8Array.from(value)
    if (this.peer.waiters.length) {
      const resolve = this.peer.waiters.shift()
      resolve(bytes)
    } else {
      this.peer.queue.push(bytes)
    }
  }
  async readMessage() {
    if (this.queue.length)
      return this.queue.shift()
    return new Promise(resolve => {
      this.waiters.push(resolve)
    })
  }
  async close() {
    this.closed = true
  }
}

function streamPair() {
  const a = new MessageStream()
  const b = new MessageStream()
  a.peer = b
  b.peer = a
  return [a, b]
}

class SessionHub {
  constructor() {
    this.nodes = new Map()
  }
  endpoint(addr) {
    const hub = this
    const node = {
      handler: null,
      async listen(handler) {
        this.handler = handler
        return this
      },
      async dial(peer) {
        const remote = hub.nodes.get(peer)
        if (!remote || !remote.handler)
          throw new Error(`Missing session peer: ${peer}`)
        const [local, incoming] = streamPair()
        Promise.resolve().then(() => {
          remote.handler(incoming)
        })
        return local
      },
    }
    this.nodes.set(addr, node)
    return node
  }
}

function bytes(size, value) {
  const out = new Uint8Array(size)
  out.fill(value)
  return out
}

describe('Session-backed sync transfer', () => {
  it('streams a large file without routed file RPC', async () => {
    const hub = new SessionHub()
    const fsA = new MemoryFileSystem()
    const fsB = new MemoryFileSystem()
    const a = new FileSystem({
      provider: fsA,
    })
    const b = new FileSystem({
      provider: fsB,
    })
    const transferA = new SessionFileTransfer({
      fs: a,
      session: hub.endpoint('alice'),
      chunkSize: 1024,
    })
    const transferB = new SessionFileTransfer({
      fs: b,
      session: hub.endpoint('bob'),
      chunkSize: 1024,
    })

    await transferA.start()
    await transferB.start()
    await a.write(
      'large.bin',
      bytes(128 * 1024, 7),
      {
        mtimeMs: 100,
      },
    )

    const sync = new SyncService({
      fs: fsA,
      transfer: transferA,
      inlineLimit: 1024,
    })
    sync.newk = {
      async send() {
        throw new Error(
          'large file must not use routed RPC',
        )
      },
    }

    const result = await transferA.put(
      'bob',
      'large.bin',
      {
        size: 128 * 1024,
        mtimeMs: 100,
      },
    )

    expect(result).to.include({
      ok: true,
      session: true,
      size: 128 * 1024,
    })
    expect(
      await b.read('large.bin'),
    ).to.deep.equal(
      bytes(128 * 1024, 7),
    )
  })

  it('streams a large pull directly into the writer', async () => {
    const hub = new SessionHub()
    const fsA = new MemoryFileSystem()
    const fsB = new MemoryFileSystem()
    const a = new FileSystem({
      provider: fsA,
    })
    const b = new FileSystem({
      provider: fsB,
    })
    const transferA = new SessionFileTransfer({
      fs: a,
      session: hub.endpoint('alice'),
      chunkSize: 777,
    })
    const transferB = new SessionFileTransfer({
      fs: b,
      session: hub.endpoint('bob'),
      chunkSize: 777,
    })

    await transferA.start()
    await transferB.start()
    await b.write(
      'remote.bin',
      bytes(96 * 1024, 9),
      {
        mtimeMs: 200,
      },
    )

    const out = await transferA.get(
      'bob',
      'remote.bin',
      {
        size: 96 * 1024,
        mtimeMs: 200,
      },
    )

    expect(out).to.include({
      ok: true,
      session: true,
      size: 96 * 1024,
    })
    expect(
      await a.read('remote.bin'),
    ).to.deep.equal(
      bytes(96 * 1024, 9),
    )
  })
})
