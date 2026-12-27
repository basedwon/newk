// test/unit/nkn/nkn-transport.test.js
const { expect } = require('chai')
const codec = require('../../../lib/wire/codec')
const Router = require('../../../lib/core/router')
const Store = require('../../../lib/core/store')
const Identity = require('../../../lib/core/identity')
const NknTransport = require('../../../lib/transport/nkn-transport')
const NknDedupeCache = require('../../../lib/nkn/dedupe-cache')

// A transport with a stubbed client + connector so we can exercise the
// send retry / dedupe policy without a live network.
function stubTransport(opts = {}) {
  const t = new NknTransport({
    sendRetryCount: opts.sendRetryCount,
    reconnectAfterSendFailures:
      opts.reconnectAfterSendFailures,
    logger: opts.logger,
    debug: opts.debug,
  })
  t.router = opts.router || new Router()
  t.sends = []
  let calls = 0
  t.client = {
    getAddr: () => 'me.seed',
    send: async (addr, payload, sendOpts) => {
      calls += 1
      t.sends.push(codec.decode(payload).meta.msgId)
      if (opts.failFirst && calls <= opts.failFirst) throw new Error('timeout')
      if (opts.alwaysFail) throw new Error('timeout')
      return { from: addr, ok: true }
    },
  }
  let reconnects = 0
  t.connector = { status: () => ({ sendable: true }), reconnect: async () => { reconnects += 1 } }
  t.getReconnects = () => reconnects
  return t
}

describe('NknTransport client ownership', () => {
  it(
    'adopts the replacement client after reconnect',
    async () => {
      const transport = new NknTransport({
        sendRetryCount: 0,
      })
      transport.router = new Router()
      const oldClient = {
        getAddr: () => 'alice.old',
        async send() {
          throw new Error(
            'stale client must not send',
          )
        },
      }
      let sent = 0
      const nextClient = {
        getAddr: () => 'alice.new',
        onRequest: null,
        async send() {
          sent += 1
          return codec.encode({
            ok: true,
          })
        },
      }
      transport.client = oldClient
      transport.connector = {
        client: oldClient,
        profile: null,
        status: () => ({
          sendable: true,
        }),
        async reconnect() {
          this.client = nextClient
          return nextClient
        },
      }
      transport.router.route(
        'chat/ping',
        async data => ({
          echo: data.text,
        }),
      )

      await transport.reconnect('test')

      expect(transport.client).to.equal(
        nextClient,
      )
      expect(nextClient.onRequest).to.be.a(
        'function',
      )

      const out = await transport.send(
        'bob',
        {
          action: 'chat/ping',
          data: {
            text: 'hello',
          },
        },
      )
      expect(out.ok).to.equal(true)
      expect(out.data).to.deep.equal({
        ok: true,
      })
      expect(sent).to.equal(1)

      const reply = await nextClient.onRequest({
        src: 'bob',
        payload: {
          action: 'chat/ping',
          data: {
            text: 'back',
          },
        },
        meta: {
          msgId: 'after-reconnect',
        },
      })
      expect(reply).to.deep.equal({
        echo: 'back',
      })
    },
  )

  it('adopts the connector client after automatic recovery', () => {
    const transport = new NknTransport()
    const oldClient = {
      getAddr: () => 'alice.old',
      onRequest: null,
    }
    const activeClient = {
      getAddr: () => 'alice.active',
      onRequest: null,
    }
    const connector = {
      client: oldClient,
      profile: {
        rpcServerAddr: 'rpc://a',
      },
    }

    transport.client = oldClient
    transport.connector = connector
    transport.bind()
    connector.client = activeClient
    transport.events.emit('connected', {}, connector)

    expect(transport.client).to.equal(activeClient)
    expect(activeClient.onRequest).to.be.a('function')
    expect(transport.connected).to.equal(true)
    expect(transport.addr).to.equal('alice.active')
    expect(transport.mode).to.equal('connected')
  })
})

