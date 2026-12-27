// examples/levelplane-storage.js

const Newk = require('newk')
const Levelplane = require('levelplane')
const LevelStorage = require('newk/storage/levelplane')

async function main() {
  const root = await Levelplane.init({ dir: '.data', name: 'peer-demo' })
  let app
  try {
    app = await Newk.init({
      id: 'local-demo',
      adapter: new LevelStorage({ db: root.sub('communications') }),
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
    await root.close()
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
