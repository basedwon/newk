# Newk API and compatibility

## Lifecycle and routing

- `await Newk.init(options)` composes and starts the application. Use `{ autoStart: false }` to configure routes and services before `await app.start()`. Finish with `await app.stop()` even on failure. Memory is the default transport, pubsub, and store; it is process-local, not a distributed deployment.
- `app.identity.getAddr()` returns the peer address. The convenient `id`-only identities used in memory examples are predictable; supply application-owned secret identity material for NKN, secure messaging, or any authenticated production use. Never log or share identity state from `toJSON()`.
- `app.route(action, handler, schema?)` registers `handler(data, message, context)` and returns a disposer. A schema may be a validator function or a field map (`'string'`, `'bytes'`, `'boolean?'`, etc.). Treat incoming payloads as untrusted even when the adapter authenticates the peer.
- `await app.send(to, action, data, options?)` returns handler data, not an adapter result wrapper. Failures reject; structured transport errors can include a `code`. Do not assume exactly-once effects across peers/restarts; use application-level idempotency for effects that matter.
- `await app.cast(to, action, data, options?)` returns `true` on one-way send success. It does not confirm application processing on the other side.
- `await app.subscribe(topic, metadata?, options?)`, `unsubscribe`, `getSubscribers`, `waitForSubscribers`, and `publish(topic, action, data, options?)` use the selected pubsub adapter. For request/reply fanout pass `{ awaitReply: true }`; per-peer `result` values are normalized to routed handler data. NKN subscription is an on-chain operation; memory subscription is not.
- `app.store.sub('bucket')` scopes `get`, `put`, `del`, and `list`. Supply `store` (an object or class) or a compatible `adapter` for persistence; memory is not restart-durable. See [storage and coordination](storage.md). `app.use(Service, options)` attaches the optional service and starts it if the app is running.

## Package entries

| Import | Purpose |
| --- | --- |
| `newk` | Conditional Node or browser facade; default ESM import wraps the CommonJS export |
| `newk/node`, `newk/browser` | Explicit facades; use the browser entry with a browser-aware build |
| `newk/storage/levelplane` | Optional Levelplane adapter; supply a caller-owned DB or explicitly install Levelplane for an owned Node root |
| `newk/sync` | Filesystem synchronization service; configure `sync: { root }` or `sync: { fs }` |
| `newk/filesystem`, `newk/filesystem/node` | Portable provider contract and Node filesystem adapter |
| `newk/nkn/native` | Explicit client implementations; chooses browser or Node by export condition |
| `newk/secure` | Separate pairwise X3DH/Double Ratchet service |
| `newk/group` | Separate RFC 9420 MLS service |
| `newk/consensus` | Multi-group Raft service with an explicit store and state machine contract |
| `newk/transfer`, `newk/webtorrent` | Bulk routing and explicit WebTorrent runtime, respectively |
| `newk/package.json` | Version and peer/compatibility metadata |

The UMD files `dist/newk.js` and `dist/newk.min.js` are static assets, not Node package subpath imports. The ordinary browser entry, secure plugin, and MLS bundler graph are checked separately. The MLS graph currently requires a bundler that can handle the optional upstream ESM and Web Crypto imports; see the [protocol integration notes](group-messaging-protocol.md). A legacy Webpack 4 resolver should import the package root and honor its browser mapping; the explicit `newk/browser` and conditional `newk/nkn/native` subpaths require an exports-aware resolver.

For known peers and authenticated request/reply without on-chain discovery, see [Addressed Newk integration](addressed-transport.md).

Browser election and machine-local daemon/controller code are internal coordination primitives tested with simulated channels and registries. The published facades do **not** automatically acquire a cross-tab browser leader or an OS-wide daemon singleton; real discovery, locking, and host lifecycle are an integrator responsibility. There are no public `newk/browser/coordinator` or `newk/daemon` entry points in this version.

## Compatibility

| Surface | Requirements and limits |
| --- | --- |
| Base Node, explicit native NKN entry, pairwise secure, Raft | Node `>=16` / npm `>=8`; floor probe on Linux x64 with Node 16.20.2. Prefer a maintained Node LTS. An import probe is not live NKN interoperability. |
| SDK-backed NKN | Install `nkn-sdk@1.3.6` on Node or inject the prebuilt browser SDK. Simulations and protocol fixtures do not reach mainnet. |
| Direct WebRTC | Inject a SimplePeer-compatible implementation. Node's optional `simple-peer` needs a caller-provided WebRTC implementation. A simulated peer does not prove ICE, TURN, or browser behavior. |
| MLS group operation | Node `>=20.19` from the exact ESM peer set, or a modern browser bundler with Web Crypto. The base package can be loaded without MLS peers. |
| WebTorrent | `webtorrent@2.8.5`, documented overrides; Node's native dependency declares `>=18.20`, with current Node loopback proof on 22. Browser interoperability and real peers are separate acceptance gates. Do not enable trackers/public discovery in an untrusted deployment without reviewing upstream advisories and local policy. |

Use trusted peer identities and application authorization for routes that mutate data or expose files. The secure and MLS packages have deterministic functional coverage, not an independent cryptographic audit. No plugin turns a plain route into a secure route automatically.


## Framework compatibility

Current packed-consumer verification (Linux x64): Node 16.20.2/npm 8.19.4
and Node 22.22.3/npm 10.9.8 for the independent Node floor/current lanes;
Chromium 148.0.7778.96 for the full and minified standalone browser
distributions and the hydrated framework consumers below.

| Framework consumer | Exact exercised versions | Verified runtime |
| --- | --- | --- |
| Vue 2 / Nuxt 2 | Vue 2.7.16, Nuxt 2.18.1, Webpack 4.47.0 | Node 22.22.3, SSR + Chromium |
| Vue 3 / Vite | Vue 3.5.48, Vite 7.3.1 | Node 22.22.3, SSR + Chromium |
| Nuxt 3 | Nuxt 3.21.0, Vue 3.5.48, Vite 7.3.1 | Node 22.22.3, SSR + Chromium |
| Nuxt 4 | Nuxt 4.3.0, Vue 3.5.48, Vite 7.3.1 | Node 22.22.3, SSR + Chromium |

Each framework used a minimal independent packed installation, shared root
import, real production build and local SSR, then hydrated in Chromium.
The probe checked the selected Node or browser facade, routed request/reply,
pubsub and the separate secure service. The modern resolvers also selected
the appropriate native NKN entry and explicit browser entry. Native entry
resolution is not live provider qualification. No framework dependency is
required by Newk.

For legacy Nuxt 2 the fixture explicitly pins Webpack 4.47.0; Vue 2 and
Nuxt 2 are end-of-life and qualified here for compatibility, not recommended
as a new deployment platform. Newer Vite 8.4.6, Nuxt 3.21.11 and Nuxt 4.7.1
installation attempts could not resolve their upstream Rolldown dependency
in the registry used for qualification. They are not claimed as tested
versions. The successful Vite 7 lane establishes modern compatibility,
not universal compatibility with every toolchain release.

MLS 1.6.4 activation was verified on Node 20.19.6 and Node 22.22.3.
WebTorrent 2.8.5 was verified with private local transfer on Node 22;
its upstream discovery-chain advisory is not resolved by Newk. The
negotiated transfer router defaults private traffic to sessions; the
qualified WebTorrent fixture explicitly disables trackers, DHT, LSD, peer
exchange and automatic NAT mappings. Applications selecting the low-level
WebTorrent adapter must configure discovery policy explicitly. Do not use
the historical discovery/real-provider demonstrations as current
production or security certification.