describe('NknTransport.send (policy)', () => {
  it('returns ok with stable msgId on first success', async () => {
    const t = stubTransport()
    const out = await t.send('bob', { action: 'chat/ping', data: { x: 1 } })
    expect(out.ok).to.equal(true)
    expect(out.data).to.deep.equal({ from: 'bob', ok: true })
    expect(t.sends).to.have.length(1)
    expect(out.meta.msgId).to.equal(t.sends[0])
  })
  it('retries a transient failure with the SAME msgId then succeeds', async () => {
    const t = stubTransport({ sendRetryCount: 2, failFirst: 1 })
    const out = await t.send('bob', { action: 'a', data: {} })
    expect(out.ok).to.equal(true)
    expect(t.sends.length).to.equal(2)
    expect(t.sends[0]).to.equal(t.sends[1])
    expect(t.getStatus().metrics.retries).to.equal(1)
  })
  it('recovers a lost reply without rerunning the remote handler', async () => {
    const router = new Router()
    const receiver = new NknTransport({
      router,
      dedupe: new NknDedupeCache({
        ttlMs: 1000,
      }),
    })
    let handled = 0
    router.route('chat/ping', async data => {
      handled += 1
      return {
        ok: true,
        echo: data.text,
      }
    })

    const sender = stubTransport({
      sendRetryCount: 1,
    })
    let attempts = 0
    sender.client.send = async (addr, payload, opts) => {
      attempts += 1
      sender.sends.push(codec.decode(payload).meta.msgId)
      const reply = await receiver.inbound(
        codec.decode(payload),
      )
      if (attempts === 1)
        throw new Error('reply_lost')
      return codec.encode(reply)
    }

    const out = await sender.send('bob', {
      action: 'chat/ping',
      data: {
        text: 'hello',
      },
    })

    expect(out.ok).to.equal(true)
    expect(out.data).to.deep.equal({
      ok: true,
      echo: 'hello',
    })
    expect(attempts).to.equal(2)
    expect(handled).to.equal(1)
    expect(sender.sends[0]).to.equal(sender.sends[1])
    expect(receiver.getStatus().metrics).to.include({
      duplicateMessages: 1,
      replyReplays: 1,
    })
  })
  it('exhausts retries, returns send_failed, and schedules reconnect', async () => {
    const t = stubTransport({ sendRetryCount: 1, reconnectAfterSendFailures: 1, alwaysFail: true })
    const out = await t.send('bob', { action: 'a', data: {} })
    expect(out.ok).to.equal(false)
    expect(out.code).to.equal('send_failed')
    expect(t.sends.length).to.equal(2)
    await new Promise(r => setTimeout(r, 5))
    expect(t.getReconnects()).to.equal(1)
    expect(t.getStatus().metrics.sendFailures).to.equal(1)
  })
  it('uses consecutive failed sends for reconnect threshold', async () => {
    const t = stubTransport({
      sendRetryCount: 0,
      reconnectAfterSendFailures: 2,
      alwaysFail: true,
    })

    const first = await t.send('bob', {
      action: 'a',
      data: {},
    })
    expect(first.ok).to.equal(false)
    expect(t.getReconnects()).to.equal(0)

    const second = await t.send('bob', {
      action: 'a',
      data: {},
    })
    expect(second.ok).to.equal(false)
    await Promise.resolve()
    expect(t.getReconnects()).to.equal(1)
  })
  it('is quiet by default but exposes structured diagnostics', async () => {
    const logged = []
    const diagnostics = []
    const logger = {
      debug(record) {
        logged.push(record)
      },
    }
    const quiet = stubTransport({
      sendRetryCount: 1,
      failFirst: 1,
      logger,
    })
    quiet.events.on('diagnostic', record => {
      diagnostics.push(record)
    })
    await quiet.send('bob', {
      action: 'a',
      data: {},
    })

    expect(logged).to.deep.equal([])
    expect(diagnostics.map(item => item.name)).to.include(
      'send:retry',
    )

    const verbose = stubTransport({
      sendRetryCount: 1,
      failFirst: 1,
      logger,
      debug: true,
    })
    await verbose.send('bob', {
      action: 'a',
      data: {},
    })
    expect(logged.map(item => item.name)).to.include(
      'send:retry',
    )
  })
  it('cast routes through send with noReply', async () => {
    const t = stubTransport()
    let captured = null
    t.client.send = async (addr, payload, sendOpts) => { captured = sendOpts; return true }
    await t.cast('bob', { action: 'a', data: {} })
    expect(captured.noReply).to.equal(true)
  })
  it('encodes the wire frame as MessagePack bytes', async () => {
    const t = stubTransport()
    let wire = null
    t.client.send = async (addr, payload) => { wire = payload; return null }
    await t.send('bob', { action: 'chat/ping', data: { x: 1 } })
    expect(codec.isBinary(wire)).to.equal(true)
    const frame = codec.decode(wire)
    expect(frame.dst).to.equal('bob')
    expect(frame.payload).to.deep.equal({ action: 'chat/ping', data: { x: 1 } })
    expect(frame.meta.msgId).to.be.a('string')
  })
  it('keeps Newk retry ids out of nkn-sdk messageId', async () => {
    const t = stubTransport()
    let sendOpts = null
    let frame = null

    t.client.send = async (addr, payload, opts) => {
      sendOpts = opts
      frame = codec.decode(payload)
      return null
    }

    const out = await t.send('bob', {
      action: 'chat/ping',
      data: {
        x: 1,
      },
    }, {
      messageId: 'consumer-value',
    })

    expect(out.ok).to.equal(true)
    expect(sendOpts).to.not.have.property('messageId')
    expect(frame.meta.msgId).to.equal(out.meta.msgId)
    expect(frame.meta.msgId).to.be.a('string')
  })
  it('throws a remote handler error without retrying', async () => {
    const t = stubTransport({ sendRetryCount: 3 })
    let calls = 0
    t.client.send = async () => { calls += 1; return codec.encode({ __newkError: { message: 'bad input', code: 'E_SCHEMA' } }) }
    let err = null
    try { await t.send('bob', { action: 'a', data: {} }) } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(err.message).to.equal('bad input')
    expect(err.code).to.equal('E_SCHEMA')
    expect(calls).to.equal(1)
  })
})

