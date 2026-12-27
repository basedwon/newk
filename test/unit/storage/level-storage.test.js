// test/unit/storage/level-storage.test.js
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const os = require('os')
const LevelStorage = require('../../../lib/storage/level-storage')

describe('LevelStorage (levelplane-backed)', () => {
  let dir
  let stores
  beforeEach(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'newk-level-'))
    stores = []
  })
  afterEach(async () => {
    for (const s of stores) {
      try { await s.stop() } catch (err) {}
    }
    await fs.promises.rm(dir, { recursive: true, force: true })
  })
  async function open(opts = {}) {
    const s = await new LevelStorage({ dbName: 'db', prefix: dir, ...opts }).init()
    stores.push(s)
    return s
  }

  it('honors explicit lifecycle ownership', async () => {
    const manual = await new LevelStorage({
      dbName: 'manual',
      prefix: dir,
    }).init({
      autoStart: false,
    })
    stores.push(manual)
    expect(manual.started).to.equal(false)

    const automatic = await open()
    expect(automatic.started).to.equal(true)
  })
  it('round-trips CRUD with null-on-miss', async () => {
    const s = await open()
    expect(await s.get('k')).to.equal(null)
    await s.put('k', { v: 1 })
    expect(await s.get('k')).to.deep.equal({ v: 1 })
    expect(await s.del('k')).to.equal(true)
    expect(await s.get('k')).to.equal(null)
  })
  it('isolates sub buckets from the root', async () => {
    const s = await open()
    const users = s.sub('users')
    await users.put('alice', { name: 'Alice' })
    expect(await users.get('alice')).to.deep.equal({ name: 'Alice' })
    expect(await s.get('alice')).to.equal(null)
  })
  it('list returns {key,value} objects and values:false returns keys', async () => {
    const s = await open()
    const b = s.sub('bucket')
    await b.put('a', 1)
    await b.put('c', 3)
    const entries = await b.list()
    expect(entries).to.deep.include({ key: 'a', value: 1 })
    expect(entries).to.deep.include({ key: 'c', value: 3 })
    expect((await b.list({ values: false })).sort()).to.deep.equal(['a', 'c'])
  })
  it('persists across reopen of the same location', async () => {
    const s1 = await open()
    await s1.sub('p').put('theme', 'dark')
    await s1.stop()
    const s2 = await open()
    expect(await s2.sub('p').get('theme')).to.equal('dark')
  })
})
