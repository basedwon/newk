// test/unit/nkn/addressed-lifecycle.test.js

const assert = require('node:assert/strict')
const { Events } = require('../../../lib/utils')
const NknTransport = require('../../../lib/transport/nkn-transport')
const Newk = require('../../../lib/newk')

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function tick() {
  return new Promise(resolve => setImmediate(resolve))
}

class Client {
  constructor() {
    this.events = new Events()
    this.ready = false
    this.creates = 0
    this.sent = []
  }
  async init() {}
  async create() {
    this.creates += 1
    await this.createGate
    this.ready = true
  }
  getAddr() {
    return 'test-client'
  }
  getReadyCount() {
    return this.ready ? 1 : 0
  }
  drop() {
    this.ready = false
    this.events.emit('disconnect', {}, this)
  }
  async close() {
    this.ready = false
  }
  async send(addr, bytes) {
    this.sent.push(Buffer.from(bytes))
    if (this.failOnce) {
      this.failOnce = false
      throw new Error('lost response')
    }
    await this.sendGate
    return 'ok'
  }
}

const frame = { action: 'ping', data: 1 }

async function setup() {
  const client = new Client()
  const transport = await new NknTransport({
    client, maxPendingSends: 2, sendRetryDelayMs: 1,
    maxConnectRounds: 1, forever: false,
  }).init()
  return { client, transport }
}

describe('NKN addressed lifecycle', () => {
  it('shares startup and recovery while bounding and detaching waiters',
    async () => {
      const { client, transport } = await setup()
      try {
        const cold = deferred()
        client.createGate = cold.promise
        const starting = transport.start()
        const first = transport.send('peer', frame)
        const second = transport.send('peer', frame)
        await assert.rejects(transport.send('peer', frame), { code: 'nkn_busy' })
        await tick()
        assert.equal(client.creates, 1)
        cold.resolve()
        await Promise.all([starting, first, second])
        const recovery = deferred()
        client.createGate = recovery.promise
        client.drop()
        assert.equal(transport.getStatus().sendable, false)
        for (let i = 0; i < 5; i += 1) {
          const ctrl = new AbortController()
          const cancelled = transport.send('peer', frame, { signal: ctrl.signal })
          await tick()
          ctrl.abort()
          await assert.rejects(cancelled, { name: 'AbortError' })
          await tick()
          assert.equal(transport.getStatus().pendingSends, 0)
          assert.equal(transport.connection.waiters.size, 0)
        }
        const late = transport.send('peer', frame)
        const joining = transport.reconnect('join')
        recovery.resolve()
        await Promise.all([late, joining])
        assert.equal(client.creates, 2)
        assert.equal(client.sent.length, 3)
        assert.equal(transport.getStatus().sendable, true)
      } finally {
        await transport.stop()
      }
    },
  )

  it('snapshots each retry and keeps a cancelled provider slot bounded',
    async () => {
      const { client, transport } = await setup()
      try {
        await transport.start()
        client.failOnce = true
        const payload = { action: 'send', data: { a: 1 } }
        const result = transport.send('peer', payload)
        payload.data.a = 2
        await result
        assert.equal(client.sent.length, 2)
        assert.deepEqual(client.sent[0], client.sent[1])

        const pending = deferred()
        client.sendGate = pending.promise
        const a = new AbortController()
        const b = new AbortController()
        const held = [a, b].map(ctrl => transport.send('peer', frame, {
          signal: ctrl.signal,
        }))
        await tick()
        a.abort()
        b.abort()
        for (const result of held)
          await assert.rejects(result, { name: 'AbortError' })
        assert.equal(transport.getStatus().pendingSends, 2)
        await assert.rejects(transport.send('peer', frame), { code: 'nkn_busy' })
        pending.resolve()
        await tick()
        assert.equal(transport.getStatus().pendingSends, 0)
      } finally {
        await transport.stop()
      }
    },
  )

  it('stops a pending facade start without late revival or a queued send',
    async () => {
      const client = new Client()
      const gate = deferred()
      client.createGate = gate.promise
      const app = await Newk.init({
        client, transport: NknTransport, pubsub: false, autoStart: false,
      })
      const start = app.start()
      assert.equal(app.start(), start)
      await tick()
      const late = app.send('peer', 'ping', 1)
      const assertions = Promise.all([
        assert.rejects(start, { code: 'nkn_stopped' }),
        assert.rejects(late, { code: 'nkn_stopped' }),
      ])
      try {
        await app.stop()
        await assertions
        assert.equal(app.store.started, false)
        assert.equal(app.started, false)
        assert.equal(app.transport.getStatus().state, 'stopped')
        gate.resolve()
        await tick()
        assert.equal(app.started, false)
        assert.equal(app.transport.getStatus().sendable, false)
        assert.equal(client.sent.length, 0)
        await assert.rejects(app.send('peer', 'ping', 1), { code: 'nkn_stopped' })
        await app.start()
        assert.equal(client.creates, 2)
        assert.equal(app.started, true)
      } finally {
        gate.resolve()
        await app.stop()
      }
    },
  )
})
