// test/unit/core/store.test.js
const { expect } = require('chai')
const Store = require('../../../lib/core/store')
const MemStorage = require('../../../lib/storage/mem-storage')

describe('Store (deep)', () => {
  it('defaults to MemStorage and supports CRUD + load/save', async () => {
    const store = await new Store().init()
    expect(store.adapter).to.be.instanceOf(MemStorage)
    await store.put('k', { v: 1 })
    expect(await store.get('k')).to.deep.equal({ v: 1 })
    expect(await store.load('missing', 'fallback')).to.equal('fallback')
    expect(await store.save('s', 'val')).to.equal('val')
    expect(await store.get('s')).to.equal('val')
    expect(await store.del('k')).to.equal(true)
    expect(await store.get('k')).to.equal(null)
  })
  it('emits get/put/del/change events', async () => {
    const store = await new Store().init()
    const seen = []
    store.on('put', (k) => seen.push(`put:${k}`))
    store.on('del', (k) => seen.push(`del:${k}`))
    store.on('change', (op) => seen.push(`change:${op}`))
    await store.put('a', 1)
    await store.del('a')
    expect(seen).to.deep.equal(['put:a', 'change:put', 'del:a', 'change:del'])
  })
  it('creates isolated sub buckets sharing the events surface', async () => {
    const store = await new Store().init()
    const prefs = store.sub('prefs')
    expect(prefs).to.be.instanceOf(Store)
    expect(prefs.name).to.equal('prefs')
    await prefs.put('theme', 'dark')
    expect(await prefs.get('theme')).to.equal('dark')
    expect(await store.get('theme')).to.equal(null)
  })
  it('preserves nested adapter scopes on first use', async () => {
    const store = await new Store().init()
    const left = store.sub('left').sub('peer')
    const right = store.sub('right').sub('peer')
    await left.put('id', 'left')
    await right.put('id', 'right')
    expect(await left.get('id')).to.equal('left')
    expect(await right.get('id')).to.equal('right')
    expect(await store.sub('peer').get('id')).to.equal(null)
    expect(await store.sub('left').sub('peer').list()).to.deep.equal([
      { key: 'id', value: 'left' },
    ])
  })
  it('lists bucket keys with values:false', async () => {
    const store = await new Store().init()
    const b = store.sub('b')
    await b.put('x', 1)
    await b.put('y', 2)
    expect((await b.list({ values: false })).sort()).to.deep.equal(['x', 'y'])
  })
  it('start is idempotent and stop flips started', async () => {
    const store = await new Store().init()
    await store.start()
    expect(store.started).to.equal(true)
    await store.stop()
    expect(store.started).to.equal(false)
  })
  it('throws sub() before init', () => {
    const store = new Store()
    expect(() => store.sub('x')).to.throw('Store not initialized')
  })
})
