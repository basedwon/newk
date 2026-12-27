// test/consumer/storage.cjs

const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const consumer = createRequire(path.resolve('package.json'))
const Newk = consumer('newk')
const root = path.dirname(consumer.resolve('newk/package.json'))
const Connector = require(path.join(root, 'lib/nkn/connector'))
const Pubsub = require(path.join(root, 'lib/nkn/pubsub'))
const Transfer = require(path.join(root, 'lib/transfer/persistence'))
const rpc = 'https://fictional.invalid:443'
const clock = { now: () => 123456 }

async function exercise(app, reopen) {
  const store = app.store
  const peer = store.sub('app').sub('peers')
  const other = store.sub('other').sub('peers')
  const connector = new Connector({ store, clock })
  const pubsub = new Pubsub({ store, clock })
  const transfer = new Transfer({
    storage: store.sub('app').sub('resume'),
  })
  if (!reopen) {
    await peer.put('peer-1', { preference: 'memory' })
    await other.put('peer-1', { preference: 'session' })
    await connector.rememberNode({ rpcAddr: rpc, addr: 'fictional-node' })
    await connector.saveConnectProfile({ rpcServerAddr: rpc, numSubClients: 3 })
    await pubsub.rememberTopic('fictional.topic', { duration: 10 })
    await transfer.begin('fictional-content', { length: 42 })
  }
  await connector.loadBootstrap()
  assert.equal(connector.profile.rpcServerAddr, rpc)
  assert.equal(connector.profile.numSubClients, 3)
  assert.equal(connector.getNodes()[0].rpcAddr, rpc)
  assert.equal((await pubsub.getTopicStore().get('fictional.topic')).duration, 10)
  assert.equal((await transfer.load('fictional-content')).length, 42)
  assert.deepEqual(await peer.list(), [
    { key: 'peer-1', value: { preference: 'memory' } },
  ])
  assert.equal((await other.get('peer-1')).preference, 'session')
  assert.equal(await store.sub('peers').get('peer-1'), null)
}

async function persistent(dir, dbed) {
  const Levelplane = consumer('levelplane')
  const LevelStorage = consumer('newk/storage/levelplane')
  const Dbed = dbed && consumer('dbed')
  const DbedStorage = dbed && require(path.join(root, 'examples/dbed-storage.js'))
  for (const reopen of [false, true]) {
    const storage = await Levelplane.init({ dir, name: dbed ? 'dbed' : 'level' })
    let app, db
    try {
      if (dbed) db = await Dbed.open({
        adapter: { type: 'levelplane', db: storage.sub('dbed-app') },
        schema: { version: 1, namespaces: {
          app: { stores: { peers: { type: 'kv' } } },
        } },
      })
      const adapter = dbed
        ? new DbedStorage(db.namespace('app').kv('peers'))
        : new LevelStorage({ db: storage.sub('newk') })
      app = await Newk.init({ id: 'local-fixture', adapter })
      await exercise(app, reopen)
      await app.stop()
      app = null
      if (db) {
        assert.ok(await db.namespace('app').kv('peers').get(
          'newk/app/peers/peer-1'))
      }
      await storage.put('caller', 'open')
      assert.equal(await storage.get('caller'), 'open')
    } finally {
      if (app) await app.stop()
      if (db) await db.close()
      await storage.close()
    }
  }
}

async function main() {
  const app = await Newk.init({ id: 'local-memory-fixture' })
  try { await exercise(app, false) } finally { await app.stop() }
  const fresh = await Newk.init({ id: 'local-memory-fresh' })
  try {
    assert.equal(await fresh.store.sub('app').sub('peers').get('peer-1'), null)
  } finally { await fresh.stop() }
  console.log('Memory operational state and independent scopes passed')
  if (process.argv.includes('--persistent')) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-packed-stores-'))
    try {
      await persistent(dir, false)
      console.log('Caller Levelplane reopened NKN, transfer and peer records')
      await persistent(dir, true)
      console.log('Caller DBed reopened NKN, transfer and peer records')
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
