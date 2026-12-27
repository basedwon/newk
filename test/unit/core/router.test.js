// test/unit/core/router.test.js
const { expect } = require('chai')
const Router = require('../../../lib/core/router')

describe('Router (deep)', () => {
  it('registers via object form and returns an unroute disposer', () => {
    const router = new Router()
    const dispose = router.route('a/b', { fn: async () => 1, schema: { x: 'number' } })
    expect(router.has('a/b')).to.equal(true)
    expect(router.get('a/b').schema).to.deep.equal({ x: 'number' })
    dispose()
    expect(router.has('a/b')).to.equal(false)
  })
  it('normalizes actions on register/get', () => {
    const router = new Router()
    router.route('chat.ping', async () => true)
    expect(router.has('chat/ping')).to.equal(true)
    expect(router.get('chat.ping')).to.be.an('object')
  })

  describe('schema validation', () => {
    function r() {
      const router = new Router()
      return router
    }
    it('enforces required string-typed fields', () => {
      const router = r()
      router.route('x', async () => true, { name: 'string', age: 'number' })
      expect(() => router.encode('x', { name: 'a', age: 1 })).to.not.throw()
      expect(() => router.encode('x', { name: 'a' })).to.throw('Missing required field: age')
      expect(() => router.encode('x', { name: 1, age: 1 })).to.throw('Invalid field type for name')
    })
    it('treats trailing ? as optional', () => {
      const router = r()
      router.route('x', async () => true, { note: 'string?' })
      expect(() => router.encode('x', {})).to.not.throw()
      expect(() => router.encode('x', { note: 5 })).to.throw('Invalid field type for note')
    })
    it('supports object rules with required/type/validate', () => {
      const router = r()
      router.route('x', async () => true, {
        n: { type: 'number', required: true, validate: v => v > 0 || 'must be positive' },
      })
      expect(() => router.encode('x', { n: 3 })).to.not.throw()
      expect(() => router.encode('x', {})).to.throw('Missing required field: n')
      expect(() => router.encode('x', { n: -1 })).to.throw('must be positive')
    })
    it('supports function field rules returning false or a message', () => {
      const router = r()
      router.route('x', async () => true, {
        v: val => (val === 'ok' ? true : 'bad v'),
      })
      expect(() => router.encode('x', { v: 'ok' })).to.not.throw()
      expect(() => router.encode('x', { v: 'no' })).to.throw('bad v')
    })
    it('supports a whole-data function schema', () => {
      const router = r()
      router.route('x', async () => true, data => (data && data.ok === true) || 'nope')
      expect(() => router.encode('x', { ok: true })).to.not.throw()
      expect(() => router.encode('x', { ok: false })).to.throw('nope')
    })
    it('checkType covers array/object/null/buffer/primitives', () => {
      const router = r()
      expect(router.checkType([], 'array')).to.equal(true)
      expect(router.checkType({}, 'object')).to.equal(true)
      expect(router.checkType([], 'object')).to.equal(false)
      expect(router.checkType(null, 'null')).to.equal(true)
      expect(router.checkType(Buffer.from('x'), 'buffer')).to.equal(true)
      expect(router.checkType('s', 'string')).to.equal(true)
      expect(router.checkType(true, 'boolean')).to.equal(true)
    })
  })

  describe('envelope encode/decode', () => {
    it('encodes action/data/meta and decodes back', () => {
      const router = new Router()
      const env = router.encode('a/b', { x: 1 }, { meta: { trace: 't1' } })
      expect(env.action).to.equal('a/b')
      expect(env.meta.trace).to.equal('t1')
      expect(router.decode(env).data.x).to.equal(1)
    })
    it('uses an injected encoder for encode/decode', () => {
      const encoder = {
        encode: body => ({ wrapped: body }),
        decode: payload => payload.wrapped,
      }
      const router = new Router({ encoder })
      const env = router.encode('a/b', { x: 2 })
      expect(env.wrapped.action).to.equal('a/b')
      expect(router.decode(env).data.x).to.equal(2)
    })
    it('rejects malformed envelopes on decode', () => {
      const router = new Router()
      expect(() => router.decode({})).to.throw('Invalid message action')
      expect(() => router.decode(null)).to.throw('Invalid message envelope')
    })
  })

  describe('handleMessage', () => {
    it('dispatches to the handler and emits message + route events', async () => {
      const router = new Router()
      const seen = []
      router.on('message', body => seen.push(['message', body.action]))
      router.on('route', (action, data, result) => seen.push(['route', action, result.ok]))
      router.route('chat/ping', async data => ({ ok: true, text: data.text }))
      const result = await router.handleMessage({ payload: { action: 'chat/ping', data: { text: 'hi' } } })
      expect(result).to.deep.equal({ ok: true, text: 'hi' })
      expect(seen).to.deep.equal([['message', 'chat/ping'], ['route', 'chat/ping', true]])
    })
    it('throws when no route is registered', async () => {
      const router = new Router()
      let err = null
      try { await router.handleMessage({ payload: { action: 'missing', data: {} } }) } catch (e) { err = e }
      expect(err).to.be.an('error')
      expect(err.message).to.equal('No route for missing')
    })
    it('re-validates schema at handle time', async () => {
      const router = new Router()
      router.route('x', async () => ({ ok: true }), { text: 'string' })
      let err = null
      try { await router.handleMessage({ payload: { action: 'x', data: { text: 9 } } }) } catch (e) { err = e }
      expect(err.message).to.match(/Invalid field type for text/)
    })
    it('accepts a bare envelope without a payload wrapper', async () => {
      const router = new Router()
      router.route('x', async () => 42)
      const out = await router.handleMessage({ action: 'x', data: {} })
      expect(out).to.equal(42)
    })
  })
})
