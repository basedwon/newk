// test/consumer/addressed.cjs

const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')

const consumer = createRequire(path.resolve('package.json'))
const Newk = consumer('newk')
const root = path.dirname(consumer.resolve('newk/package.json'))
const { addressedPeer } = require(path.join(root, 'examples/addressed.js'))
const nacl = createRequire(path.join(root, 'package.json'))('tweetnacl')
const peers = new Map()
const faults = new Map()
const wires = []

class InertClient {
  constructor(opts) {
    const seed = Buffer.from(opts.seed, 'hex')
    const key = nacl.sign.keyPair.fromSeed(seed).publicKey
    this.addr = Buffer.from(key).toString('hex')
    this.isReady = true
    this.handlers = {}
    this.ws = new EventTarget()
    this.ws.readyState = 1
    if (peers.has(this.addr)) throw new Error('Overlapping client custody')
    peers.set(this.addr, this)
  }
  onConnect(fn) {
    queueMicrotask(() => fn({}))
  }
  onMessage(fn) {
    this.handlers.receive = fn
  }
  async send(addr, wire, opts) {
    assert.equal(opts.encrypt, true)
    const recipient = peers.get(addr)
    if (!recipient?.isReady) throw new Error('offline')
    const steps = faults.get(this.addr) || []
    const step = steps.shift()
    const raw = {
      src: this.addr, payload: wire, noReply: opts.noReply, isEncrypted: true,
    }
    wires.push({ step, rawBytes: Buffer.from(wire) })
    const answer = await recipient.handlers.receive(raw)
    if (step === 'duplicate') {
      const replay = await recipient.handlers.receive(raw)
      assert.deepEqual(answer, replay)
    }
    if (step === 'no-ack') throw new Error('response lost')
    if (step === 'not-proved') return Newk.codec.encode({ forged: true })
    return answer
  }
  drop() {
    this.isReady = false
    this.ws.readyState = 3
    this.ws.dispatchEvent(new Event('close'))
  }
  async close() {
    this.drop()
    assert.equal(peers.get(this.addr), this)
    peers.delete(this.addr)
  }
}

async function endpoint(seedByte, admitted) {
  return addressedPeer({
    // Deterministic fixture seeds are not suitable for deployment.
    seed: seedByte.repeat(32), admit: src => admitted.has(src),
    runtime: {
      ClientType: InertClient, MultiClientType: InertClient,
      numSubClients: 1, maxSubClients: 1, sendRetryDelayMs: 1,
      reconnectAfterSendFailures: 0, forever: false, maxConnectRounds: 1,
      maxFrameBytes: 2048,
    },
  })
}

async function main() {
  const admitted = new Set()
  const a = await endpoint('10', new Set())
  const b = await endpoint('20', admitted)
  const c = await endpoint('30', new Set())
  const addr = app => app.identity.getAddr()
  // Simulates locator exchange through a private invitation, not NKN pubsub.
  const directory = new Map([['invitation-b', addr(b)]])
  const remote = directory.get('invitation-b')
  const seen = []
  const notices = []
  const dispose = b.route('probe', async (data, msg, ctx) => {
    assert.equal(Object.hasOwn(msg, 'replyProof'), false)
    seen.push([ctx.src, ctx.meta.msgId])
    return { peer: ctx.src, data }
  })
  const releaseNote = b.route('note', data => { notices.push(data) })
  try {
    await Promise.all([a.start(), b.start(), c.start()])
    assert.equal(a.transport.isReady(), true)
    assert.notEqual(a.store, b.store)
    assert.equal(a.pubsub, null)
    admitted.add(addr(a))
    await assert.rejects(c.send(remote, 'probe', 2), { code: 'nkn_forbidden' })
    admitted.add(addr(c))

    const shared = { msgId: 'demo-shared-id' }
    const replies = await Promise.all([
      a.send(remote, 'probe', 1, shared), c.send(remote, 'probe', 2, shared),
      a.send(remote, 'probe', 3), a.send(remote, 'probe', 4),
    ])
    assert.deepEqual(replies.map(x => x.data), [1, 2, 3, 4])
    assert.equal(replies[1].peer, addr(c))
    assert.notEqual(seen[2][1], seen[3][1])
    assert.equal(seen.length, 4)
    await assert.rejects(a.send(remote, 'probe', 999, shared), {
      code: 'nkn_id_conflict',
    })

    faults.set(addr(a), ['no-ack', 'duplicate'])
    const data = { label: 'binary', bytes: Uint8Array.of(4, 5, 6) }
    const reply = await a.send(remote, 'probe', data, { msgId: 'demo-lost' })
    assert.deepEqual(Array.from(new Uint8Array(reply.data.bytes)), [4, 5, 6])
    assert.equal(seen.length, 5)
    assert.deepEqual(wires.at(-2).rawBytes, wires.at(-1).rawBytes)

    await a.cast(remote, 'note', 'fire and forget')
    assert.deepEqual(notices, ['fire and forget'])
    await assert.rejects(a.send(remote, 'probe', new Uint8Array(4096)), {
      code: 'nkn_too_large',
    })
    faults.set(addr(a), ['not-proved', 'not-proved'])
    await assert.rejects(a.send(remote, 'probe', 'verify reply'), {
      code: 'nkn_invalid_reply',
    })

    peers.get(addr(a)).drop()
    assert.equal(a.transport.isReady(), false)
    const seenReplies = await Promise.all([
      a.send(remote, 'probe', 'recovered'), a.transport.reconnect('join'),
    ])
    assert.equal(seenReplies[0].data, 'recovered')
    assert.equal(a.transport.isReady(), true)
    admitted.delete(addr(a))
    await assert.rejects(a.send(remote, 'probe', 1, shared), {
      code: 'nkn_forbidden',
    })
    assert.equal((await c.send(remote, 'probe', 2, shared)).data, 2)
    assert.equal(b.transport.getStatus().metrics.replyReplays >= 2, true)
  } finally {
    dispose()
    releaseNote()
    await Promise.all([a.stop(), b.stop(), c.stop()])
    assert.equal(peers.size, 0)
  }
  console.log('[packed addressed] 3 endpoints, private discovery, faults, revoke')
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
