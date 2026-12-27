// test/integration/sync.test.js

const { expect } = require('chai')
const Newk = require('../../lib/newk')
const MemoryFileSystem = require('../fakes/fs/memory-fs')

function text(value) {
  return new TextDecoder().decode(value)
}

describe('Integration: sync service over mem transport', () => {
  let fsA
  let fsB
  let alice
  let bob
  beforeEach(async () => {
    fsA = new MemoryFileSystem()
    fsB = new MemoryFileSystem()
    alice = await Newk.init({ id: 'alice', sync: { fs: fsA } })
    bob = await Newk.init({ id: 'bob', sync: { fs: fsB } })
  })
  afterEach(async () => {
    await alice.stop()
    await bob.stop()
  })
  it('push copies newer local files to the peer', async () => {
    await fsA.write('root.txt', 'from-alice', { mtimeMs: 10 })
    await fsA.write('nested/a.txt', 'nested-alice', { mtimeMs: 20 })
    const out = await alice.sync.push(bob.identity.getAddr(), '.')
    expect(out.map(result => result.path).sort()).to.deep.equal([
      'nested/a.txt',
      'root.txt',
    ])
    expect(text(await fsB.read('root.txt'))).to.equal('from-alice')
    expect(text(await fsB.read('nested/a.txt'))).to.equal('nested-alice')
  })
  it('pull fetches files only on the peer', async () => {
    await fsB.write('remote.txt', 'from-bob', { mtimeMs: 10 })
    const out = await alice.sync.pull(bob.identity.getAddr(), '.')
    expect(out.map(result => result.path)).to.deep.equal(['remote.txt'])
    expect(text(await fsA.read('remote.txt'))).to.equal('from-bob')
  })
  it('sync reconciles both directions', async () => {
    await fsA.write('only-a.txt', 'a', { mtimeMs: 10 })
    await fsB.write('only-b.txt', 'b', { mtimeMs: 10 })
    const out = await alice.sync(bob.identity.getAddr(), '.')
    expect(out.pushed.map(result => result.path)).to.deep.equal(['only-a.txt'])
    expect(out.pulled.map(result => result.path)).to.deep.equal(['only-b.txt'])
    expect(text(await fsB.read('only-a.txt'))).to.equal('a')
    expect(text(await fsA.read('only-b.txt'))).to.equal('b')
  })
  it('manifest request and ping work', async () => {
    await fsB.write('x.txt', 'xx', { mtimeMs: 10 })
    const pong = await alice.sync.ping(bob.identity.getAddr(), {})
    expect(pong.pong).to.equal(true)
    const remote = await alice.send(
      bob.identity.getAddr(),
      'sync/manifest',
      { dir: '.' },
    )
    expect(Object.keys(remote)).to.deep.equal(['x.txt'])
  })
  it('propagates a newer version', async () => {
    await fsA.write('doc.txt', 'v1', { mtimeMs: 10 })
    await alice.sync.push(bob.identity.getAddr(), '.')
    expect(text(await fsB.read('doc.txt'))).to.equal('v1')
    await fsA.write('doc.txt', 'v2-updated', { mtimeMs: 20 })
    const out = await alice.sync.push(bob.identity.getAddr(), '.')
    expect(out.map(result => result.path)).to.deep.equal(['doc.txt'])
    expect(text(await fsB.read('doc.txt'))).to.equal('v2-updated')
  })
})
