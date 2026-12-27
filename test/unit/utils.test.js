// test/unit/utils.test.js
const { expect } = require('chai')
const utils = require('../../lib/utils')
const {
  _, Crypto, decode, normalizeAction, sleep, uniq,
  isBrowser, isBrowserHttps, makeDbName, toEnvKey, toArray,
  getAddr, encodePayload, decodePayload, Events,
} = utils

describe('utils', () => {
  describe('Crypto', () => {
    it('hashes strings and buffers deterministically', () => {
      const a = Crypto.hash('hello')
      const b = Crypto.hash(Buffer.from('hello'))
      expect(a).to.equal(b)
      expect(a).to.match(/^[0-9a-f]{64}$/)
      expect(Crypto.hash('hello')).to.equal(a)
      expect(Crypto.hash('world')).to.not.equal(a)
    })
    it('hashes nullish input without throwing', () => {
      expect(Crypto.hash(null)).to.match(/^[0-9a-f]{64}$/)
      expect(Crypto.hash(undefined)).to.equal(Crypto.hash(null))
    })
    it('derives a stable keypair from a text brain', () => {
      const k1 = Crypto.createSignKey('alice secret')
      const k2 = Crypto.createSignKey('alice secret')
      expect(k1.publicKey).to.equal(k2.publicKey)
      expect(k1.privateKey).to.equal(k2.privateKey)
      expect(k1.publicKey).to.not.equal(Crypto.createSignKey('bob').publicKey)
    })
    it('accepts a 64-char hex seed as canonical seed material', () => {
      const hex = 'a'.repeat(64)
      const k1 = Crypto.createSignKey(hex)
      const k2 = Crypto.createSignKey(Buffer.from(hex, 'hex'))
      expect(k1.publicKey).to.equal(k2.publicKey)
    })
  })

  describe('decode', () => {
    it('decodes base64 by default and respects explicit encoding', () => {
      const b64 = Buffer.from('hi').toString('base64')
      expect(
        new TextDecoder().decode(decode(b64)),
      ).to.equal('hi')
      expect(
        new TextDecoder().decode(
          decode('6869', 'hex'),
        ),
      ).to.equal('hi')
      expect(decode(null))
        .to.be.instanceOf(Uint8Array)
        .with.length(0)
    })
  })

  describe('normalizeAction', () => {
    it('normalizes dot, slash, and array forms and trims edges', () => {
      expect(normalizeAction('chat.ping')).to.equal('chat/ping')
      expect(normalizeAction('/chat//ping/')).to.equal('chat/ping')
      expect(normalizeAction(['chat', 'ping'])).to.equal('chat/ping')
      expect(normalizeAction('a.b.c')).to.equal('a/b/c')
    })
  })

  describe('toArray', () => {
    it('wraps scalars, passes arrays, and empties nullish', () => {
      expect(toArray('a')).to.deep.equal(['a'])
      expect(toArray(['a', 'b'])).to.deep.equal(['a', 'b'])
      expect(toArray(null)).to.deep.equal([])
      expect(toArray(undefined)).to.deep.equal([])
    })
  })

  describe('getAddr', () => {
    it('reads addr from objects and passes through strings', () => {
      expect(getAddr('abc')).to.equal('abc')
      expect(getAddr({ addr: 'xyz' })).to.equal('xyz')
      expect(getAddr({})).to.equal(null)
      expect(getAddr(null)).to.equal(null)
    })
  })

  describe('toEnvKey / makeDbName', () => {
    it('returns node env key off-browser and honors explicit override', () => {
      expect(toEnvKey()).to.equal('node:node')
      expect(toEnvKey({ envKey: 'custom' })).to.equal('custom')
    })
    it('builds a db name from name plus env', () => {
      expect(makeDbName({ name: 'store' })).to.equal('store-node:node')
      expect(makeDbName()).to.equal('newk-node:node')
    })
  })

  describe('isBrowser / isBrowserHttps', () => {
    it('reports false under node', () => {
      expect(isBrowser()).to.equal(false)
      expect(isBrowserHttps()).to.equal(false)
    })
  })

  describe('encodePayload / decodePayload', () => {
    it('round-trips through a supplied codec and passes through without one', () => {
      const codec = {
        encode: v => ({ wrapped: v }),
        decode: v => v.wrapped,
      }
      const enc = encodePayload({ a: 1 }, codec)
      expect(enc).to.deep.equal({ wrapped: { a: 1 } })
      expect(decodePayload(enc, codec)).to.deep.equal({ a: 1 })
      expect(encodePayload({ a: 1 }, null)).to.deep.equal({ a: 1 })
      expect(decodePayload({ a: 1 }, null)).to.deep.equal({ a: 1 })
    })
  })

  describe('uniq / sleep', () => {
    it('dedupes arrays', () => {
      expect(uniq([1, 1, 2, 3, 3])).to.deep.equal([1, 2, 3])
    })
    it('sleep resolves', async () => {
      await sleep(1)
      expect(true).to.equal(true)
    })
  })

  describe('Events', () => {
    it('emits and supports off() removal', () => {
      const events = new Events()
      let count = 0
      const fn = () => { count += 1 }
      events.on('tick', fn)
      events.emit('tick')
      events.off('tick', fn)
      events.emit('tick')
      expect(count).to.equal(1)
    })
    it('honors maxListeners option', () => {
      const events = new Events({ maxListeners: 5 })
      expect(events.getMaxListeners()).to.equal(5)
    })
  })
})
