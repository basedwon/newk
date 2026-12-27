# Newk

[![npm version](https://img.shields.io/npm/v/newk)](https://www.npmjs.com/package/newk) [![npm downloads](https://img.shields.io/npm/dw/newk)](https://www.npmjs.com/package/newk) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/basedwon/newk/blob/master/LICENSE) [![Node.js 16+](https://img.shields.io/badge/Node.js-16%2B-339933)](https://github.com/basedwon/newk/blob/master/docs/api.md#compatibility)

**A local-first communications SDK for Node.js and the browser.**

Build peer-aware applications with one API for routed requests, notifications,
pubsub and coordination. Start with independent peers in the same process, then
select the transport, storage and services your application actually needs.

- Request/reply routing, schema validation, one-way messages and topic fanout.
- Memory, NKN and channel transports with bounded retries and deduplication.
- Pluggable storage, filesystem synchronization and negotiated bulk transfer.
- Explicit pairwise secure messaging, MLS groups, WebRTC and Raft services.
- CommonJS, browser-aware bundler exports and standalone browser bundles.

Newk owns communication, not your application's identity authority, admission,
business transactions or data model. It does not require a hosted Newk service
or an account for local operation.

[GitHub](https://github.com/basedwon/newk) ·
[npm](https://www.npmjs.com/package/newk) ·
[API guide](https://github.com/basedwon/newk/blob/master/docs/api.md) ·
[Examples](https://github.com/basedwon/newk/tree/master/examples)

## Install

The base runtime targets Node **16+** with npm **8+** (verified on Node 16.20.2, Linux x64). Use a maintained Node LTS (22 or newer) for new deployments. Optional services and framework toolchains have separate requirements. See the [compatibility table](https://github.com/basedwon/newk/blob/master/docs/api.md#compatibility).

```bash
npm install newk@0.1.1
```

Use `require('newk')` on Node or with a browser-aware bundler. ESM consumers can use `import Newk from 'newk'`. Do not rely on legacy deep imports. `newk@0.1.1` changes the original `0.0.0` API; see the [migration notes](https://github.com/basedwon/newk/blob/master/docs/release-notes.md).

## Framework compatibility

Newk does not depend on a UI framework. The packed SDK has been exercised in
ordinary Node.js and Chromium, Vue 2 / Nuxt 2, Vue 3 / Vite, Nuxt 3 and Nuxt 4.

| Framework | Verified versions |
| --- | --- |
| Vue 2 + Nuxt 2 | Vue 2.7.16, Nuxt 2.18.1, Webpack 4.47.0 |
| Vue 3 + Vite | Vue 3.5.48, Vite 7.3.1 |
| Nuxt 3 | Nuxt 3.21.0, Vue 3.5.48, Vite 7.3.1 |
| Nuxt 4 | Nuxt 4.3.0, Vue 3.5.48, Vite 7.3.1 |

All framework probes used Node 22.22.3, production SSR and actual hydrated
Chromium 148. They checked Node/browser resolution, routed requests, pubsub and
the optional pairwise secure service. Use `import Newk from 'newk'` in shared
code; start browser-only transports on the client and release them when their
owner is destroyed. Do not share a request-owned peer globally across SSR
requests. Modern resolvers also support the explicit `newk/browser` and
conditional `newk/nkn/native` entries. For Nuxt 2 use the root import and
Webpack 4 browser mapping.

Node 16 is the independent SDK baseline, not the runtime requirement of a
newer framework. See the [support matrix and limits](https://github.com/basedwon/newk/blob/master/docs/api.md#framework-compatibility).

## Quick start: no network or account

```javascript
const Newk = require('newk')

async function main() {
  const alice = await Newk.init({ id: 'alice' })
  const bob = await Newk.init({ id: 'bob' })
  try {
    bob.route('chat/ping', data => ({ pong: data.text }), { text: 'string' })
    const peer = bob.identity.getAddr()
    console.log(await alice.send(peer, 'chat/ping', { text: 'hello' }))
    // { pong: 'hello' }

    await bob.subscribe('room.example')
    const replies = await alice.publish('room.example', 'chat/ping', {
      text: 'everyone',
    }, { awaitReply: true })
    console.log(replies[0].result) // { pong: 'everyone' }
  } finally {
    await Promise.all([alice.stop(), bob.stop()])
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
```

Memory peers in the same process can send, cast, and publish without installing NKN. The default store is in memory. The optional Node SimplePeer fallback is installed by npm by default when available; use `npm install newk@0.1.1 --omit=optional` if you do not need it.

Transport acknowledgement is not application-level exactly-once delivery. Use a
stable operation identity and authorization for effects that matter. See the [API guide](https://github.com/basedwon/newk/blob/master/docs/api.md) for return values, pubsub, storage injection, and runnable [examples](https://github.com/basedwon/newk/blob/master/examples/README.md).

## Bring your own peer storage

Newk uses memory by default. Install a persistent backend only when needed.
NKN remembers bootstrap nodes, connection profiles and subscription
observations in its scoped store. Applications can save their own peer
observations and preferences in distinct buckets.

```bash
npm install newk levelplane
node node_modules/newk/examples/levelplane-storage.js
```

The example opens a caller-owned Levelplane root, passes a scoped database
through `newk/storage/levelplane`, and reopens fictional peer records on
subsequent runs. Newk does not close the caller's root.

Use [DBed](https://github.com/basedwon/dbed) ([npm](https://www.npmjs.com/package/dbed))
if your application already owns structured data or relationships. A runnable
[DBed KV adapter](https://github.com/basedwon/newk/blob/master/examples/dbed-storage.js)
uses its public API without adding DBed to Newk.

See the [storage and coordination guide](https://github.com/basedwon/newk/blob/master/docs/storage.md)
for adapter contracts and persistence limits. Newk does not maintain an
authoritative relationship graph or make peer trust decisions. Raft and
transfer chunks retain separate persistence contracts.

## NKN and browser use

`NknTransport` uses the official SDK by default when no client is injected. On Node, explicitly install its optional peer:

```bash
npm install nkn-sdk@1.3.6
```

```javascript
const app = await Newk.init({
  identity: sovereignIdentity,
  transport: Newk.NknTransport,
  pubsub: Newk.NknPubsub,
})
```

Provide caller-owned identity material. Connection readiness, bootstrap/retry, dedupe/replay, and reconnect belong to Newk. On-chain pubsub subscription requires an appropriate wallet; local memory pubsub does not.

For browser SDK mode, supply the prebuilt NKN SDK as the `nkn` init option or as `window.nkn`. It is not part of Newk's normal browser bundle. The browser facade also supports explicitly injected WebRTC peers; disable its RTC service with `rtc: false` when not needed. For a direct page use explicit versioned URLs or serve the equivalent local files:

```html
<!-- The first script is needed only for the SDK-backed NKN transport. -->
<script src="https://cdn.jsdelivr.net/npm/nkn-sdk@1.3.6/dist/nkn.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/newk@0.1.1/dist/newk.min.js"></script>
```

The UMD bundle exposes `globalThis.Newk`; redistribute it with `dist/THIRD-PARTY-NOTICES.txt` and the Newk license. The conditional `newk/nkn/native` export is the SDK-free alternative: explicitly inject `NknNativeNodeMultiClient` on Node or `NknNativeBrowserMultiClient` in a browser build. See [Native NKN](https://github.com/basedwon/newk/blob/master/docs/NKN-NATIVE.md).

## Optional services

- **Synchronization** (`newk/sync`): configure `sync: { root }` on Node or `sync: { fs }` with an injected filesystem provider. Small files use bounded inline sync; large files need an NKN session-capable transport. Restrict sync to an application-owned filesystem root and trusted peers.
- **WebRTC**: `rtc: true` (alias `webrtc`) enables Newk's signaling service. Provide `Peer` or `createPeer` (or load browser `globalThis.SimplePeer`). The optional Node `simple-peer` fallback also needs a working `wrtc` implementation; Newk does not ship one. `nknWebrtc` controls the SDK's separate underlying connection mode, not the Newk RTC service.
- **Pairwise secure messaging** (`newk/secure`): `await app.use(SecureMessagingService, { name: 'secure', storageKey })`, then use `app.secure.route`, `send`, and `cast`. `storageKey` is a caller-owned 32-byte key. With durable injected storage it enables encrypted restart recovery; without a key state is ephemeral. See the [protocol](https://github.com/basedwon/newk/blob/master/docs/secure-messaging-protocol.md).
- **MLS groups** (`newk/group`): install `ts-mls@1.6.4` and `@noble/ciphers@2.1.1` on Node **20.19+**, then attach as a plugin with `name: 'group'`. See the [MLS protocol](https://github.com/basedwon/newk/blob/master/docs/group-messaging-protocol.md) for the supported ciphersuite, governance, persistence, and browser bundler requirements. This is not part of the UMD bundle.
- **Consensus** (`newk/consensus`): attach `ConsensusHostService` with `name: 'consensus'`, then use `app.consensus.host(groupId, { membership, stateMachine })`. The reference store is in memory; durable stores must meet the [revision-fenced Raft store contract](https://github.com/basedwon/newk/blob/master/docs/CONSENSUS.md). Raft assumes authenticated membership and is not Byzantine fault tolerant.

## WebTorrent and transfer routing

`newk/transfer` exposes the bulk `TransferRouter`, planner, content identity, persistence, and route policy. Inline file I/O stays in SyncService. The bulk router defaults private traffic to sessions and uses WebTorrent only when both peers and local/call policy allow swarming. Unless forced, swarm failure falls back to the private session path. Content identity is Newk SHA-256 plus byte length; torrent hashes are route metadata, not encryption.

`newk/webtorrent` is the optional lower-level adapter. Use `webtorrent@2.8.5` with the following `overrides` in the **consumer's root** `package.json` (npm does not apply dependency packages' overrides). Then install the peer explicitly. Node WebTorrent resolves a native dependency requiring **Node 18.20+**; use Node 22 where the current loopback gates were verified. A compatible native prebuild or toolchain is needed. The browser adapter can accept an explicitly supplied `WebTorrent` constructor/importer.

```json
{
  "overrides": {
    "webtorrent": {
      "@thaunknown/simple-peer": "10.1.1",
      "@thaunknown/simple-websocket": "9.1.4",
      "@thaunknown/thirty-two": "1.0.5",
      "create-torrent": "6.1.0",
      "magnet-uri": "7.0.7",
      "parse-torrent": "11.0.18",
      "uint8-util": "2.2.6"
    }
  }
}
```

```bash
npm install webtorrent@2.8.5
```

Private local WebTorrent transfer is qualified; the upstream IP-classification advisory in the discovery dependency chain remains open. Do not treat untrusted public tracker or discovery operation as qualified. The normal Node entry loads none of these optional peers on import. Normal browser builds and the CDN artifacts exclude them. For all supported subpaths, failure semantics, and physical verification limits, see [API and compatibility](https://github.com/basedwon/newk/blob/master/docs/api.md).

## Development checkout

The release tarball contains runtime, docs, examples, and browser assets, not the development suite. In a standalone **source checkout** on Node 22, run `npm ci`, `npm test -- --reporter dot`, and `npm run test:smoke`. Live NKN and real-browser acceptance are separate from deterministic tests.

## Ecosystem

- [Levelplane](https://github.com/basedwon/levelplane) ([npm](https://www.npmjs.com/package/levelplane)) provides persistent storage support. Memory remains the default.
- [NKN SDK](https://github.com/nknorg/nkn-sdk-js) ([npm](https://www.npmjs.com/package/nkn-sdk)) provides the optional SDK compatibility transport.
- [WebTorrent](https://github.com/webtorrent/webtorrent) ([npm](https://www.npmjs.com/package/webtorrent)) provides the optional swarm data plane.
- [ts-mls](https://github.com/LukaJCB/ts-mls) ([npm](https://www.npmjs.com/package/ts-mls)) provides the optional MLS engine.

The base package loads without Levelplane, DBed, the NKN SDK, MLS engine or WebTorrent. The
browser bundle intentionally excludes heavyweight optional services. Real
provider reachability, peer admission, transport privacy, deployment policy and
independent security review remain application-specific.

## License

[MIT](https://github.com/basedwon/newk/blob/master/LICENSE). Standalone bundles
include a third-party notices file.
