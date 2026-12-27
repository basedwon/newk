// test/consumer/packed.js

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const vm = require('node:vm')
const { webcrypto } = require('node:crypto')

// Run from the external consumer, not from the package or source checkout.
const consumer = createRequire(path.resolve('package.json'))
const packageFile = consumer.resolve('newk/package.json')
const packedRoot = path.dirname(packageFile)
const Newk = consumer('newk')

async function memory(NewkType) {
  const alice = await NewkType.init({ id: 'packed-alice', autoStart: false })
  const bob = await NewkType.init({ id: 'packed-bob' })
  const topic = 'room.packed'
  try {
    assert.equal(alice.transport.connected, false)
    await alice.start()
    bob.route('echo', data => data)
    const address = bob.identity.getAddr()
    const reply = await alice.send(address, 'echo', { text: 'hello' })
    assert.equal(reply.text, 'hello')
    assert.equal(await alice.cast(address, 'echo', 'note'), true)
    await bob.subscribe(topic)
    const replies = await alice.publish(topic, 'echo', 'fanout', {
      awaitReply: true,
    })
    assert.equal(replies[0].result, 'fanout')
    const store = alice.store.sub('prefs')
    await store.put('theme', 'dark')
    assert.equal(await store.get('theme'), 'dark')
  } finally {
    await Promise.all([alice.stop(), bob.stop()])
  }
}

async function inspectBundles(manifest) {
  for (const name of ['dist/newk.js', manifest.unpkg]) {
    const code = await fs.readFile(path.join(packedRoot, name), 'utf8')
    const context = vm.createContext({
      crypto: webcrypto,
      Uint8Array,
      ArrayBuffer,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
    })
    vm.runInContext(code, context, { filename: name, timeout: 5000 })
    await memory(context.Newk)
  }
}

async function secureAndConsensus() {
  const Secure = consumer('newk/secure')
  const Consensus = consumer('newk/consensus')
  const alice = await Newk.init({ id: 'packed-secure-alice' })
  const bob = await Newk.init({ id: 'packed-secure-bob' })
  try {
    await alice.use(Secure, { name: 'secure' })
    await bob.use(Secure, { name: 'secure' })
    bob.secure.route('echo', data => data)
    const peer = bob.identity.getAddr()
    await alice.secure.connect(peer)
    assert.equal(await alice.secure.send(peer, 'echo', 'sealed'), 'sealed')

    await alice.use(Consensus, { name: 'consensus' })
    await alice.consensus.host('packed', {
      membership: [alice.identity.getAddr()],
      stateMachine: {
        async apply (value) {
          return value
        },
      },
    })
    assert.ok(alice.consensus.status('packed').raft)
  } finally {
    await Promise.all([alice.stop(), bob.stop()])
  }
}

async function filesystem() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-consumer-fs-'))
  try {
    const FileSystem = consumer('newk/filesystem/node')
    assert.equal(FileSystem, Newk.NodeFileSystem)
    const fileSystem = new FileSystem({ root: dir })
    const data = Buffer.from('packed filesystem adapter')
    await fileSystem.write('probe.bin', data)
    assert.equal(Buffer.from(await fileSystem.read('probe.bin')).toString(),
      data.toString())
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function persistence() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-packed-level-'))
  const LevelStorage = consumer('newk/storage/levelplane')
  let app
  try {
    const options = { id: 'packed-persistent', adapter: LevelStorage, prefix: dir }
    app = await Newk.init(options)
    await app.store.sub('prefs').put('theme', 'dark')
    await app.stop()
    app = await Newk.init(options)
    assert.equal(await app.store.sub('prefs').get('theme'), 'dark')
  } finally {
    if (app) await app.stop()
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function main() {
  const manifest = consumer('newk/package.json')
  assert.equal(manifest.name, 'newk')
  assert.equal(packedRoot, path.resolve('node_modules/newk'))
  assert.equal(Newk, consumer('newk/node'))
  await memory(Newk)
  await memory(consumer('newk/browser'))

  for (const name of ['sync', 'secure', 'group', 'consensus', 'filesystem'])
    assert.equal(typeof consumer(`newk/${name}`), 'function', name)
  const { NknNativeNodeMultiClient } = consumer('newk/nkn/native')
  assert.equal(typeof NknNativeNodeMultiClient, 'function')
  assert.equal(typeof consumer('newk/transfer').TransferRouter, 'function')
  assert.equal(typeof consumer('newk/webtorrent').createNodeWebTorrent,
    'function')
  for (const name of ['forge-config', 'nkn-sdk', 'ts-mls', 'webtorrent']) {
    assert.throws(() => consumer.resolve(name), { code: 'MODULE_NOT_FOUND' })
  }

  await filesystem()
  if (process.env.NEWK_TEST_LEVELPLANE) await persistence()
  else {
    assert.throws(() => consumer.resolve('levelplane'),
      { code: 'MODULE_NOT_FOUND' })
    const LevelStorage = consumer('newk/storage/levelplane')
    await assert.rejects(new LevelStorage().start(), /Install levelplane/)
  }
  await secureAndConsensus()
  await inspectBundles(manifest)
  console.log(`[packed-consumer] ${manifest.version} OK on ${process.version}`)
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
