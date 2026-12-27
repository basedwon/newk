// test/unit/storage/mem-storage.test.js
const { expect } = require('chai')
const MemStorage = require('../../../lib/storage/mem-storage')
const BaseStorage = require('../../../lib/storage/base-storage')

describe('MemStorage', () => {
  it('CRUD with null-on-miss and del returning existed flag', async () => {
    const mem = await new MemStorage().init()
    expect(await mem.get('x')).to.equal(null)
    await mem.put('x', 1)
    expect(await mem.get('x')).to.equal(1)
    expect(await mem.del('x')).to.equal(true)
    expect(await mem.del('x')).to.equal(false)
  })
  it('namespaces keys per bucket and shares the backing map', async () => {
    const root = await new MemStorage({ name: 'root' }).init()
    const a = root.sub('a')
    await a.put('k', 1)
    expect(root.data).to.equal(a.data)
    expect(root.data.has('root:a:k')).to.equal(true)
    expect(await root.get('k')).to.equal(null)
  })
  it('shallow list excludes nested keys, deep includes them', async () => {
    const root = await new MemStorage({ name: 'r' }).init()
    const a = root.sub('a')
    const b = a.sub('b')
    await a.put('x', 1)
    await b.put('y', 2)
    const shallow = await a.list()
    expect(shallow).to.deep.equal([{ key: 'x', value: 1 }])
    const deep = await a.list({ deep: true })
    expect(deep.map(e => e.key).sort()).to.deep.equal(['b:y', 'x'])
  })
  it('list values:false returns keys only', async () => {
    const mem = await new MemStorage({ name: 'n' }).init()
    await mem.put('a', 1)
    await mem.put('b', 2)
    expect((await mem.list({ values: false })).sort()).to.deep.equal(['a', 'b'])
  })
  it('emits put/del/change events', async () => {
    const mem = await new MemStorage().init()
    const seen = []
    mem.on('put', () => seen.push('put'))
    mem.on('change', op => seen.push(`change:${op}`))
    mem.on('del', () => seen.push('del'))
    await mem.put('a', 1)
    await mem.del('a')
    expect(seen).to.deep.equal(['put', 'change:put', 'del', 'change:del'])
  })
})

describe('BaseStorage', () => {
  it('keyOf namespaces by bucket name', () => {
    const root = new BaseStorage()
    expect(root.keyOf('x')).to.equal('x')
    const named = new BaseStorage({ name: 'ns' })
    expect(named.keyOf('x')).to.equal('ns:x')
  })
  it('sub() concatenates names with colons and tracks root', () => {
    const root = new BaseStorage({ name: 'r' })
    const sub = root.sub('a').sub('b')
    expect(sub.name).to.equal('r:a:b')
    expect(sub.root).to.equal(root)
  })
  it('init/start/stop lifecycle emits and flips started', async () => {
    const s = new BaseStorage()
    const seen = []
    s.on('storage:start', () => seen.push('start'))
    s.on('storage:stop', () => seen.push('stop'))
    await s.init()
    expect(s.started).to.equal(true)
    await s.stop()
    expect(s.started).to.equal(false)
    expect(seen).to.deep.equal(['start', 'stop'])
  })
})
