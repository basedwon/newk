// test/unit/nkn/native-multiclient-transfer.test.js

const { expect } = require('chai')
const codec = require('../../../lib/wire/codec')
const {
  bytesToHex,
  toBytes,
} = require('../../../lib/bytes')
const FileSystem = require('../../../lib/fs/filesystem')
const NknConnector = require('../../../lib/nkn/connector')
const NknSession = require('../../../lib/nkn/session')
const NknNativeEvents = require(
  '../../../lib/nkn/native/events'
)
const NknNativeMultiClient = require(
  '../../../lib/nkn/native/multiclient'
)
const NknNativeBrowserMultiClient = require(
  '../../../lib/nkn/native/browser-multiclient'
)
const NknNativeNodeMultiClient = require(
  '../../../lib/nkn/native/node-multiclient'
)
const NknNativeBrowserClient = require(
  '../../../lib/nkn/native/browser-client'
)
const NknNativeNodeClient = require(
  '../../../lib/nkn/native/node-client'
)
const {
  NknNativeSessionRuntime,
  SESSION_MARKER,
} = require(
  '../../../lib/nkn/native/session-runtime'
)
const SessionFileTransfer = require(
  '../../../lib/services/session-file-transfer'
)
const {
  addIdentifier,
  addIdentifierPrefix,
  removeIdentifier,
} = NknNativeMultiClient

function delay(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function identity(id, publicByte) {
  const publicKey = publicByte.repeat(32)
  return {
    id,
    seed: '11'.repeat(32),
    pubk: publicKey,
    getAddr() {
      return `${id}.${publicKey}`
    },
    getPublicHex() {
      return publicKey
    },
  }
}

function clientID(addr) {
  return String(addr || '').split('.')[0]
}

class NativeRouteNetworkFake {
  constructor(opts = {}) {
    this.clients = new Map()
    this.failCreate = new Set(opts.failCreate || [])
    this.failSend = new Set(opts.failSend || [])
    this.routeDelay = {
      ...(opts.routeDelay || {}),
    }
    this.sent = []
    this.entropy = 0
  }
  randomBytes(length) {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) {
      out[i] = this.entropy & 0xff
      this.entropy = (this.entropy + 1) & 0xff
    }
    return out
  }
  register(client) {
    this.clients.set(client.getAddr(), client)
  }
  unregister(client) {
    if (this.clients.get(client.getAddr()) === client)
      this.clients.delete(client.getAddr())
  }
}

class PacketClientFake {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new NknNativeEvents()
    this.identity = opts.identity || null
    this.onRequest = opts.onRequest || null
    this.network = opts.fakeNetwork
    this.ready = false
    this.rpcServerAddr = opts.rpcServerAddr || null
  }
  async init(opts = {}) {
    this.opts = {
      ...this.opts,
      ...opts,
    }
    if (opts.events)
      this.events = opts.events
    if (opts.identity)
      this.identity = opts.identity
    if (opts.onRequest)
      this.onRequest = opts.onRequest
    if (opts.fakeNetwork)
      this.network = opts.fakeNetwork
    if (opts.rpcServerAddr !== undefined)
      this.rpcServerAddr = opts.rpcServerAddr
    return this
  }
  getAddr() {
    return this.identity.getAddr()
  }
  getPublicKey() {
    return this.identity.getPublicHex()
  }
  getReadyCount() {
    return this.ready ? 1 : 0
  }
  randomBytes(length) {
    return this.network.randomBytes(length)
  }
  async create(rpcServerAddr) {
    this.rpcServerAddr = rpcServerAddr || null
    const id = clientID(this.getAddr())
    if (this.network.failCreate.has(id)) {
      const err = new Error(`route create failed: ${id}`)
      this.events.emit('connectFailed', err, this)
      throw err
    }
    this.ready = true
    this.network.register(this)
    const node = {
      addr: 'node.test:30001',
      rpcAddr: rpcServerAddr || 'node.test:30003',
      pubkey: '99'.repeat(32),
    }
    this.events.emit('node', node, true, this)
    this.events.emit(
      'connect',
      {
        node,
      },
      this,
    )
    return this
  }
  async send(dest, data, opts = {}) {
    const id = clientID(this.getAddr())
    const bytes = toBytes(data)
    this.network.sent.push({
      src: this.getAddr(),
      dest,
      clientID: id,
      messageId:
        opts.messageId
          ? bytesToHex(opts.messageId)
          : null,
    })
    if (this.network.failSend.has(id)) {
      throw new Error(
        `route send failed: ${id}`,
      )
    }
    const wait = Number(
      this.network.routeDelay[id] || 0,
    )
    if (wait)
      await delay(wait)

    const peer = this.network.clients.get(dest)
    if (!peer)
      throw new Error(`fake peer is offline: ${dest}`)
    const msg = codec.decode(bytes)
    msg.src = this.getAddr()
    const reply = peer.onRequest
      ? await peer.onRequest(msg)
      : undefined
    if (opts.noReply || reply == null)
      return null
    return codec.encode(reply)
  }
  async close() {
    if (!this.ready)
      return this
    this.ready = false
    this.network.unregister(this)
    this.events.emit('disconnect', {}, this)
    this.events.emit('close', this)
    return this
  }
}

