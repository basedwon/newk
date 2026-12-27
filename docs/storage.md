# Storage and peer coordination

Newk's Store is memory-backed by default. It supports local peers, tests and
ephemeral operational state, not restart recovery. Pass a caller-owned
`store` object/class or compatible `adapter` instance/class. No database
package or server is needed for the base runtime.

## Persistent peer records

Install [Levelplane](https://github.com/basedwon/levelplane)
([npm](https://www.npmjs.com/package/levelplane)) explicitly:

```bash
npm install newk levelplane
node node_modules/newk/examples/levelplane-storage.js
```

The [complete example](../examples/levelplane-storage.js) opens a caller-owned
database and injects an isolated scope:

```javascript
const Newk = require('newk')
const Levelplane = require('levelplane')
const LevelStorage = require('newk/storage/levelplane')

async function main() {
  const root = await Levelplane.init({ dir: '.data', name: 'newk-app' })
  let app
  try {
    app = await Newk.init({
      id: 'local-demo',
      adapter: new LevelStorage({ db: root.sub('communications') }),
    })
    const peers = app.store.sub('app').sub('peers')
    await peers.put('fictional-peer', { preferredRoute: 'memory' })
    console.log(await peers.get('fictional-peer'))
  } finally {
    if (app) await app.stop()
    await root.close()
  }
}

main().catch(console.error)
```

Reopen the same root location and scoped database. Stop Newk before closing
the root. On Node, `new LevelStorage({ prefix, dbName })` opens and closes
its own Levelplane root instead; this requires the optional peer. An
exports-aware browser bundler can import the adapter with a caller-supplied
Levelplane scope; implicit database creation is Node-only. Do not share
mutable scopes across unrelated identities or independent writers.

## Independent DBed storage

[DBed](https://github.com/basedwon/dbed)
([npm](https://www.npmjs.com/package/dbed)) provides schemas, key/value stores,
relationships and transactional writes. It is not a Newk dependency.

```bash
npm install newk levelplane dbed
node node_modules/newk/examples/dbed-storage.js
```

The [complete DBed example](../examples/dbed-storage.js) wraps the public
`db.namespace('app').kv('peers')` handle. It maps put to DBed set, del to del,
list to prefix entries, and encodes scope/key components separately.
The caller opens and closes DBed and Levelplane. The example supports
portable JSON records; schemas, binary conversion, access control,
transaction recovery and retention remain application-owned. It does not
claim support for every secure/MLS state representation.

## Adapter contract

Implement get(key) returning value or null on miss, put(key, value), del(key),
sub(name) returning an independently scoped adapter, and list(options)
returning { key, value } records (keys with values: false). Optional
init/start/stop support lifecycle ownership. A scoped child starts without
reinitialization from parent options. The memory adapter uses colon
separators internally: use simple bucket names and deep: true when listing
raw colon-bearing keys. Deep enumeration is not a transactional snapshot.
Preserve the value types needed by your consumers.

## What Newk persists

| Surface | Storage and ownership |
| --- | --- |
| NKN connector | Remembered RPC/WS nodes, address/client ID, last observation and environment-specific connection profile (RPC, subclient count). Reloaded on bootstrap; hints, not trust. |
| NKN pubsub | Subscription metadata and timing observations. Active renewal state is in memory; persisted records do not establish a live subscription or automatically restore all subscriptions. |
| Pairwise secure / MLS | Peer/bootstrap/pending data, group indexes and logs; encrypted ratchet/group state with a caller-provided storage key and correct identity/context. Not identity custody. |
| Transfer | Explicit TransferPersistence storage for identity, progress, resume bitfields and completion metadata. Torrent chunks use a separate injected store; bytes must be verified. |
| Raft | Explicit store or storeFactory providing revision-checked load/save. Simple get/put is not atomic compare-and-set. |
| Sync / WebRTC | Sync peer list and signaling/connection state are runtime configuration/state. Persist application preferences explicitly and reapply. |
| Browser / daemon | Internal election/ownership contracts use dedicated shared-state and lifecycle mechanisms; durable KV alone does not elect an exclusive owner. |
| Application | Store peer observations, preferences and references in an application bucket or DBed schema. Relationships, authority, trust and policy remain application-owned. |

Stored peer observations are scoped evidence, not authenticated relationships
or grants. Keep secrets out of unprotected records. See the specialized
[consensus contract](CONSENSUS.md),
[secure messaging](secure-messaging-protocol.md) and
[group messaging](group-messaging-protocol.md) contracts.
