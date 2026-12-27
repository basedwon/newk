// test/unit/nkn/native-packet-runtime.test.js

const { expect } = require('chai')
const codec = require('../../../lib/wire/codec')
const NknConnector = require('../../../lib/nkn/connector')
const NknNativeEvents = require(
  '../../../lib/nkn/native/events'
)
const NknNativePacketClient = require(
  '../../../lib/nkn/native/packet-client'
)
const {
  NknNativeRpc,
} = require('../../../lib/nkn/native/rpc')
const {
  NknNativeResponseTable,
} = require(
  '../../../lib/nkn/native/response-table'
)
const {
  NknNativeKey,
} = require(
  '../../../lib/nkn/native/crypto/key'
)
const {
  ClientMessageType,
  CompressionType,
} = require(
  '../../../lib/nkn/native/protocol/constants'
)
const {
  decodeClientMessage,
  decodeOutboundMessage,
  encodeClientMessage,
  encodeInboundMessage,
} = require(
  '../../../lib/nkn/native/protocol/client-message'
)

const NODE_PUBLIC = '99'.repeat(32)
const CHALLENGE = '42'.repeat(32)

function waitTurn() {
  return new Promise(resolve => {
    setTimeout(resolve, 0)
  })
}

function identity(id, seedByte) {
  const seed = seedByte.repeat(32)
  const key = new NknNativeKey(seed)
  const publicKey = key.publicKey
  key.close()
  const addr = `${id}.${publicKey}`

  return {
    id,
    seed,
    getAddr() {
      return addr
    },
    getPublicHex() {
      return publicKey
    },
  }
}

class LinkFake {
  constructor(network, opts = {}) {
    this.network = network
    this.opts = opts
    this.events = new NknNativeEvents()
    this.state = 'idle'
    this.addr = null
    this.url = opts.url || null
  }

  on(name, fn) {
    this.events.on(name, fn)
    return this
  }

  off(name, fn) {
    this.events.off(name, fn)
    return this
  }

  emit(name, ...args) {
    this.events.emit(name, ...args)
    return this
  }

  isOpen() {
    return this.state === 'open'
  }

  async connect(url = this.url) {
    this.url = url || this.url
    this.state = 'open'
    this.emit('open', this)
    this.network.open(this)
    return this
  }

  send(value) {
    if (!this.isOpen())
      throw new Error('fake link is not open')
    this.network.send(this, value)
    return true
  }

  close() {
    if (this.state === 'closed')
      return this
    this.state = 'closed'
    this.network.close(this)
    this.emit('close', {}, this)
    return this
  }

  status() {
    return {
      kind: 'fake-websocket',
      state: this.state,
      open: this.isOpen(),
      url: this.url,
    }
  }
}

class NativeNetworkFake {
  constructor(opts = {}) {
    this.opts = opts
    this.links = new Map()
    this.control = []
    this.receipts = 0
    this.outbound = 0
    this.redirects = 0
    this.routingProof = opts.routingProof || null
  }

  rpc() {
    return {
      getWsAddr: async () => ({
        addr: 'node.test:30001',
        rpcAddr: 'node.test:30003',
        pubkey: NODE_PUBLIC,
      }),
      getWssAddr: async () => ({
        addr: 'node.test:30002',
        rpcAddr: 'node.test:30003',
        pubkey: NODE_PUBLIC,
      }),
      getPeerAddr: async () => {
        throw new Error('RTC is outside this fake')
      },
    }
  }

  createLink(opts = {}) {
    return new LinkFake(this, opts)
  }

  open(link) {
    link.emit(
      'message',
      JSON.stringify({
        Action: 'authChallenge',
        Challenge: CHALLENGE,
      }),
      link,
    )
  }

  close(link) {
    if (link.addr)
      this.links.delete(link.addr)
  }

  setClient(link, msg) {
    link.addr = msg.Addr
    this.links.set(link.addr, link)
    this.control.push(msg)

    if (this.opts.redirectOnce && !this.redirects) {
      this.redirects += 1
      link.emit(
        'message',
        JSON.stringify({
          Error: 48001,
          Result: {
            addr: this.opts.redirectAddr || 'redirect.test:30001',
            rpcAddr: 'redirect.test:30003',
            pubkey: NODE_PUBLIC,
          },
        }),
        link,
      )
      return
    }

    link.emit(
      'message',
      JSON.stringify({
        Action: 'setClient',
        Error: 0,
        Result: {
          sigChainBlockHash: 'aa'.repeat(32),
          node: {
            addr: 'node.test:30001',
            rpcAddr: 'node.test:30003',
          },
        },
      }),
      link,
    )
  }

