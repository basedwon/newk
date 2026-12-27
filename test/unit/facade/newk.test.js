// test/unit/facade/newk.test.js

const assert = require('assert').strict
const { EventEmitter } = require('events')
const { expect } = require('chai')
const Newk = require('../../../lib/newk')
const MemoryFileSystem = require('../../fakes/fs/memory-fs')

describe('Newk facade', () => {
  it('composes identity/store/router/transport/pubsub in mem mode', async () => {
    const app = await Newk.init({ id: 'alice' })
    expect(app.identity.getAddr()).to.match(/^alice\./)
    expect(app.store).to.be.an('object')
    expect(app.router).to.be.an('object')
    expect(app.transport).to.be.an('object')
    expect(app.pubsub).to.be.an('object')
    expect(app.started).to.equal(true)
    await app.stop()
  })
  it('does not autoStart when autoStart:false', async () => {
    const app = await Newk.init({ id: 'a', autoStart: false })
    expect(app.started).to.equal(false)
    expect(app.store.started).to.equal(false)
    expect(app.store.adapter.started).to.equal(false)
    expect(app.transport.connected).to.equal(false)
    expect(app.pubsub.started).to.equal(false)
    await app.start()
    expect(app.started).to.equal(true)
    await app.stop()
  })
  it('can disable pubsub with pubsub:false', async () => {
    const app = await Newk.init({ id: 'a', pubsub: false })
    expect(app.pubsub).to.equal(null)
    let err = null
    try { await app.subscribe('room') } catch (e) { err = e }
    expect(err.message).to.match(/Pubsub not ready/)
    await app.stop()
  })
  it('routes, sends and casts between two peers', async () => {
    const alice = await Newk.init({ id: 'alice' })
    const bob = await Newk.init({ id: 'bob' })
    let casted = null
    bob.route('chat/ping', async d => ({ ok: true, text: d.text }), { text: 'string' })
    bob.route('chat/note', async d => { casted = d.text })
    const out = await alice.send(bob.identity.getAddr(), 'chat/ping', { text: 'hi' })
    expect(out.ok).to.equal(true)
    await alice.cast(bob.identity.getAddr(), 'chat/note', { text: 'yo' })
    expect(casted).to.equal('yo')
    await alice.stop(); await bob.stop()
  })
  it('unroute removes a handler', async () => {
    const app = await Newk.init({ id: 'a' })
    app.route('x/y', async () => true)
    expect(app.router.has('x/y')).to.equal(true)
    app.unroute('x/y')
    expect(app.router.has('x/y')).to.equal(false)
    await app.stop()
  })
  it('releases only the route owned by its disposer', async () => {
    const app = await Newk.init({ autoStart: false })
    const older = app.route('x/y', () => 'old')
    const newer = app.route('x/y', () => 'new')
    older()
    expect(app.router.has('x/y')).to.equal(true)
    newer()
    expect(app.router.has('x/y')).to.equal(false)
    await app.stop()
  })
  it('emits start/stop lifecycle and stop is safely idempotent', async () => {
    const app = await Newk.init({ id: 'a', autoStart: false })
    const seen = []
    app.on('start', () => seen.push('start'))
    app.on('stop', () => seen.push('stop'))
    await app.start()
    expect(app.started).to.equal(true)
    await app.stop()
    expect(app.started).to.equal(false)
    const before = seen.length
    await app.stop()
    expect(app.started).to.equal(false)
    expect(seen.length).to.equal(before)
    expect(seen).to.deep.equal([
      'start',
      'stop',
    ])
  })
  it('attaches sync + rtc service namespaces and tracks them', async () => {
    const app = await Newk.init({ id: 'a', sync: { fs: new MemoryFileSystem() }, rtc: true })
    expect(app.sync).to.be.a('function')
    expect(app.sync.push).to.be.a('function')
    expect(app.rtc).to.be.a('function')
    expect(app.rtc.send).to.be.a('function')
    expect(app.hasService('sync')).to.equal(true)
    expect(app.getService('rtc')).to.be.an('object')
    await app.stop()
  })
  it('destroys every RTC peer and rebinds signaling after restart', async () => {
    const destroyed = []
    class Peer extends EventEmitter {
      destroy() {
        destroyed.push(this)
      }
    }
    const app = await Newk.init({ id: 'rtc-lifecycle', rtc: { Peer } })
    try {
      await app.rtc('a')
      await app.rtc('b')
      const instances = ['a', 'b'].map(peer => app.rtc.get(peer).instance)

      await app.stop()
      expect(destroyed).to.deep.equal(instances)
      expect(app.rtc.list()).to.deep.equal([])
      expect(app.router.has('rtc/signal')).to.equal(false)

      await app.start()
      expect(app.router.has('rtc/signal')).to.equal(true)
    } finally {
      await app.stop()
    }
  })
  it('stops transport and storage even when a service stop fails', async () => {
    const app = await Newk.init({ id: 'stop-fault' })
    const error = new Error('service stop failed')
    await app.use({
      stop () {
        throw error
      },
    }, { name: 'broken' })

    await assert.rejects(app.stop(), err => err === error)
    expect(app.started).to.equal(false)
    expect(app.pubsub.started).to.equal(false)
    expect(app.transport.connected).to.equal(false)
    expect(app.store.started).to.equal(false)
  })
  it('accepts webrtc as an alias for rtc', async () => {
    const app = await Newk.init({ id: 'a', webrtc: true })
    expect(app.rtc).to.be.a('function')
    await app.stop()
  })
  it('preserves a supplied sovereign identity object', async () => {
    const identity = {
      id: 'owned',
      seed: 'owned-seed',
      getAddr() {
        return 'owned.address'
      },
      async init() {
        throw new Error('supplied identity must not reinitialize')
      },
    }
    const app = await Newk.init({
      identity,
      autoStart: false,
    })
    expect(app.identity).to.equal(identity)
    expect(app.identity.getAddr()).to.equal('owned.address')
  })
  it('use() registers an arbitrary plugin and binds its methods', async () => {
    const app = await Newk.init({ id: 'a' })
    class Counter {
      constructor() { this.n = 0 }
      get methods() { return ['bump'] }
      bump() { this.n += 1; return this.n }
    }
    await app.use(Counter, { name: 'counter' })
    expect(app.hasService('counter')).to.equal(true)
    expect(app.bump()).to.equal(1)
    expect(app.bump()).to.equal(2)
    await app.stop()
  })
  it('starts a plugin installed after the facade is already running', async () => {
    const app = await Newk.init({
      id: 'plugin-lifecycle',
    })
    const seen = []

    class LifecyclePlugin {
      async init() {
        seen.push('init')
        return this
      }
      async start() {
        seen.push('start')
        return this
      }
      async stop() {
        seen.push('stop')
        return this
      }
    }

    await app.use(
      LifecyclePlugin,
      {
        name: 'lifecycle',
      },
    )

    expect(seen).to.deep.equal([
      'init',
      'start',
    ])

    await app.stop()
    expect(seen).to.deep.equal([
      'init',
      'start',
      'stop',
    ])
  })
  it('normalizes transport envelopes at the facade seam', async () => {
    const transport = {
      async init() {
        return this
      },
      async start() {
        return this
      },
      async stop() {
        return this
      },
      async send() {
        return {
          ok: true,
          data: {
            pong: true,
          },
          meta: {
            msgId: 'normalized-send',
          },
        }
      },
      async cast() {
        return {
          ok: true,
          data: null,
          meta: {
            msgId: 'normalized-cast',
          },
        }
      },
    }
    const app = await Newk.init({
      autoStart: false,
      pubsub: false,
      transport,
    })

    expect(
      await app.send(
        'peer',
        'ping',
        {},
      ),
    ).to.deep.equal({
      pong: true,
    })
    expect(
      await app.cast(
        'peer',
        'ping',
        {},
      ),
    ).to.equal(true)
  })
  it('normalizes reply-producing publish results', async () => {
    const app = await Newk.init({
      autoStart: false,
      pubsub: false,
    })
    app.pubsub = {
      async publish() {
        return [{
          addr: 'peer',
          result: {
            ok: true,
            data: {
              pong: true,
            },
            meta: {
              msgId: 'normalized-publish',
            },
          },
        }]
      },
    }

    const out = await app.publish(
      'topic',
      'ping',
      {},
      {
        awaitReply: true,
      },
    )
    expect(out).to.deep.equal([{
      addr: 'peer',
      result: {
        pong: true,
      },
    }])
  })
  it('throws send/publish before transport/pubsub ready', async () => {
    const app = new Newk({ id: 'a' })
    let sendErr = null
    try { await app.send('x', 'a', {}) } catch (e) { sendErr = e }
    expect(sendErr.message).to.match(/Transport not ready/)
  })
})