describe('NknTransport inbound (reply path)', () => {
  async function makeReal() {
    const router = new Router()
    const transport = await new NknTransport({
      identity: await new Identity({ id: 'alice' }).init(),
      router,
      store: await new Store().init(),
      dedupe: new NknDedupeCache({ ttlMs: 1000 }),
    }).init()
    return { router, transport }
  }
  it('returns the handler result as the reply', async () => {
    const { router, transport } = await makeReal()
    router.route('chat/ping', async data => ({ ok: true, echo: data.text }))
    const reply = await transport.inbound({ src: 'p', payload: { action: 'chat/ping', data: { text: 'hi' } }, meta: { msgId: 'r1' } })
    expect(reply).to.deep.equal({ ok: true, echo: 'hi' })
  })
  it('returns an error frame when the handler throws', async () => {
    const { router, transport } = await makeReal()
    router.route('chat/ping', async () => { const e = new Error('nope'); e.code = 'E_X'; throw e })
    const reply = await transport.inbound({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'r2' } })
    expect(reply.__newkError.message).to.equal('nope')
    expect(reply.__newkError.code).to.equal('E_X')
  })
  it('replays a cached remote error without rerunning the handler', async () => {
    const { router, transport } = await makeReal()
    let handled = 0
    router.route('chat/ping', async () => {
      handled += 1
      const err = new Error('bad payload')
      err.code = 'E_BAD'
      throw err
    })

    const msg = {
      src: 'p',
      payload: {
        action: 'chat/ping',
        data: {},
      },
      meta: {
        msgId: 'r-error',
      },
    }

    const first = await transport.inbound(msg)
    const second = await transport.inbound({
      ...msg,
      meta: {
        ...msg.meta,
        attempt: 2,
      },
    })

    expect(first).to.deep.equal(second)
    expect(second.__newkError).to.deep.equal({
      message: 'bad payload',
      code: 'E_BAD',
    })
    expect(handled).to.equal(1)
  })
  it('does not send a reply for a noReply frame', async () => {
    const { router, transport } = await makeReal()
    let ran = 0
    router.route('chat/ping', async () => { ran += 1; return { ok: true } })
    const reply = await transport.inbound({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'r3' }, noReply: true })
    expect(reply).to.equal(undefined)
    await new Promise(r => setTimeout(r, 5))
    expect(ran).to.equal(1)
  })
})

describe('NknTransport dedupe', () => {
  async function makeReal() {
    const router = new Router()
    const transport = await new NknTransport({
      identity: await new Identity({ id: 'alice' }).init(),
      router,
      store: await new Store().init(),
      dedupe: new NknDedupeCache({ ttlMs: 1000 }),
    }).init()
    return { router, transport }
  }
  it('runs the handler once for a repeated msgId', async () => {
    const { router, transport } = await makeReal()
    let count = 0
    router.route('chat/ping', async () => { count += 1; return { ok: true } })
    await transport.inbound({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'dup' } })
    transport.onMessage({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'dup' } })
    expect(count).to.equal(1)
  })
  it('emits a duplicate event for an already-seen msgId', async () => {
    const { router, transport } = await makeReal()
    router.route('chat/ping', async () => ({ ok: true }))
    let dup = 0
    transport.events.on('duplicate', () => { dup += 1 })
    await transport.inbound({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'seen' } })
    transport.onMessage({ src: 'p', payload: { action: 'chat/ping', data: {} }, meta: { msgId: 'seen' } })
    expect(dup).to.equal(1)
  })
})
