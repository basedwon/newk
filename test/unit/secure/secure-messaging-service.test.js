// test/unit/secure/secure-messaging-service.test.js

const { expect } = require('chai')
const Newk = require('../../../lib/newk')
const SecureMessagingService = require(
  '../../../secure'
)
const Store = require('../../../lib/core/store')
const MemStorage = require(
  '../../../lib/storage/mem-storage'
)
const {
  utf8ToBytes,
  bytesToHex,
  hexToBytes,
} = require('../../../lib/bytes')
const crypto = require('../../../lib/secure/crypto')

function key(name) {
  return crypto.hash(
    utf8ToBytes(`${name}-storage-key`),
  )
}

async function makeStore(data = new Map()) {
  return new Store({
    adapter: new MemStorage({
      data,
    }),
  }).init()
}

async function makeApp(
  id,
  opts = {},
) {
  const store = opts.store ||
    await makeStore(
      opts.data || new Map(),
    )
  const app = await Newk.init({
    id,
    store,
  })
  await app.use(
    SecureMessagingService,
    {
      name: 'secure',
      storageKey:
        opts.storageKey || key(id),
      prekeyCount:
        opts.prekeyCount == null
          ? 4
          : opts.prekeyCount,
      ...(opts.secure || {}),
    },
  )
  return app
}

async function stop(...apps) {
  for (const app of apps) {
    if (app)
      await app.stop()
  }
}

