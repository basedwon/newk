// test/unit/nkn/client-lifecycle.test.js
const { expect } = require('chai')
const NknClient = require('../../../lib/nkn/client')
const codec = require('../../../lib/wire/codec')

function socket() {
  return {
    readyState: 0,
    closeHandlers: [],
    addEventListener(name, fn) {
      if (name === 'close') this.closeHandlers.push(fn)
    },
    open() {
      this.readyState = 1
    },
    close(event = {}) {
      this.readyState = 3
      for (const fn of this.closeHandlers)
        fn(event)
    },
  }
}

function rawClient(opts = {}) {
  const ws = opts.ws || socket()
  const handlers = {
    connect: [],
    connectFailed: [],
    message: [],
    wsError: [],
  }
  return {
    ws,
    handlers,
    clients: opts.clients || null,
    onConnect(fn) { this.handlers.connect.push(fn) },
    onConnectFailed(fn) { this.handlers.connectFailed.push(fn) },
    onMessage(fn) { this.handlers.message.push(fn) },
    onWsError(fn) { this.handlers.wsError.push(fn) },
    emit(name, ...args) {
      for (const fn of this.handlers[name])
        fn(...args)
    },
    async close() {
      this.ws.close()
    },
  }
}

describe('NknClient trusted lifecycle adapter', () => {
  it('takes source and reply proof from the encrypted NKN envelope', async () => {
    const client = new NknClient({})
    const raw = rawClient()
    const proof = Uint8Array.from([7, 8, 9])
    const seen = []
    client.onRequest = async msg => {
      seen.push(msg)
      return { ok: true }
    }
    client.bind(raw)

    const reply = await raw.handlers.message[0]({
      src: 'envelope.peer.public-key',
      isEncrypted: true,
      payload: codec.encode({
        src: 'wire-forgery',
        payload: { action: 'ping' },
        replyProof: proof,
      }),
    })

    expect(seen).to.have.length(1)
    expect(seen[0].src).to.equal('envelope.peer.public-key')
    expect(seen[0].replyProof).to.deep.equal(proof)
    expect(codec.decode(reply)).to.deep.equal({ ok: true })
  })

  it('rejects raw messages without an encrypted envelope source', async () => {
    const client = new NknClient({})
    const raw = rawClient()
    let calls = 0
    client.onRequest = async () => { calls += 1 }
    client.bind(raw)
    const payload = codec.encode({ payload: { action: 'ping' } })

    expect(await raw.handlers.message[0]({
      isEncrypted: true,
      payload,
    })).to.equal(false)
    expect(await raw.handlers.message[0]({
      src: 'peer.public-key',
      isEncrypted: false,
      payload,
    })).to.equal(false)
    expect(calls).to.equal(0)
  })

  it('rejects oversized raw frames before decode', async () => {
    const client = new NknClient({ maxFrameBytes: 1 })
    const raw = rawClient()
    let calls = 0
    client.onRequest = async () => { calls += 1 }
    client.bind(raw)

    expect(await raw.handlers.message[0]({
      src: 'peer.public-key',
      isEncrypted: true,
      payload: Uint8Array.of(1, 2),
    })).to.equal(false)
    expect(calls).to.equal(0)
  })

  it('forces encrypted egress for authenticated replies', async () => {
    const client = new NknClient({ authenticatedReplies: true })
    let sent = null
    client.client = {
      async send(addr, payload, opts) {
        sent = { addr, payload, opts }
        return null
      },
    }

    await client.send('peer.public-key', Uint8Array.of(1), {
      authenticatedReplies: true,
    })

    expect(sent.opts).to.include({
      authenticatedReplies: true,
      encrypt: true,
    })
  })

  it('does not count an open SDK socket before registration', () => {
    const raw = rawClient()
    const client = new NknClient({})
    client.bind(raw)
    raw.ws.open()
    raw.isReady = false

    expect(client.getReadyCount()).to.equal(0)

    raw.isReady = true
    raw.emit('connect', {})
    expect(client.getReadyCount()).to.equal(1)
  })

  it('ignores a replaced SDK socket closing', () => {
    const raw = rawClient()
    const client = new NknClient({})
    let disconnects = 0
    client.events.on('disconnect', () => { disconnects += 1 })
    client.bind(raw)

    raw.isReady = true
    raw.ws.open()
    raw.emit('connect', {})
    const oldSocket = raw.ws
    raw.ws = socket()
    raw.ws.open()
    expect(client.getReadyCount()).to.equal(0) // SDK isReady is stale.
    raw.emit('connect', {})
    oldSocket.close()

    expect(client.isReady()).to.equal(true)
    expect(disconnects).to.equal(0)
  })

  it('keeps a surviving multiclient link ready', () => {
    const first = rawClient()
    const second = rawClient()
    const raw = rawClient({
      clients: {
        first,
        second,
      },
    })
    const client = new NknClient({ minReady: 1 })
    let disconnects = 0
    client.events.on('disconnect', () => { disconnects += 1 })
    client.bind(raw)

    first.ws.open()
    first.emit('connect', {})
    second.ws.open()
    second.emit('connect', {})
    first.ws.close()

    expect(client.getReadyCount()).to.equal(1)
    expect(client.isReady()).to.equal(true)
    expect(disconnects).to.equal(0)
  })

  it('disconnects below minReady and ignores closed-generation callbacks', async () => {
    const first = rawClient()
    const second = rawClient()
    const raw = rawClient({
      clients: {
        first,
        second,
      },
    })
    const client = new NknClient({ minReady: 2 })
    const events = []
    client.events.on('connect', () => events.push('connect'))
    client.events.on('disconnect', data => events.push(data))
    client.events.on('message', () => events.push('message'))
    client.bind(raw)

    first.ws.open()
    first.emit('connect', {})
    second.ws.open()
    second.emit('connect', {})
    first.ws.close({ code: 1006 })

    expect(events).to.deep.equal([
      'connect',
      {
        reason: 'sdk-close',
        event: { code: 1006 },
        readyCount: 1,
        minReady: 2,
      },
    ])

    await client.close()
    second.emit('connect', {})
    const result = await raw.handlers.message[0]({
      src: 'peer.public-key',
      isEncrypted: true,
      payload: codec.encode({ payload: { action: 'late' } }),
    })

    expect(result).to.equal(false)
    expect(events).to.have.length(2)
  })
})
