// test/unit/nkn/addressed-identity.test.js

const assert = require('node:assert/strict')
const NknMessage = require('../../../lib/nkn/message')
const NknTransport = require('../../../lib/transport/nkn-transport')
const Router = require('../../../lib/core/router')
const NknDedupeCache = require('../../../lib/nkn/dedupe-cache')

function frame(src, data, meta = {}) {
  return {
    src,
    dst: 'receiver',
    payload: { action: 'read', data },
    meta: { msgId: 'deliberately-same-id', ...meta },
  }
}

describe('NKN addressed request identity', () => {
  it('assigns distinct IDs to independent sends at a fixed timestamp', () => {
    const opts = { src: 'alice', dst: 'bob', action: 'same', sentAt: 1234 }
    const messages = Array.from({ length: 128 }, () => new NknMessage(opts))
    assert.equal(new Set(messages.map(msg => msg.msgId)).size, 128)
    for (const msg of messages) {
      assert.equal(msg.withAttempt(2).msgId, msg.msgId)
      assert.equal(msg.withAttempt(2).correlationId, msg.correlationId)
    }
  })

  it('isolates peers for pending and completed replies under the same ID',
    async () => {
      const router = new Router()
      const transport = new NknTransport({ router })
      let release
      const gate = new Promise(resolve => { release = resolve })
      const handled = []
      router.route('read', async (data, msg, ctx) => {
        handled.push(ctx.src)
        await gate
        return { onlyFor: ctx.src, data }
      })
      const first = transport.inbound(frame('alice', 1))
      const duplicate = transport.inbound(frame('alice', 1, { attempt: 2 }))
      const second = transport.inbound(frame('bob', 2))
      release()
      assert.deepEqual(await Promise.all([first, duplicate, second]), [
        { onlyFor: 'alice', data: 1 },
        { onlyFor: 'alice', data: 1 },
        { onlyFor: 'bob', data: 2 },
      ])
      assert.deepEqual(handled, ['alice', 'bob'])
      assert.deepEqual(await transport.inbound(frame('bob', 2)), {
        onlyFor: 'bob', data: 2,
      })
    },
  )

  it('enforces current admission before pending and cached replies',
    async () => {
      const router = new Router()
      const allowed = new Set(['alice'])
      const transport = new NknTransport({
        router, authorizeInbound: ({ src }) => allowed.has(src),
      })
      let handle
      let started
      const gate = new Promise(resolve => { handle = resolve })
      const entered = new Promise(resolve => { started = resolve })
      router.route('read', async data => {
        started()
        await gate
        return data
      })
      const first = transport.inbound(frame('alice', 1))
      await entered
      allowed.delete('alice')
      const pending = await transport.inbound(frame('alice', 1))
      assert.equal(pending.__newkError.code, 'nkn_forbidden')
      handle()
      assert.equal((await first).__newkError.code, 'nkn_forbidden')
      const completed = await transport.inbound(frame('alice', 1))
      assert.equal(completed.__newkError.code, 'nkn_forbidden')
      const other = await transport.inbound(frame('bob', 1))
      assert.equal(other.__newkError.code, 'nkn_forbidden')
    },
  )

  it('does not evict in-flight dedupe under expiration or cache pressure',
    async () => {
      const router = new Router()
      let now = 0
      const dedupe = new NknDedupeCache({
        ttlMs: 10, maxEntries: 1, clock: { now: () => now },
      })
      const transport = new NknTransport({ router, dedupe })
      let release
      const gate = new Promise(resolve => { release = resolve })
      let alice = 0
      router.route('read', async (data, msg, ctx) => {
        if (ctx.src === 'alice') {
          alice += 1
          await gate
        }
        return data
      })
      const result = transport.inbound(frame('alice', 1))
      now += 11
      await transport.inbound(frame('bob', 2))
      await transport.inbound(frame('charlie', 3))
      const copy = transport.inbound(frame('alice', 1))
      release()
      assert.deepEqual(await Promise.all([result, copy]), [1, 1])
      assert.equal(alice, 1)
    },
  )

  it('retains execution identity after byte pressure evicts a reply',
    async () => {
      const router = new Router()
      const transport = new NknTransport({ router, dedupeMaxBytes: 8 })
      let count = 0
      router.route('read', async () => {
        count += 1
        return 'response body exceeding the byte budget'
      })
      await transport.inbound(frame('alice', 1))
      const a = await transport.inbound(frame('alice', 1))
      assert.equal(a.__newkError.code, 'nkn_reply_unavailable')
      assert.equal(count, 1)
    },
  )

  it('rejects changed content, correlation and reply mode for a reused ID',
    async () => {
      const router = new Router()
      const transport = new NknTransport({ router })
      let count = 0
      router.route('read', async () => ++count)
      const first = transport.inbound(frame('alice', 1))
      const conflict = await transport.inbound(frame('alice', 2))
      assert.equal(conflict?.__newkError?.code, 'nkn_id_conflict')
      assert.equal(await first, 1)
      const correlation = await transport.inbound(frame('alice', 1, {
        correlationId: 'changed',
      }))
      assert.equal(correlation?.__newkError?.code, 'nkn_id_conflict')
      await transport.inbound({ ...frame('alice', 1), noReply: true })
      assert.equal(transport.getStatus().metrics.conflictingMessages, 3)
      assert.equal(count, 1)
    },
  )
})
