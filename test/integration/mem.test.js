// test/integration/mem.test.js
const { expect } = require('chai')
const Newk = require('../../lib/newk')
const MemoryFileSystem = require('../fakes/fs/memory-fs')

describe('Integration: mem facade path', () => {
  it('handles two-peer routing and pubsub fanout', async () => {
    const alice = await Newk.init({ id: 'alice' })
    const bob = await Newk.init({ id: 'bob' })
    bob.route('chat/ping', async data => ({ ok: true, from: 'bob', text: data.text }), {
      text: 'string',
    })
    bob.route('chat/topic', async data => ({ ok: true, from: 'bob', text: data.text }), {
      text: 'string',
    })
    const reply = await alice.send(bob.identity.getAddr(), 'chat/ping', { text: 'hello' })
    expect(reply.from).to.equal('bob')
    await alice.subscribe('room:1', { role: 'alice' })
    await bob.subscribe('room:1', { role: 'bob' })
    const out = await alice.publish('room:1', 'chat/topic', { text: 'fanout' }, { awaitReply: true })
    expect(out).to.have.length(1)
    await alice.stop()
    await bob.stop()
  })

  it('attaches optional service namespaces without forcing transport policy into the facade', async () => {
    const app = await Newk.init({ id: 'svc', sync: { fs: new MemoryFileSystem() }, rtc: true })
    expect(app.sync).to.be.a('function')
    expect(app.sync.push).to.be.a('function')
    expect(app.rtc).to.be.a('function')
    expect(app.rtc.list).to.be.a('function')
    expect(app.rtc.list()).to.deep.equal([])
    await app.stop()
  })
})
