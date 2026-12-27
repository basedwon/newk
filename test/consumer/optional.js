// test/consumer/optional.js

const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')

const consumer = createRequire(path.resolve('package.json'))
const Newk = consumer('newk')
const Group = consumer('newk/group')

async function main() {
  assert.equal(typeof consumer('nkn-sdk').MultiClient, 'function')
  const app = await Newk.init({ id: 'packed-group' })
  try {
    await app.use(Group, { name: 'group' })
    const group = await app.group.create()
    assert.ok(group.groupId)
  } finally {
    await app.stop()
  }

  const { createNodeWebTorrent } = consumer('newk/webtorrent')
  const torrent = await createNodeWebTorrent({
    clientOpts: {
      tracker: false,
      dht: false,
      lsd: false,
      utPex: false,
      natUpnp: false,
      natPmp: false,
      utp: false,
    },
  })
  try {
    await torrent.start()
    assert.match(torrent.peerAddress(), /^127\.0\.0\.1:\d+$/)
  } finally {
    await torrent.stop()
  }
  console.log(`[packed-optional] SDK import, MLS, private WT on ${process.version}`)
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