class MemoryProvider {
  constructor() {
    this.files = new Map()
  }
  async manifest() {
    return Array.from(this.files.entries())
      .map(([path, record]) => ({
        path,
        size: record.data.byteLength,
        mtimeMs: record.mtimeMs,
      }))
  }
  async stat(path) {
    const record = this.files.get(path)
    if (!record)
      return null
    return {
      path,
      size: record.data.byteLength,
      mtimeMs: record.mtimeMs,
    }
  }
  async read(path) {
    const record = this.files.get(path)
    if (!record)
      throw new Error(`missing memory file: ${path}`)
    return Uint8Array.from(record.data)
  }
  async write(path, value, opts = {}) {
    this.files.set(path, {
      data: Uint8Array.from(toBytes(value)),
      mtimeMs: Number(opts.mtimeMs || 0),
    })
  }
}

function multi(network, who, opts = {}) {
  return new NknNativeMultiClient({
    ...opts,
    identity: who,
    ClientType: PacketClientFake,
    fakeNetwork: network,
    numSubClients:
      opts.numSubClients || 3,
    responseTimeout: 1000,
  })
}

async function openPair(opts = {}) {
  const network = new NativeRouteNetworkFake(opts)
  const aliceIdentity = identity('alice', 'a1')
  const bobIdentity = identity('bob', 'b2')
  const alice = multi(
    network,
    aliceIdentity,
    opts.alice || {},
  )
  const bob = multi(
    network,
    bobIdentity,
    opts.bob || {},
  )
  await alice.create('node.test:30003')
  await bob.create('node.test:30003')
  await Promise.allSettled([
    ...alice.createTasks,
    ...bob.createTasks,
  ])
  return {
    network,
    alice,
    bob,
    aliceIdentity,
    bobIdentity,
  }
}

function bytes(size) {
  const out = new Uint8Array(size)
  for (let i = 0; i < out.length; i++)
    out[i] = i & 0xff
  return out
}

