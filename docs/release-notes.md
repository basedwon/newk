# Newk 0.1.1 release notes

The first modern public distribution of the current Newk runtime ships a Node/browser facade, in-memory defaults, NKN routing and pubsub, optional native NKN, filesystem synchronization, explicit pairwise secure and MLS services, Raft hosting, WebRTC signaling, and negotiated session/WebTorrent bulk transfer.

The unpublished 0.1.0 review capsule and 0.1.1-mcloud.1 private integration
candidate are retained historical predecessors. The 0.1.1 release includes
the addressed request/reply and lifecycle hardening, native NKN continuity
fixes, and Levelplane 0.2.1 compatibility convergence. Existing integrations require explicit migration.

## Upgrading from npm 0.0.0

This is a breaking pre-1.0 release, not a drop-in replacement. Pin `0.0.0` until the integration is migrated.

- Compose with `await Newk.init(opts)` and release resources with `await app.stop()`. Register handlers with `app.route`, and use `send`, `cast`, or the pubsub methods on the app.
- Replace `newk/connect`, `newk/entry`, `newk/pubsub`, `newk/seeder`, and wildcard/deep imports with the [supported entries and facade methods](api.md#package-entries). `NknTransport` / `NknPubsub` remain SDK-backed by default; explicitly install the SDK peer for that mode. Native NKN is opt-in and does not replace it.
- Old decorators, persisted records, application wire conventions, and the old TypeScript declarations are not part of this version's contract. No migration of previously saved state or protocol interoperability with `0.0.0` is promised. Newk is JavaScript/CommonJS; this release does not ship TypeScript declarations.
- The optional MLS engine and WebTorrent runtime have their own compatibility windows. See [compatibility](api.md#compatibility) rather than treating the base Node floor as a promise for every peer.

The package is independent of Forge. Optional heavy peers are not installed for a default consumer, and they are excluded from the ordinary browser bundle. Source-level and deterministic evidence does not replace real-provider checks or a security audit.


Qualification covers fresh packed Node 16 and 22 consumers,
Levelplane-backed reopen, optional MLS and private WebTorrent, local NKN
regressions, actual Chromium full/min bundles, and production SSR/hydration
with Vue 2/Nuxt 2, Vue 3/Vite, Nuxt 3 and Nuxt 4. See the exact
[framework matrix](api.md#framework-compatibility) and stated limits.

## Storage

Memory is the default; Levelplane is an optional peer rather than a required
database. Install it explicitly for persistent storage and use
`newk/storage/levelplane` or inject your own adapter. DBed is independent.
Nested Store scopes now retain the full adapter path rather than accidentally
reinitializing a child with the final name segment. Earlier unpublished
candidates may have written nested records into unintended leaf buckets;
inspect those stores before migration. There is no automatic copying or
merging of ambiguous records. See [storage](storage.md).