describe('secure / messaging service', () => {
  it('attaches as an optional tracked service', async () => {
    const app = await makeApp('secure-service-a')

    expect(app.secure).to.be.a('function')
    expect(app.secure.send).to.be.a('function')
    expect(app.secure.route).to.be.a('function')
    expect(app.hasService('secure')).to.equal(true)

    await stop(app)
  })
  it('works ephemerally without a persistence key', async () => {
    const alice = await Newk.init({
      id: 'secure-ephemeral-a',
    })
    const bob = await Newk.init({
      id: 'secure-ephemeral-b',
    })
    await alice.use(
      SecureMessagingService,
      {
        name: 'secure',
      },
    )
    await bob.use(
      SecureMessagingService,
      {
        name: 'secure',
      },
    )

    bob.secure.route(
      'ephemeral/echo',
      async data => data,
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'ephemeral/echo',
      {
        value: 1,
      },
    )

    expect(out.value).to.equal(1)
    expect(
      alice.secure.status(
        bob.identity.getAddr(),
      ).durable,
    ).to.equal(false)

    await stop(alice, bob)
  })
  it('auto-connects and request/replies over a secure route', async () => {
    const alice = await makeApp('secure-alice-1')
    const bob = await makeApp('secure-bob-1')

    bob.secure.route(
      'chat/echo',
      async data => {
        return {
          text: data.text,
        }
      },
      {
        request: {
          text: 'string',
        },
        response: {
          text: 'string',
        },
      },
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'chat/echo',
      {
        text: 'hello',
      },
    )

    expect(out).to.deep.equal({
      text: 'hello',
    })
    expect(
      alice.secure.has(
        bob.identity.getAddr(),
      ),
    ).to.equal(true)
    expect(
      bob.secure.has(
        alice.identity.getAddr(),
      ),
    ).to.equal(true)

    await stop(alice, bob)
  })
  it('rejects an insecure call to a secure-only route', async () => {
    const alice = await makeApp('secure-alice-2')
    const bob = await makeApp('secure-bob-2')

    bob.secure.route(
      'vault/read',
      async () => ({
        value: 'secret',
      }),
    )

    let err = null
    try {
      await alice.send(
        bob.identity.getAddr(),
        'vault/read',
        {},
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /requires secure session/i,
    )

    await stop(alice, bob)
  })
  it('can securely invoke an ordinary Newk route', async () => {
    const alice = await makeApp('secure-alice-3')
    const bob = await makeApp('secure-bob-3')

    bob.route(
      'plain/echo',
      async data => ({
        value: data.value,
      }),
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'plain/echo',
      {
        value: 7,
      },
    )

    expect(out).to.deep.equal({
      value: 7,
    })

    await stop(alice, bob)
  })
  it('casts through the secure service', async () => {
    const alice = await makeApp('secure-alice-4')
    const bob = await makeApp('secure-bob-4')
    let seen = null

    bob.secure.route(
      'chat/note',
      async data => {
        seen = data.text
        return true
      },
    )

    expect(
      await alice.secure.cast(
        bob.identity.getAddr(),
        'chat/note',
        {
          text: 'private note',
        },
      ),
    ).to.equal(true)
    expect(seen).to.equal('private note')

    await stop(alice, bob)
  })
  it('hides inner action and data from the outer payload', async () => {
    const alice = await makeApp('secure-alice-5')
    const bob = await makeApp('secure-bob-5')
    const sent = []

    bob.secure.route(
      'hidden/action',
      async data => ({
        ok: data.secret === 'classified',
      }),
    )
    await alice.secure.connect(
      bob.identity.getAddr(),
    )

    alice.transport.on(
      'send',
      (to, payload) => {
        sent.push(payload)
      },
    )

    await alice.secure.send(
      bob.identity.getAddr(),
      'hidden/action',
      {
        secret: 'classified',
      },
    )

    const outer = sent[sent.length - 1]
    const json = JSON.stringify(outer)

    expect(outer.action).to.equal(
      'secure/v1/request',
    )
    expect(json).to.not.include(
      'hidden/action',
    )
    expect(json).to.not.include(
      'classified',
    )

    await stop(alice, bob)
  })
  it('passes secure context to the application handler', async () => {
    const alice = await makeApp('secure-alice-6')
    const bob = await makeApp('secure-bob-6')

    bob.secure.route(
      'ctx/read',
      async (data, msg, ctx) => {
        return {
          secure: ctx.secure,
          peer: ctx.securePeer,
          hasSession:
            typeof ctx.secureSessionId ===
            'string',
        }
      },
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'ctx/read',
      {},
    )

    expect(out.secure).to.equal(true)
    expect(out.peer).to.equal(
      alice.identity.getAddr(),
    )
    expect(out.hasSession).to.equal(true)

    await stop(alice, bob)
  })
  it('encrypts remote handler errors and preserves error code', async () => {
    const alice = await makeApp('secure-alice-7')
    const bob = await makeApp('secure-bob-7')
    const peer = bob.identity.getAddr()

    bob.secure.route(
      'secret/fail',
      async () => {
        const err = new Error(
          'classified failure',
        )
        err.code = 'classified_code'
        throw err
      },
    )
    await alice.secure.connect(peer)

    const send =
      alice.transport.send.bind(
        alice.transport,
      )
    let outerReply = null
    alice.transport.send =
      async (to, payload, opts) => {
        const reply = await send(
          to,
          payload,
          opts,
        )
        if (
          payload &&
          payload.action ===
            'secure/v1/request'
        ) {
          outerReply = reply
        }
        return reply
      }

    let err = null
    try {
      await alice.secure.send(
        peer,
        'secret/fail',
        {},
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.equal(
      'classified failure',
    )
    expect(err.code).to.equal(
      'classified_code',
    )
    expect(err.secure).to.equal(true)
    expect(outerReply).to.have.property(
      'message',
    )
    expect(
      JSON.stringify(outerReply),
    ).to.not.include(
      'classified failure',
    )
    expect(
      JSON.stringify(outerReply),
    ).to.not.include(
      'classified_code',
    )

    await stop(alice, bob)
  })
  it('validates caller request schema before encryption/send', async () => {
    const alice = await makeApp('secure-alice-8')
    const bob = await makeApp('secure-bob-8')
    let called = 0

    alice.secure.define(
      'schema/request',
      {
        request: {
          count: 'number',
        },
      },
    )
    bob.secure.route(
      'schema/request',
      async data => {
        called += 1
        return data
      },
    )

    let err = null
    try {
      await alice.secure.send(
        bob.identity.getAddr(),
        'schema/request',
        {
          count: 'wrong',
        },
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /invalid field type/i,
    )
    expect(called).to.equal(0)
    expect(
      alice.secure.has(
        bob.identity.getAddr(),
      ),
    ).to.equal(false)

    await stop(alice, bob)
  })
  it('validates provider request schema before handler execution', async () => {
    const alice = await makeApp('secure-alice-9')
    const bob = await makeApp('secure-bob-9')
    let called = 0

    bob.secure.route(
      'schema/provider-request',
      async data => {
        called += 1
        return data
      },
      {
        request: {
          count: 'number',
        },
      },
    )

    let err = null
    try {
      await alice.secure.send(
        bob.identity.getAddr(),
        'schema/provider-request',
        {
          count: 'wrong',
        },
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.secure).to.equal(true)
    expect(err.message).to.match(
      /invalid field type/i,
    )
    expect(called).to.equal(0)

    await stop(alice, bob)
  })
  it('validates provider response schema before encrypting reply', async () => {
    const alice = await makeApp('secure-alice-10')
    const bob = await makeApp('secure-bob-10')

    bob.secure.route(
      'schema/provider-response',
      async () => ({
        count: 'wrong',
      }),
      {
        response: {
          count: 'number',
        },
      },
    )

    let err = null
    try {
      await alice.secure.send(
        bob.identity.getAddr(),
        'schema/provider-response',
        {},
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.secure).to.equal(true)
    expect(err.message).to.match(
      /invalid field type/i,
    )

    await stop(alice, bob)
  })
  it('validates caller response schema after decryption', async () => {
    const alice = await makeApp('secure-alice-11')
    const bob = await makeApp('secure-bob-11')

    alice.secure.define(
      'schema/caller-response',
      {
        response: {
          count: 'number',
        },
      },
    )
    bob.secure.route(
      'schema/caller-response',
      async () => ({
        count: 'wrong',
      }),
    )

    let err = null
    try {
      await alice.secure.send(
        bob.identity.getAddr(),
        'schema/caller-response',
        {},
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /invalid field type/i,
    )

    await stop(alice, bob)
  })
  it('supports a legacy request-schema object on secure.route', async () => {
    const alice = await makeApp('secure-alice-12')
    const bob = await makeApp('secure-bob-12')

    bob.secure.route(
      'schema/legacy',
      async data => data,
      {
        text: 'string',
      },
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'schema/legacy',
      {
        text: 'ok',
      },
    )
    expect(out.text).to.equal('ok')

    await stop(alice, bob)
  })
  it('does not mistake transport options for a request schema', async () => {
    const alice = await makeApp('secure-alice-13')
    const bob = await makeApp('secure-bob-13')

    bob.secure.route(
      'opts/transport',
      async data => data,
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'opts/transport',
      {
        ok: true,
      },
      {
        transport: {
          sendRetries: 2,
        },
      },
    )

    expect(out.ok).to.equal(true)

    await stop(alice, bob)
  })
  it('rejects internal secure routes as application methods', async () => {
    const app = await makeApp('secure-service-b')

    expect(() => {
      app.secure.define(
        'secure/v1/request',
        {},
      )
    }).to.throw(/reserved/i)

    await stop(app)
  })
  it('rejects a tampered bootstrap acknowledgement safely', async () => {
    const alice = await makeApp('secure-bootstrap-proof-a')
    const bob = await makeApp('secure-bootstrap-proof-b')
    const peer = bob.identity.getAddr()
    const send =
      alice.transport.send.bind(
        alice.transport,
      )
    let tamper = true

    alice.transport.send =
      async (to, payload, opts) => {
        const reply = await send(
          to,
          payload,
          opts,
        )
        if (
          tamper &&
          payload &&
          payload.action ===
            'secure/v1/bootstrap'
        ) {
          tamper = false
          const message = reply.message
          const changed = {
            header: {
              ...message.header,
              sessionId:
                new Uint8Array(
                  message.header.sessionId,
                ),
              dh: new Uint8Array(
                message.header.dh,
              ),
            },
            ciphertext:
              new Uint8Array(
                message.ciphertext,
              ),
          }
          changed.ciphertext[0] ^= 1
          return {
            ...reply,
            message: changed,
          }
        }
        return reply
      }

    let err = null
    try {
      await alice.secure.connect(peer)
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /authentication failed/i,
    )
    expect(alice.secure.has(peer)).to.equal(false)
    expect(
      alice.getService('secure')
        .pending.has(peer),
    ).to.equal(true)

    const connected =
      await alice.secure.connect(peer)
    expect(connected.sessionId).to.be.a('string')
    expect(alice.secure.has(peer)).to.equal(true)

    await stop(alice, bob)
  })
  it('resumes pending bootstrap after initiator restart', async () => {
    const aliceData = new Map()
    let alice = await makeApp(
      'secure-bootstrap-init-restart-a',
      {
        data: aliceData,
      },
    )
    const bob = await makeApp(
      'secure-bootstrap-init-restart-b',
    )
    const peer = bob.identity.getAddr()
    const send =
      alice.transport.send.bind(
        alice.transport,
      )
    let loseReply = true

    alice.transport.send =
      async (to, payload, opts) => {
        const reply = await send(
          to,
          payload,
          opts,
        )
        if (
          loseReply &&
          payload &&
          payload.action ===
            'secure/v1/bootstrap'
        ) {
          loseReply = false
          throw new Error(
            'simulated initiator crash window',
          )
        }
        return reply
      }

    let err = null
    try {
      await alice.secure.connect(peer)
    } catch (cause) {
      err = cause
    }
    expect(err).to.be.an('error')

    const service =
      alice.getService('secure')
    const pending =
      service.pending.get(peer)
    expect(pending).to.be.an('object')
    const expected =
      bytesToHex(pending.sessionId)

    await alice.stop()
    alice = await makeApp(
      'secure-bootstrap-init-restart-a',
      {
        data: aliceData,
      },
    )

    const connected =
      await alice.secure.connect(peer)
    expect(connected.sessionId).to.equal(
      expected,
    )

    bob.secure.route(
      'bootstrap/init-restart/echo',
      async data => data,
    )
    const out = await alice.secure.send(
      peer,
      'bootstrap/init-restart/echo',
      {
        ok: true,
      },
      {
        autoConnect: false,
      },
    )
    expect(out.ok).to.equal(true)

    await stop(alice, bob)
  })
  it('refreshes a pending bootstrap when the verified peer prekey changes',
    async () => {
      const alice = await makeApp('secure-bootstrap-before-a')
      const data = new Map()
      let bob = await makeApp('secure-bootstrap-before-b', { data })
      const peer = bob.identity.getAddr()
      const send = alice.transport.send.bind(alice.transport)
      const attempts = []
      alice.transport.send = async (to, payload, opts) => {
        if (payload?.action === 'secure/v1/bootstrap') {
          attempts.push(payload.data.initial.id)
          if (attempts.length === 1) {
            await bob.stop()
            bob = await makeApp('secure-bootstrap-before-b', { data })
          }
        }
        return send(to, payload, opts)
      }

      try {
        const connected = await alice.secure.connect(peer)
        expect(connected.sessionId).to.be.a('string')
        expect(attempts).to.have.length(2)
        expect(attempts[0]).not.to.equal(attempts[1])
        bob.secure.route('bootstrap/echo', async payload => payload)
        const reply = await alice.secure.send(peer, 'bootstrap/echo', 42)
        expect(reply).to.equal(42)
      } finally {
        await stop(alice, bob)
      }
    })
  it('resumes a pending bootstrap after the responder restarts', async () => {
    const alice = await makeApp(
      'secure-bootstrap-restart-a',
    )
    const bobData = new Map()
    let bob = await makeApp(
      'secure-bootstrap-restart-b',
      {
        data: bobData,
      },
    )
    const peer = bob.identity.getAddr()
    const send =
      alice.transport.send.bind(
        alice.transport,
      )
    let loseReply = true

    alice.transport.send =
      async (to, payload, opts) => {
        const reply = await send(
          to,
          payload,
          opts,
        )
        if (
          loseReply &&
          payload &&
          payload.action ===
            'secure/v1/bootstrap'
        ) {
          loseReply = false
          throw new Error(
            'simulated lost bootstrap reply',
          )
        }
        return reply
      }

    let err = null
    try {
      await alice.secure.connect(peer)
    } catch (cause) {
      err = cause
    }
    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /lost bootstrap reply/i,
    )

    const pending =
      alice.getService('secure')
        .pending.get(peer)
    expect(pending).to.be.an('object')
    const expected =
      bytesToHex(pending.sessionId)

    await bob.stop()
    bob = await makeApp(
      'secure-bootstrap-restart-b',
      {
        data: bobData,
      },
    )

    const connected =
      await alice.secure.connect(peer)
    expect(connected.sessionId).to.equal(
      expected,
    )

    bob.secure.route(
      'bootstrap/restart/echo',
      async data => data,
    )
    const out = await alice.secure.send(
      peer,
      'bootstrap/restart/echo',
      {
        ok: true,
      },
      {
        autoConnect: false,
      },
    )
    expect(out.ok).to.equal(true)

    await stop(alice, bob)
  })
  it('supports concurrent secure request/reply calls', async () => {
    const alice = await makeApp('secure-alice-14')
    const bob = await makeApp('secure-bob-14')
    let aliceSessions = 0
    let bobSessions = 0

    alice.on('secure:session', () => {
      aliceSessions += 1
    })
    bob.on('secure:session', () => {
      bobSessions += 1
    })

    bob.secure.route(
      'parallel/echo',
      async data => {
        await new Promise(resolve => {
          setTimeout(
            resolve,
            data.delay,
          )
        })
        return {
          id: data.id,
        }
      },
    )

    const tasks = []
    for (let i = 0; i < 12; i++) {
      tasks.push(
        alice.secure.send(
          bob.identity.getAddr(),
          'parallel/echo',
          {
            id: i,
            delay:
              (12 - i) % 4,
          },
        ),
      )
    }
    const out = await Promise.all(tasks)

    expect(
      out.map(item => item.id).sort(
        (a, b) => a - b,
      ),
    ).to.deep.equal([
      0, 1, 2, 3, 4, 5,
      6, 7, 8, 9, 10, 11,
    ])
    expect(aliceSessions).to.equal(1)
    expect(bobSessions).to.equal(1)

    await stop(alice, bob)
  })
  it('isolates sessions for multiple peers', async () => {
    const alice = await makeApp('secure-alice-15')
    const bob = await makeApp('secure-bob-15')
    const carol = await makeApp('secure-carol-15')

    bob.secure.route(
      'who',
      async () => ({
        who: 'bob',
      }),
    )
    carol.secure.route(
      'who',
      async () => ({
        who: 'carol',
      }),
    )

    const b = await alice.secure.send(
      bob.identity.getAddr(),
      'who',
      {},
    )
    const c = await alice.secure.send(
      carol.identity.getAddr(),
      'who',
      {},
    )

    expect(b.who).to.equal('bob')
    expect(c.who).to.equal('carol')
    expect(alice.secure.status()).to.have.length(2)

    await stop(alice, bob, carol)
  })
  it('reuses an established session without rebootstrap', async () => {
    const alice = await makeApp('secure-alice-16')
    const bob = await makeApp('secure-bob-16')

    const first = await alice.secure.connect(
      bob.identity.getAddr(),
    )
    const second = await alice.secure.connect(
      bob.identity.getAddr(),
    )

    expect(second.sessionId).to.equal(
      first.sessionId,
    )
    expect(alice.secure.status()).to.have.length(1)

    await stop(alice, bob)
  })
  it('reopens a durable session after Newk restart', async () => {
    const aliceData = new Map()
    const bobData = new Map()
    let alice = await makeApp(
      'secure-alice-17',
      {
        data: aliceData,
      },
    )
    const bob = await makeApp(
      'secure-bob-17',
      {
        data: bobData,
      },
    )

    bob.secure.route(
      'restart/echo',
      async data => data,
    )

    const peer = bob.identity.getAddr()
    const before = await alice.secure.send(
      peer,
      'restart/echo',
      {
        n: 1,
      },
    )
    expect(before.n).to.equal(1)

    await alice.stop()
    alice = await makeApp(
      'secure-alice-17',
      {
        data: aliceData,
      },
    )

    const after = await alice.secure.send(
      peer,
      'restart/echo',
      {
        n: 2,
      },
      {
        autoConnect: false,
      },
    )
    expect(after.n).to.equal(2)

    await stop(alice, bob)
  })
  it('fails reopening durable state with the wrong storage key', async () => {
    const data = new Map()
    let alice = await makeApp(
      'secure-alice-18',
      {
        data,
        storageKey:
          key('correct-key'),
      },
    )
    const bob = await makeApp('secure-bob-18')
    bob.secure.route(
      'restart/value',
      async data => data,
    )
    const peer = bob.identity.getAddr()

    await alice.secure.send(
      peer,
      'restart/value',
      {
        n: 1,
      },
    )
    await alice.stop()

    alice = await makeApp(
      'secure-alice-18',
      {
        data,
        storageKey:
          key('wrong-key'),
      },
    )

    let err = null
    try {
      await alice.secure.send(
        peer,
        'restart/value',
        {
          n: 2,
        },
        {
          autoConnect: false,
        },
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /authentication failed/i,
    )

    await stop(alice, bob)
  })
  it('supports close then lazy durable reopen', async () => {
    const alice = await makeApp('secure-alice-19')
    const bob = await makeApp('secure-bob-19')
    bob.secure.route(
      'close/echo',
      async data => data,
    )
    const peer = bob.identity.getAddr()

    await alice.secure.send(
      peer,
      'close/echo',
      {
        ok: 1,
      },
    )
    await alice.secure.close(peer)

    expect(alice.secure.has(peer)).to.equal(false)

    const out = await alice.secure.send(
      peer,
      'close/echo',
      {
        ok: 2,
      },
      {
        autoConnect: false,
      },
    )
    expect(out.ok).to.equal(2)

    await stop(alice, bob)
  })
  it('forget removes durable state and requires a new bootstrap', async () => {
    const alice = await makeApp('secure-alice-20')
    const bob = await makeApp('secure-bob-20')
    const peer = bob.identity.getAddr()

    bob.secure.route(
      'forget/echo',
      async data => data,
    )
    const first = await alice.secure.connect(peer)

    await alice.secure.forget(peer)
    expect(alice.secure.has(peer)).to.equal(false)

    const second = await alice.secure.connect(peer, {
      force: true,
    })
    expect(second.sessionId).to.not.equal(
      first.sessionId,
    )

    const out = await alice.secure.send(
      peer,
      'forget/echo',
      {
        ok: true,
      },
    )
    expect(out.ok).to.equal(true)

    await stop(alice, bob)
  })
  it('force replacement retires the old durable session', async () => {
    const alice = await makeApp('secure-replace-a')
    const bob = await makeApp('secure-replace-b')
    const peer = bob.identity.getAddr()
    const service =
      alice.getService('secure')

    const first = await alice.secure.connect(peer)
    const firstId =
      hexToBytes(first.sessionId)

    const second = await alice.secure.connect(
      peer,
      {
        force: true,
      },
    )

    expect(second.sessionId).to.not.equal(
      first.sessionId,
    )
    expect(
      await service.stateStore.load(firstId),
    ).to.equal(null)
    expect(
      alice.secure.status(peer).sessionId,
    ).to.equal(second.sessionId)

    await stop(alice, bob)
  })
  it('can disable automatic session establishment', async () => {
    const alice = await makeApp('secure-alice-21')
    const bob = await makeApp('secure-bob-21')

    let err = null
    try {
      await alice.secure.send(
        bob.identity.getAddr(),
        'anything',
        {},
        {
          autoConnect: false,
        },
      )
    } catch (cause) {
      err = cause
    }

    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /no secure session/i,
    )

    await stop(alice, bob)
  })
  it('recovers after a corrupted request burns only sender key', async () => {
    const alice = await makeApp('secure-corrupt-a')
    const bob = await makeApp('secure-corrupt-b')
    const peer = bob.identity.getAddr()

    bob.secure.route(
      'corrupt/echo',
      async data => data,
    )
    await alice.secure.connect(peer)

    const service =
      alice.getService('secure')
    const record =
      service.sessions.get(peer)
    const call = service.encodeCall(
      'request',
      'corrupt/echo',
      {
        value: 1,
      },
    )
    const message = await service.encrypt(
      record,
      call.bytes,
    )
    message.ciphertext =
      new Uint8Array(message.ciphertext)
    message.ciphertext[0] ^= 1

    let err = null
    try {
      await alice.send(
        peer,
        'secure/v1/request',
        {
          message,
        },
      )
    } catch (cause) {
      err = cause
    }
    expect(err).to.be.an('error')
    expect(err.message).to.match(
      /authentication failed/i,
    )

    const recovered =
      await alice.secure.send(
        peer,
        'corrupt/echo',
        {
          value: 2,
        },
      )
    expect(recovered.value).to.equal(2)

    await stop(alice, bob)
  })
  it('merges method and call metadata inside ciphertext', async () => {
    const alice = await makeApp('secure-contract-meta-a')
    const bob = await makeApp('secure-contract-meta-b')
    const action = 'meta/contract'

    alice.secure.define(
      action,
      {
        meta: {
          scope: 'private',
          trace: 'default-trace',
        },
      },
    )
    bob.secure.route(
      action,
      async (data, msg, ctx) => {
        return {
          scope: ctx.meta.scope,
          trace: ctx.meta.trace,
        }
      },
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      action,
      {},
      {
        meta: {
          trace: 'call-trace',
        },
      },
    )

    expect(out).to.deep.equal({
      scope: 'private',
      trace: 'call-trace',
    })

    await stop(alice, bob)
  })
  it('passes encrypted metadata into secure handler context', async () => {
    const alice = await makeApp('secure-meta-a')
    const bob = await makeApp('secure-meta-b')

    bob.secure.route(
      'meta/read',
      async (data, msg, ctx) => {
        return {
          trace: ctx.meta.trace,
        }
      },
    )

    const out = await alice.secure.send(
      bob.identity.getAddr(),
      'meta/read',
      {},
      {
        meta: {
          trace: 'private-trace-id',
        },
      },
    )

    expect(out.trace).to.equal(
      'private-trace-id',
    )

    await stop(alice, bob)
  })
  it('rejects unsupported secure method contract versions', async () => {
    const app = await makeApp('secure-version-a')

    expect(() => {
      app.secure.define(
        'versioned/method',
        {
          version: 2,
        },
      )
    }).to.throw(/unsupported secure method version/i)

    await stop(app)
  })
  it('keeps secure owner secrets out of retained public opts', async () => {
    const app = await makeApp('secure-secret-opts')
    const service = app.getService('secure')

    expect(app.opts).to.not.have.property(
      'secure',
    )
    expect(service.opts).to.not.have.property(
      'storageKey',
    )
    expect(Object.keys(service)).to.not.include(
      'identity',
    )
    expect(Object.keys(service)).to.not.include(
      'newk',
    )
    expect(Object.keys(service)).to.not.include(
      'store',
    )

    await stop(app)
  })
  it('recreates X3DH prekeys after service stop/start', async () => {
    const app = await makeApp('secure-service-restart')
    const service = app.getService('secure')
    const first = service.x3dh

    await service.stop()
    expect(service.x3dh).to.equal(null)

    await service.start()
    expect(service.x3dh).to.not.equal(first)
    expect(app.secure.bundle()).to.have.property(
      'signedPrekey',
    )

    await stop(app)
  })
  it('exposes only non-secret session status', async () => {
    const alice = await makeApp('secure-alice-22')
    const bob = await makeApp('secure-bob-22')

    await alice.secure.connect(
      bob.identity.getAddr(),
    )
    const status = alice.secure.status(
      bob.identity.getAddr(),
    )
    const json = JSON.stringify(status)

    expect(status.durable).to.equal(true)
    expect(status.sessionId).to.be.a('string')
    expect(json).to.not.match(
      /rootKey|chainKey|messageKey|privateKey|storageKey/i,
    )

    await stop(alice, bob)
  })
})