  route(link, packet) {
    const clientMessage = decodeClientMessage(packet)
    if (
      clientMessage.messageType ===
      ClientMessageType.RECEIPT
    ) {
      this.receipts += 1
      return
    }
    if (
      clientMessage.messageType !==
      ClientMessageType.OUTBOUND_MESSAGE
    ) {
      throw new Error('unexpected fake client message')
    }

    this.outbound += 1
    const outbound = decodeOutboundMessage(
      clientMessage.message,
    )
    const dest = outbound.dests[0] || outbound.dest
    const payload = outbound.payloads[0] || outbound.payload
    const peer = this.links.get(dest)
    if (!peer)
      throw new Error(`fake peer is offline: ${dest}`)

    const inbound = encodeInboundMessage({
      src: link.addr,
      payload,
      previousRoutingProof:
        this.routingProof || new Uint8Array(0),
    })
    peer.emit(
      'message',
      encodeClientMessage({
        messageType:
          ClientMessageType.INBOUND_MESSAGE,
        message: inbound,
        compressionType:
          CompressionType.COMPRESSION_NONE,
      }),
      peer,
    )
  }

  send(link, value) {
    if (typeof value === 'string') {
      const msg = JSON.parse(value)
      if (msg.Action !== 'setClient')
        throw new Error('unexpected fake control action')
      this.setClient(link, msg)
      return
    }
    this.route(link, value)
  }
}

function packetClient(network, who) {
  return new NknNativePacketClient({
    identity: who,
    rpc: network.rpc(),
    createLink: opts => network.createLink(opts),
    connectTimeout: 1000,
    authChallengeTimeout: 50,
    responseTimeout: 1000,
  })
}

async function openPair(opts = {}) {
  const network = new NativeNetworkFake(opts)
  const aliceIdentity = identity('alice', '01')
  const bobIdentity = identity('bob', '02')
  const alice = packetClient(network, aliceIdentity)
  const bob = packetClient(network, bobIdentity)

  await alice.create('node.test:30003')
  await bob.create('node.test:30003')

  return {
    network,
    alice,
    bob,
    aliceIdentity,
    bobIdentity,
  }
}

