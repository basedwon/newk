// examples/dbed-storage.js

const Newk = require('newk')
const Dbed = require('dbed')
const Levelplane = require('levelplane')

// Example adapter for JSON-valued records in one caller-owned DBed KV store.
class DbedStorage {
  constructor(kv, prefix = 'newk/') {
    this.kv = kv
    this.prefix = prefix
  }
  sub(name) {
    return new DbedStorage(this.kv,
      this.prefix + encodeURIComponent(name) + '/')
  }
  key(key) {
    return this.prefix + encodeURIComponent(String(key))
  }
  async get(key) {
    return this.kv.get(this.key(key))
  }
  async put(key, value) {
    await this.kv.set(this.key(key), value)
    return value
  }
  async del(key) {
    await this.kv.del(this.key(key))
    return true
  }
  async list({ deep = false, values = true } = {}) {
    const rows = await this.kv.entries({ prefix: this.prefix })
    const entries = rows.map(([key, value]) => ({
      key: key.slice(this.prefix.length), value,
    })).filter(row => deep || !row.key.includes('/')).map(row => ({
      key: row.key.split('/').map(decodeURIComponent).join(':'),
      value: row.value,
    }))
    return values ? entries : entries.map(row => row.key)
  }
}

async function main() {
  const root = await Levelplane.init({ dir: '.data', name: 'dbed-demo' })
  let db, app
  try {
    db = await Dbed.open({
      adapter: { type: 'levelplane', db: root.sub('app') },
      schema: {
        version: 1,
        namespaces: { app: { stores: { peers: { type: 'kv' } } } },
      },
    })
    app = await Newk.init({
      id: 'local-demo',
      adapter: new DbedStorage(db.namespace('app').kv('peers')),
    })
    const peers = app.store.sub('app').sub('peers')
    const previous = await peers.get('fictional-peer')
    await peers.put('fictional-peer', {
      label: 'Example peer',
      preferredRoute: 'memory',
      observations: (previous?.observations || 0) + 1,
    })
    console.log(await peers.list())
  } finally {
    if (app) await app.stop()
    if (db) await db.close()
    await root.close()
  }
}

module.exports = DbedStorage
if (require.main === module) main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