describe('native NKN MultiClient + transfer plane', () => {
  it('matches official __N__ identifier compatibility', () => {
    expect(addIdentifier('alice', 0))
      .to.equal('__0__.alice')
    expect(addIdentifierPrefix('alice.pub', '__2__'))
      .to.equal('__2__.alice.pub')
    expect(removeIdentifier('__2__.alice.pub'))
      .to.deep.equal({
        addr: 'alice.pub',
        clientID: '__2__',
      })
  })

  it('creates prefixed routes behind one logical address', async () => {
    const network = new NativeRouteNetworkFake()
    const who = identity('alice', 'a1')
    const client = multi(network, who)
    await client.create('node.test:30003')
    await Promise.allSettled(client.createTasks)

    expect(client.getAddr()).to.equal(who.getAddr())
    expect(Object.keys(client.clients).sort())
      .to.deep.equal(['__0__', '__1__', '__2__'])
    expect(client.clients.__0__.getAddr())
      .to.equal(`__0__.${who.getAddr()}`)
    expect(client.getReadyCount()).to.equal(3)
    await client.close()
  })

  it('is ready when only one native route survives', async () => {
    const network = new NativeRouteNetworkFake({
      failCreate: ['__0__', '__2__'],
    })
    const client = multi(
      network,
      identity('alice', 'a1'),
    )
    await client.create('node.test:30003')
    await Promise.allSettled(client.createTasks)

    expect(client.getReadyCount()).to.equal(1)
    expect(client.readyClientIDs())
      .to.deep.equal(['__1__'])
    await client.close()
  })

  it('races routes with one packet id and one handler run', async () => {
    const pair = await openPair({
      routeDelay: {
        __0__: 15,
        __1__: 1,
        __2__: 8,
      },
    })
    let runs = 0
    pair.bob.onRequest = async msg => {
      runs += 1
      return {
        ok: true,
        value: msg.payload.value,
      }
    }
    const frame = codec.encode({
      payload: {
        action: 'fixture/race',
        value: 7,
      },
      meta: {
        msgId: 'logical-race-1',
      },
    })

    const reply = await pair.alice.send(
      pair.bobIdentity.getAddr(),
      frame,
    )
    await delay(25)

    const sent = pair.network.sent
      .filter(item => item.src.includes('alice'))
    expect(new Set(sent.map(item => item.messageId)).size)
      .to.equal(1)
    expect(sent).to.have.length(3)
    expect(runs).to.equal(1)
    expect(codec.decode(reply)).to.deep.equal({
      ok: true,
      value: 7,
    })
    expect(pair.alice.status().metrics.routeWins)
      .to.equal(1)
    await pair.alice.close()
    await pair.bob.close()
  })

  it('does not bypass routed admission on native retransmission', async () => {
    const pair = await openPair({ bob: { transportOwnsDedupe: true } })
    let admitted = true
    pair.bob.onRequest = msg => admitted ? { src: msg.src } : false
    const msg = {
      src: `__0__.${pair.aliceIdentity.getAddr()}`,
      payload: { action: 'probe' },
      meta: { msgId: 'revoked' },
    }
    try {
      expect(await pair.bob.handleInbound('__0__', msg))
        .to.deep.equal({ src: pair.aliceIdentity.getAddr() })
      admitted = false
      expect(await pair.bob.handleInbound('__1__', msg)).to.equal(false)
    } finally {
      await Promise.all([pair.alice.close(), pair.bob.close()])
    }
  })

  it('supports a measured first-route policy', async () => {
    const pair = await openPair({
      alice: {
        routePolicy: 'first',
      },
    })
    pair.bob.onRequest = async () => ({ ok: true })

    await pair.alice.send(
      pair.bobIdentity.getAddr(),
      codec.encode({
        payload: {
          action: 'fixture/first',
        },
        meta: {
          msgId: 'logical-first-1',
        },
      }),
    )

    const sent = pair.network.sent
      .filter(item => item.src.includes('alice'))
    expect(sent).to.have.length(1)
    expect(sent[0].clientID).to.equal('__0__')
    expect(pair.alice.status().routes[0].stats.wins)
      .to.equal(1)
    await pair.alice.close()
    await pair.bob.close()
  })

  it('survives a failed route and records it', async () => {
    const pair = await openPair()
    pair.network.failSend.add('__0__')
    pair.bob.onRequest = async () => ({ ok: true })

    const reply = await pair.alice.send(
      pair.bobIdentity.getAddr(),
      codec.encode({
        payload: {
          action: 'fixture/fallback',
        },
        meta: {
          msgId: 'logical-fallback-1',
        },
      }),
    )

    expect(codec.decode(reply)).to.deep.equal({ ok: true })
    expect(pair.alice.status().metrics.routeFailures)
      .to.be.greaterThan(0)
    expect(pair.alice.status().routes[0].stats.failures)
      .to.be.greaterThan(0)
    await pair.alice.close()
    await pair.bob.close()
  })

  it('lets the connector reuse the native MultiClient owner', async () => {
    const network = new NativeRouteNetworkFake()
    const who = identity('alice', 'a1')
    const client = multi(network, who, {
      numSubClients: 2,
    })
    const connector = new NknConnector({
      client,
      identity: who,
      rpcServers: ['node.test:30003'],
      numSubClients: 2,
      minReady: 1,
      forever: false,
      maxConnectRounds: 1,
      connectTimeout: 1000,
      retryDelay: 0,
    })

    const first = await connector.start()
    expect(first).to.equal(client)
    expect(first.getReadyCount()).to.be.greaterThan(0)
    expect(connector.getNodes()).to.have.length(1)

    const second = await connector.reconnect(
      'phase-05-native',
    )
    expect(second).to.equal(client)
    expect(second.getReadyCount()).to.be.greaterThan(0)
    await connector.stop()
  })

  it('dedupes one session frame across redundant routes', async () => {
    const pair = await openPair()
    const bobSession = new NknSession({
      client: pair.bob,
    })
    let sessions = 0
    await bobSession.listen(async stream => {
      sessions += 1
      await stream.readMessage()
    })
    const aliceSession = new NknSession({
      client: pair.alice,
    })
    const stream = await aliceSession.dial(
      pair.bobIdentity.getAddr(),
    )
    await stream.writeMessage(bytes(32))
    await delay(5)

    expect(sessions).to.equal(1)
    expect(pair.bob.status().sessions.metrics.duplicateFrames)
      .to.be.greaterThan(0)
    await stream.close()
    await pair.alice.close()
    await pair.bob.close()
  })

  it('round-trips 256 KiB through the Newk session seam', async () => {
    const pair = await openPair()
    const bobSession = new NknSession({
      client: pair.bob,
    })
    await bobSession.listen(async stream => {
      const value = await stream.readMessage()
      await stream.writeMessage(value)
    })
    const aliceSession = new NknSession({
      client: pair.alice,
    })
    const payload = bytes(256 * 1024)

    const reply = await aliceSession.request(
      pair.bobIdentity.getAddr(),
      payload,
    )

    expect(reply.byteLength).to.equal(payload.byteLength)
    expect(bytesToHex(reply)).to.equal(bytesToHex(payload))
    await pair.alice.close()
    await pair.bob.close()
  })

  it('rejects a session source outside the listen policy', async () => {
    const runtime = new NknNativeSessionRuntime()
    await runtime.listen(['bob.allowed'])
    let error = null

    try {
      await runtime.receive(
        'alice.denied',
        {
          [SESSION_MARKER]: {
            version: 1,
            sessionId: 'session-1',
            frameId: 'frame-1',
            type: 'open',
          },
        },
      )
    } catch (err) {
      error = err
    }

    expect(error).to.be.instanceOf(Error)
    expect(error.code).to.equal('addr_not_allowed')
  })

  it('moves a 512 KiB file without NCP ownership', async () => {
    const pair = await openPair()
    const aliceProvider = new MemoryProvider()
    const bobProvider = new MemoryProvider()
    const aliceFs = new FileSystem({
      provider: aliceProvider,
    })
    const bobFs = new FileSystem({
      provider: bobProvider,
    })
    const payload = bytes(512 * 1024)
    await aliceFs.write('large.bin', payload, {
      mtimeMs: 1234,
    })

    const bobTransfer = new SessionFileTransfer({
      fs: bobFs,
      session: new NknSession({
        client: pair.bob,
      }),
      chunkSize: 64 * 1024,
    })
    const aliceTransfer = new SessionFileTransfer({
      fs: aliceFs,
      session: new NknSession({
        client: pair.alice,
      }),
      chunkSize: 64 * 1024,
    })
    await bobTransfer.start()

    const result = await aliceTransfer.put(
      pair.bobIdentity.getAddr(),
      'large.bin',
      {
        size: payload.byteLength,
        mtimeMs: 1234,
      },
    )
    const received = await bobFs.read('large.bin')

    expect(result).to.include({
      ok: true,
      session: true,
      size: payload.byteLength,
    })
    expect(bytesToHex(received)).to.equal(bytesToHex(payload))
    await pair.alice.close()
    await pair.bob.close()
  })

  it('keeps browser and Node MultiClient ports explicit', () => {
    const browser = new NknNativeBrowserMultiClient()
    const node = new NknNativeNodeMultiClient()

    expect(browser.ClientType).to.equal(NknNativeBrowserClient)
    expect(node.ClientType).to.equal(NknNativeNodeClient)
  })
})