describe('native NKN packet runtime', () => {
  it('uses the exact JSON-RPC method and params contract', async () => {
    let call = null
    const rpc = new NknNativeRpc({
      fetch: async (url, opts) => {
        call = {
          url,
          opts,
          body: JSON.parse(opts.body),
        }
        return {
          ok: true,
          async json() {
            return {
              result: {
                addr: 'node.test:30001',
              },
            }
          },
        }
      },
    })

    const result = await rpc.getWsAddr(
      'alice.public',
      'node.test:30003',
    )

    expect(call.url).to.equal(
      'http://node.test:30003',
    )
    expect(call.opts.method).to.equal('POST')
    expect(call.body).to.deep.include({
      jsonrpc: '2.0',
      method: 'getwsaddr',
    })
    expect(call.body.params).to.deep.equal({
      address: 'alice.public',
    })
    expect(result.addr).to.equal('node.test:30001')
  })

  it('reverses the upstream RTC forwarding encoding, not key length', async () => {
    const pubkey = 'f0123456789abcde'.repeat(4)
    const id = 'fedcba9876543210'.repeat(4)
    const forward = hex => Buffer.from(hex, 'base64').toString('hex')
    const canonical = { addr: 'node.test:30002', pubkey, id, sdp: 'answer' }
    let result = canonical
    const rpc = new NknNativeRpc({
      fetch: async () => ({ async json() { return { result } } }),
    })
    expect(await rpc.getPeerAddr('alice.public', 'offer')).to.deep.equal(canonical)
    result = { ...canonical, pubkey: forward(pubkey), id: forward(id) }
    expect(result.pubkey).to.have.length(96)
    expect(await rpc.getPeerAddr('alice.public', 'offer')).to.deep.equal(canonical)
    result.pubkey = 'ff'.repeat(48)
    let error
    try {
      await rpc.getPeerAddr('alice.public', 'offer')
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.equal('Invalid forwarded NKN RTC node identity')
  })

  it('surfaces structured JSON-RPC server failures', async () => {
    const rpc = new NknNativeRpc({
      fetch: async () => ({
        ok: true,
        async json() {
          return {
            error: {
              code: -42001,
              message: 'invalid method',
            },
          }
        },
      }),
    })

    let error = null
    try {
      await rpc.getWsAddr('alice.public', 'node.test:30003')
    } catch (err) {
      error = err
    }

    expect(error).to.be.instanceOf(Error)
    expect(error.code).to.equal(42001)
  })

  it('correlates and clears native response ids', async () => {
    const table = new NknNativeResponseTable()
    const id = Uint8Array.from([1, 2, 3])
    const waiting = table.wait(id, 100)

    expect(table.status().pending).to.equal(1)
    expect(table.resolve(id, 'ok')).to.equal(true)
    expect(await waiting).to.equal('ok')
    expect(table.status().pending).to.equal(0)
  })

  it('times out a native response without leaking the entry', async () => {
    const table = new NknNativeResponseTable()
    const id = Uint8Array.from([4, 5, 6])
    let error = null

    try {
      await table.wait(id, 5)
    } catch (err) {
      error = err
    }

    expect(error).to.be.instanceOf(Error)
    expect(error.code).to.equal('response_timeout')
    expect(table.status().pending).to.equal(0)
  })

  it('authenticates setClient with challenge salt and signature', async () => {
    const network = new NativeNetworkFake()
    const alice = packetClient(
      network,
      identity('alice', '03'),
    )

    await alice.create('node.test:30003')

    expect(network.control).to.have.length(1)
    expect(network.control[0].Action).to.equal('setClient')
    expect(network.control[0].Addr).to.equal(alice.getAddr())
    expect(network.control[0].ClientSalt).to.match(
      /^[0-9a-f]{64}$/,
    )
    expect(network.control[0].Signature).to.match(
      /^[0-9a-f]{128}$/,
    )
    expect(alice.isReady()).to.equal(true)
    expect(alice.sigChainBlockHash).to.equal(
      'aa'.repeat(32),
    )
  })

  it('keeps native packet diagnostics quiet and structured', async () => {
    const network = new NativeNetworkFake()
    const alice = packetClient(
      network,
      identity('alice', '04'),
    )
    const records = []
    alice.on('diagnostic', record => {
      records.push(record)
    })

    await alice.create('node.test:30003')

    expect(records.length).to.be.greaterThan(0)
    expect(records[0]).to.include({
      scope: 'nkn',
      owner: 'native-packet',
    })
    expect(records.some(record => {
      return record.name === 'connect:ready'
    })).to.equal(true)
  })

  it('request/replies between two encrypted native clients', async () => {
    const {
      alice,
      bob,
      bobIdentity,
    } = await openPair()

    bob.onRequest = async msg => ({
      ok: true,
      secureWire: true,
      action: msg.payload.action,
      value: msg.payload.data.value,
    })
    const frame = codec.encode({
      dst: bobIdentity.getAddr(),
      payload: {
        action: 'fixture/ping',
        data: {
          value: 7,
        },
      },
      meta: {
        msgId: 'newk-logical-1',
      },
      noReply: false,
    })

    const reply = await alice.send(
      bobIdentity.getAddr(),
      frame,
      {
        encrypt: true,
      },
    )

    expect(codec.decode(reply)).to.deep.equal({
      ok: true,
      secureWire: true,
      action: 'fixture/ping',
      value: 7,
    })
  })

  it('resolves ACK as null when the handler returns no value', async () => {
    const {
      alice,
      bob,
      bobIdentity,
    } = await openPair()

    bob.onRequest = async () => undefined
    const reply = await alice.send(
      bobIdentity.getAddr(),
      codec.encode({
        payload: {
          action: 'fixture/ack',
          data: {},
        },
        meta: {
          msgId: 'newk-logical-2',
        },
      }),
    )

    expect(reply).to.equal(null)
    expect(alice.status().pendingResponses).to.equal(0)
  })

  it('honors noReply without allocating response state', async () => {
    const {
      alice,
      bob,
      bobIdentity,
    } = await openPair()
    let seen = null
    bob.onRequest = async msg => {
      seen = msg.payload.data.value
      return {
        ignored: true,
      }
    }

    const reply = await alice.send(
      bobIdentity.getAddr(),
      codec.encode({
        payload: {
          action: 'fixture/cast',
          data: {
            value: 'cast-ok',
          },
        },
        meta: {
          msgId: 'newk-logical-3',
        },
        noReply: true,
      }),
      {
        noReply: true,
      },
    )
    await waitTurn()

    expect(reply).to.equal(null)
    expect(seen).to.equal('cast-ok')
    expect(alice.status().pendingResponses).to.equal(0)
  })

  it('signs a receipt before processing an inbound request', async () => {
    const {
      network,
      alice,
      bob,
      bobIdentity,
    } = await openPair({
      routingProof: Uint8Array.from([
        7,
        8,
        9,
      ]),
    })
    bob.onRequest = async () => ({
      ok: true,
    })

    await alice.send(
      bobIdentity.getAddr(),
      codec.encode({
        payload: {
          action: 'fixture/receipt',
          data: {},
        },
        meta: {
          msgId: 'newk-logical-4',
        },
      }),
    )

    expect(network.receipts).to.be.greaterThan(0)
  })

  for (const phase of ['assignment', 'redirect']) {
    it(`rejects an explicit plaintext ${phase} when tls is true`, async () => {
      const network = new NativeNetworkFake({
        redirectOnce: phase === 'redirect',
        redirectAddr: 'ws://redirect.test:30001',
      })
      const rpc = network.rpc()
      const links = []
      if (phase === 'assignment') {
        rpc.getWssAddr = async () => ({ addr: 'ws://node.test:30001' })
      }
      const client = new NknNativePacketClient({
        tls: true,
        identity: identity('alice', '05'),
        rpc,
        createLink: opts => {
          links.push(opts.url)
          return network.createLink(opts)
        },
      })
      let error
      try {
        await client.create('https://bootstrap.test')
      } catch (err) {
        error = err
      } finally {
        await client.close()
      }
      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.include('cannot use a ws:// address')
      expect(links).to.deep.equal(phase === 'redirect'
        ? ['wss://node.test:30002'] : [])
    })
  }

  it(
    'follows a bounded wrong-node redirect without owning reconnect',
    async () => {
      const network = new NativeNetworkFake({
        redirectOnce: true,
      })
      const alice = packetClient(
        network,
        identity('alice', '05'),
      )

      await alice.create('node.test:30003')

      expect(network.redirects).to.equal(1)
      expect(alice.metrics.redirects).to.equal(1)
      expect(alice.isReady()).to.equal(true)
      expect(alice.getNodes()).to.have.length(2)
    },
  )

  it(
    'lets the connector adopt native readiness and remember its node',
    async () => {
      const network = new NativeNetworkFake()
      const who = identity('alice', '06')
      const native = packetClient(network, who)
      const connector = new NknConnector({
        client: native,
        identity: who,
        rpcServers: ['node.test:30003'],
        minReady: 1,
        numSubClients: 1,
        forever: false,
        maxConnectRounds: 1,
        connectTimeout: 1000,
        retryDelay: 0,
      })
      const diagnostics = []
      connector.on('diagnostic', record => {
        diagnostics.push(record)
      })

      const client = await connector.start()

      expect(client).to.equal(native)
      expect(connector.status().sendable).to.equal(true)
      expect(connector.getNodes()).to.have.length(1)
      expect(connector.getNodes()[0].rpcAddr).to.equal(
        'node.test:30003',
      )
      expect(diagnostics.some(record => {
        return record.owner === 'native-packet'
      })).to.equal(true)

      const reconnected =
        await connector.reconnect(
          'phase-04-native',
        )
      expect(reconnected).to.equal(native)
      expect(connector.status().sendable).to.equal(true)

      await connector.stop()
    },
  )

  it(
    'rejects Phase 05 MultiClient work at the Phase 04 boundary',
    async () => {
      const network = new NativeNetworkFake()
      const alice = packetClient(
        network,
        identity('alice', '07'),
      )
      let error = null

      try {
        await alice.create('node.test:30003', 3)
      } catch (err) {
        error = err
      }

      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.include('Phase 05')
    },
  )
})
