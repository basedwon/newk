// test/integration/level-storage.test.js

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const LevelStorage = require('../../lib/storage/level-storage')
const Store = require('../../lib/core/store')
const Levelplane = require('levelplane')

describe('LevelStorage lifecycle', () => {
  it('shares one DB before startup and reopens existing buckets after stop',
    async () => {
      const prefix = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-level-'))
      const root = new LevelStorage({ prefix })
      const bucket = root.sub('prefs').sub('settings')
      try {
        await bucket.put('theme', 'dark')
        await root.put('theme', 'light')
        await root.stop()
        await root.start()
        assert.equal(await root.get('theme'), 'light')
        assert.equal(await bucket.get('theme'), 'dark')
      } finally {
        try {
          await root.stop()
        } finally {
          await fs.rm(prefix, { recursive: true, force: true })
        }
      }
    })

  it('keeps caller-owned roots open and nested scopes isolated', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-injected-'))
    let root, store
    try {
      for (const reopened of [false, true]) {
        root = await Levelplane.init({ dir, name: 'root' })
        store = await new Store({
          adapter: LevelStorage, db: root.sub('newk'),
        }).init()
        const left = store.sub('left').sub('peer')
        const right = store.sub('right').sub('peer')
        if (!reopened) {
          await left.put('id', 'left')
          await right.put('id', 'right')
        }
        assert.equal(await left.get('id'), 'left')
        assert.equal(await right.get('id'), 'right')
        assert.equal(await store.sub('peer').get('id'), null)
        assert.equal(await root.sub('newk').get('id'), null)
        await store.stop()
        await root.put('caller', 'still open')
        await root.close()
        root = null
      }
    } finally {
      if (store) await store.stop()
      if (root) await root.close()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
