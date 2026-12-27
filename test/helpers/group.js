// test/helpers/group.js

const Newk = require('../../lib/newk')
const Store = require('../../lib/core/store')
const MemStorage = require(
  '../../lib/storage/mem-storage'
)
const GroupMessagingService = require(
  '../../group'
)
const {
  utf8ToBytes,
} = require('../../lib/bytes')
const crypto = require(
  '../../lib/secure/crypto'
)

function storageKey(id) {
  return crypto.hash(
    utf8ToBytes(
      `group-test-storage:${id}`,
    ),
  )
}

async function makeStore(data = new Map()) {
  return new Store({
    adapter: new MemStorage({
      data,
    }),
  }).init()
}

async function makeApp(
  id,
  registryKey,
  opts = {},
) {
  const store =
    opts.store ||
    await makeStore(
      opts.data || new Map(),
    )
  const app = await Newk.init({
    id,
    store,
    registryKey,
  })
  await app.use(
    GroupMessagingService,
    {
      name: 'group',
      storageKey:
        opts.ephemeral
          ? null
          : opts.storageKey ||
            storageKey(id),
      ...(opts.group || {}),
    },
  )
  return app
}

async function makeApps(
  names,
  registryKey,
  opts = {},
) {
  const apps = []
  for (const name of names) {
    apps.push(
      await makeApp(
        name,
        registryKey,
        opts[name] || opts.default || {},
      ),
    )
  }
  return apps
}

function byAddress(apps) {
  return [...apps].sort((a, b) => {
    return a.identity.getAddr()
      .localeCompare(
        b.identity.getAddr(),
      )
  })
}

async function createGroup(apps) {
  const ordered = byAddress(apps)
  const owner = ordered[0]
  const created =
    await owner.group.create()

  return {
    owner,
    others: ordered.slice(1),
    groupId: created.groupId,
  }
}

async function addAll(
  owner,
  groupId,
  peers,
) {
  for (const peer of peers) {
    await owner.group.add(
      groupId,
      peer.identity.getAddr(),
    )
  }
}

async function stopAll(apps) {
  for (const app of apps) {
    if (app)
      await app.stop()
  }
}

function service(app) {
  return app.getService('group')
}

function capturePublishes(app) {
  const owner = service(app)
  const original =
    owner.publishWire.bind(owner)
  const messages = []

  owner.publishWire =
    async (record, message) => {
      messages.push(
        new Uint8Array(message),
      )
      return []
    }

  return {
    messages,
    restore() {
      owner.publishWire = original
    },
  }
}

module.exports = {
  storageKey,
  makeStore,
  makeApp,
  makeApps,
  byAddress,
  createGroup,
  addAll,
  stopAll,
  service,
  capturePublishes,
}
