// test/integration/nkn/scenario.test.js

const { expect } = require('chai')
const codec = require('../../../lib/wire/codec')
const Router = require('../../../lib/core/router')
const NknTransport = require(
  '../../../lib/transport/nkn-transport',
)
const NknDedupeCache = require(
  '../../../lib/nkn/dedupe-cache',
)
const {
  SimNetwork,
  SimPeer,
} = require('../../fakes/nkn/sim-network')

function makeReceiver(network, opts = {}) {
  const router = new Router()
  const transport = new NknTransport({
    router,
    dedupe: new NknDedupeCache({
      ttlMs: 1000,
    }),
  })
  let handled = 0

  router.route('chat/ping', async data => {
    handled += 1
    if (opts.remoteError) {
      const err = new Error('remote rejected')
      err.code = 'E_REMOTE'
      throw err
    }
    return {
      ok: true,
      echo: data.text,
    }
  })

  network.addPeer(new SimPeer({
    addr: 'bob.seed',
    onReceive: async message => {
      const frame = codec.decode(message.payload)
      const reply = await transport.inbound(frame)
      return codec.encode(reply)
    },
  }))

  return {
    transport,
    getHandled: () => handled,
  }
}

function makeSender(network, opts = {}) {
  let reconnects = 0
  const client = {
    addr: 'alice.seed',
    getAddr() {
      return this.addr
    },
    async send(dest, payload, sendOpts) {
      return network.send(
        this,
        dest,
        payload,
        sendOpts,
      )
    },
  }
  const connector = {
    status() {
      return {
        sendable: true,
      }
    },
    async reconnect() {
      reconnects += 1
    },
  }
  const transport = new NknTransport({
    client,
    connector,
    sendRetryCount:
      opts.sendRetryCount != null
        ? opts.sendRetryCount
        : 1,
    sendRetryDelayMs: 1,
    reconnectAfterSendFailures:
      opts.reconnectAfterSendFailures != null
        ? opts.reconnectAfterSendFailures
        : 2,
  })

  return {
    transport,
    getReconnects: () => reconnects,
  }
}

async function ping(transport, text = 'hi') {
  return transport.send('bob.seed', {
    action: 'chat/ping',
    data: {
      text,
    },
  })
}

describe('NKN deterministic failure matrix', () => {
  it('retries a lost request with one remote execution', async () => {
    const network = new SimNetwork()
    const receiver = makeReceiver(network)
    const sender = makeSender(network)

    network.setSendBehavior(
      'alice.seed->bob.seed',
      ['timeout'],
    )

    const out = await ping(sender.transport)

    expect(out.ok).to.equal(true)
    expect(out.data.echo).to.equal('hi')
    expect(receiver.getHandled()).to.equal(1)
    expect(sender.transport.getStatus().metrics.retries)
      .to.equal(1)
  })

  it('replays a lost reply without duplicate execution', async () => {
    const network = new SimNetwork()
    const receiver = makeReceiver(network)
    const sender = makeSender(network)

    network.setSendBehavior(
      'alice.seed->bob.seed',
      ['reply_loss'],
    )

    const out = await ping(sender.transport)

    expect(out.ok).to.equal(true)
    expect(receiver.getHandled()).to.equal(1)
    expect(receiver.transport.getStatus().metrics)
      .to.include({
        duplicateMessages: 1,
        replyReplays: 1,
      })
  })

  it('dedupes duplicate network delivery', async () => {
    const network = new SimNetwork()
    const receiver = makeReceiver(network)
    const sender = makeSender(network)

    network.setSendBehavior(
      'alice.seed->bob.seed',
      ['duplicate'],
    )

    const out = await ping(sender.transport)

    expect(out.ok).to.equal(true)
    expect(receiver.getHandled()).to.equal(1)
    expect(receiver.transport.getStatus().metrics)
      .to.include({
        duplicateMessages: 1,
        replyReplays: 1,
      })
  })

  it('throws a remote error without transport retry', async () => {
    const network = new SimNetwork()
    const receiver = makeReceiver(network, {
      remoteError: true,
    })
    const sender = makeSender(network, {
      sendRetryCount: 3,
    })

    let err = null
    try {
      await ping(sender.transport)
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal('remote rejected')
    expect(err.code).to.equal('E_REMOTE')
    expect(receiver.getHandled()).to.equal(1)
    expect(sender.transport.getStatus().metrics.retries)
      .to.equal(0)
  })

  it('reconnects only after the configured failed-send streak', async () => {
    const network = new SimNetwork()
    makeReceiver(network)
    const sender = makeSender(network, {
      sendRetryCount: 0,
      reconnectAfterSendFailures: 2,
    })

    network.setSendBehavior(
      'alice.seed->bob.seed',
      ['timeout', 'timeout'],
    )

    const first = await ping(sender.transport, 'one')
    expect(first.ok).to.equal(false)
    expect(sender.getReconnects()).to.equal(0)

    const second = await ping(sender.transport, 'two')
    expect(second.ok).to.equal(false)
    await Promise.resolve()

    expect(sender.getReconnects()).to.equal(1)
    expect(sender.transport.getStatus().metrics)
      .to.include({
        sendFailures: 2,
      })
  })
})
