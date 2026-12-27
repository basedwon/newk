# Native NKN Runtime

## Status

Plan 05 is complete and archived. All seven native NKN phases are accepted,
including live mainnet interoperability, remembered-node recovery, native
MultiClient/session transfer, minimal chain/pubsub ownership, package isolation,
and the final browser bundle measurement.

## Purpose

Newk owns the NKN protocol runtime it needs without making the official
JavaScript SDK a production dependency.

The official SDK remains an explicit compatibility/reference adapter. Native
NKN is a sibling adapter, not an implementation hidden behind the SDK loader.

```txt
Newk NKN transport/runtime seam
        |
        +-- SDK adapter ------ nkn-sdk (only when explicitly selected)
        |
        +-- Native adapter --- Newk-owned protocol runtime
                                |
                                +-- wire + crypto
                                +-- RPC/bootstrap
                                +-- browser/Node links
                                +-- packet client
                                +-- MultiClient
```

The native adapter does not import `nkn-sdk` or depend on its transitive
runtime graph.

## Current package exposure

`newk/nkn/native` is an explicit, conditional public export. Browser-aware bundlers select the browser runtime; Node selects the Node runtime. `NknTransport` otherwise still uses the official SDK client and needs the optional `nkn-sdk` peer (or an injected browser SDK).

To use the native adapter on Node, inject it at the same client seam:

```js
const Newk = require('newk')
const { NknNativeNodeMultiClient } = require('newk/nkn/native')

const app = await Newk.init({
  identity: sovereignIdentity,
  transport: Newk.NknTransport,
  client: new NknNativeNodeMultiClient({ WebSocket: globalThis.WebSocket }),
})
```

The Node link needs an injected WebSocket constructor. The example uses the built-in constructor on current Node; on Node 16 use a separately installed compatible implementation, e.g. `npm install ws@^8.23.0` and pass `WebSocket: require('ws')`. Select `NknNativeBrowserMultiClient` in the browser build. Provide caller-owned identity material and call `await app.stop()` at teardown. Verify any desired native chain/pubsub and live network paths separately before deployment.

## Source precedence

Phase 01 pins three upstream references:

- NKN JavaScript SDK 1.3.6, commit
  `a10c62873dc518731d1e3bd06b326ca110b551ef`
- NKN Go SDK, commit
  `a57fb80ab0ed5cd4158f15dafc070b07ebdd765b`
- NKN node, commit
  `6ff0fd160d2da341c5c329bea3e971f1c36c1ac5`

JavaScript behavior is the compatibility baseline because existing Newk uses
that SDK. Current Go SDK and node protocol definitions detect newer direction
and prevent historical JavaScript packaging from becoming protocol law.

For wire field numbers accepted by nodes, current node protobuf definitions
outrank generated JavaScript class names. One example is the inbound routing
proof: JavaScript calls the field `prev_signature`, while current node source
calls the same wire concept `prev_hash`. Native code keys compatibility on wire
numbers and semantics.

## Existing Newk owners to preserve

Plan 05 is not a rewrite of Newk's NKN survival layer.

Keep these owners unless implementation evidence earns a narrower change:

- `NknConnector` — bootstrap rotation, remembered nodes, retry rounds, connect
  profile persistence, subclient escalation
- `NknNodeMemory` — durable healthy-node knowledge
- `NknRuntimeState` — structured runtime state
- `NknRetryPolicy` — retry/escalation policy
- `NknDiagnostics` — quiet structured diagnostics
- `NknMessage` / `NknDedupeCache` — Newk logical-message identity and dedupe
- `NknTransport` — adapter into Newk routing/request/reply/cast semantics
- `NknPubsub` — public Newk pubsub adapter

`lib/nkn/client.js` remains the SDK-backed compatibility adapter and the native
runtime is its accepted sibling implementation. `NknConnector` depends on the
common client contract rather than one concrete SDK implementation. The SDK-backed transport stays the default; native is opt-in.

## Newk wire versus NKN wire

These remain different layers.

- Newk application/service frames use `notepack.io` MessagePack.
- NKN node/client compatibility uses the NKN protobuf wire.

Native NKN hand-codes only the protobuf primitives and schemas it needs. It does
not replace NKN protobuf with MessagePack and does not import Google Protobuf.

## Phase 01 accepted compatibility corpus

`test/fixtures/nkn-native/corpus.json` pins:

- upstream commits/version
- SDK direct dependency list
- protocol constants
- action and RPC names
- protobuf field inventory
- deterministic key/signature/encryption vectors
- payload protobuf vectors
- subscribe/unsubscribe payload vectors
- sigchain canonical serialization/digests/signature

`test/helpers/nkn-official-corpus.js` regenerates those values from the
installed official SDK with fixed synthetic material and no network.

Accepted machine evidence on September 10, 2026:

- compatibility corpus: 5 passing
- corpus regeneration: exact match
- existing NKN ownership: 71 passing
- complete Newk suite: 608 passing
- memory smoke: passed
- final gate: rc=0

The official SDK baseline on that machine was:

- version 1.3.6
- 20 direct runtime dependencies
- browser distribution: 1,902,857 raw bytes
- browser distribution: 548,974 gzip bytes
- cold require: about 243 ms

Timings are informational, not deterministic acceptance values.

## Phase 02 native wire owner

Production ownership begins at `lib/nkn/native/`.

The native wire layer now contains:

```txt
lib/nkn/native/
├── index.js
├── crypto/
│   └── key.js
└── protocol/
    ├── constants.js
    ├── protobuf.js
    ├── payload.js
    ├── client-message.js
    ├── sigchain.js
    └── transaction-payload.js
```

The protobuf owner implements only:

- varints
- length-delimited bytes and strings
- fixed32/fixed64 unknown-field skipping
- proto3 zero/default omission
- truncation and safe-integer rejection

Schema owners implement:

- Payload and TextData
- encrypted/unencrypted Message wrapper
- ClientMessage
- OutboundMessage
- InboundMessage
- Receipt
- narrow subscribe/unsubscribe transaction payload bytes

The client-message owner enforces the accepted 4,000,000-byte encoded message
target.

Compression enum compatibility is represented, but zlib implementation is not
pulled into the single-payload core. Multi-payload compression is added only if
a later packet actually requires it.

## Packet protocol inventory

### Constants

- message ID: 8 bytes
- maximum encoded client message target: 4,000,000 bytes
- public key: 32 bytes
- symmetric key: 32 bytes
- nonce: 24 bytes
- detached signature: 64 bytes

### Client message types

- outbound message = 0
- inbound message = 1
- receipt = 2

Compression:

- none = 0
- zlib = 1

### Payload types

- binary = 0
- text = 1
- ACK = 2
- session = 3

The native packet runtime initially needs binary/text/ACK. NKN `SESSION` remains
reference/benchmark behavior; Newk's reusable transfer plane belongs above the
packet runtime.

### Reply and ACK behavior

Official behavior to preserve at the client seam:

- reply payload references the request message ID with `reply_to_id`
- ACK is payload type 2 with `reply_to_id`
- ACK resolves a waiting send with `null`
- reply resolves it with returned data
- `no_reply` allocates no reply/ACK expectation
- inbound routing proof triggers a signed receipt before payload processing

Newk owns one inbound request path and cached logical-reply replay. The native
client does not recreate the official SDK's competing application listener
policy.

## Phase 02 crypto owner

`NknNativeKey` uses the small dependency set:

- `tweetnacl@1.0.3`
- `ed2curve@0.3.0`
- `@noble/hashes@1.8.0` SHA-256

`ed2curve` is now a direct pinned Newk dependency rather than being inherited
through `nkn-sdk`.

The owner implements the same primitive family as the official SDK fallback:

- Ed25519 key derivation from a 32-byte seed
- detached Ed25519 signatures
- Ed25519-to-Curve25519 conversion
- Curve25519 shared-key derivation with `nacl.box.before`
- XSalsa20-Poly1305 `secretbox` encrypt/decrypt
- 24-byte nonce validation

The Phase 01 fixed-nonce ciphertext and signature vectors are the byte oracle.

Secret ownership is narrow. Normal snapshots expose only the public key and
closed state. `close()` overwrites the mutable signing and curve-secret arrays
directly owned by the class. JavaScript cannot guarantee erasure of strings,
engine copies, or library-internal copies, so no stronger claim is made.

No native runtime code writes keys or crypto failures to `console.*`.

## Sigchain signing

Outbound route signatures use:

1. a random uint32 nonce
2. optional sigchain block hash
3. source ID = SHA-256(client address)
4. source public key
5. destination ID = SHA-256(destination address)
6. destination public key = final address segment
7. serialized payload size
8. next public key = connected node public key

Signature compatibility uses a custom canonical serialization, not protobuf:

- uint32 values are little-endian
- byte arrays use the NKN compact length prefix
- metadata is SHA-256 hashed
- that digest plus serialized sigchain element is SHA-256 hashed again
- the final digest bytes are signed with Ed25519

Phase 02 implements and tests these exact bytes against the accepted corpus.

## Bootstrap and client authentication

Later link/runtime phases preserve current discovery methods:

- `getwsaddr`
- `getwssaddr`
- `getpeeraddr` for WebRTC

Newk remembered successful nodes and connect profiles remain higher-priority
bootstrap truth than central seed endpoints.

Client/node authentication uses:

- `setClient`
- `updateSigChainBlockHash`
- `authChallenge`

The auth challenge is challenge bytes plus a random 32-byte client salt,
SHA-256 hashed and signed by the client Ed25519 key. A node may redirect a
client to the correct node. Phase 03/04 will implement these runtime behaviors.

## Isomorphic link boundary

Native packet behavior stays environment-neutral above one link contract.

Browser ports:

- native `RTCPeerConnection` for browser-to-NKN-node WebRTC
- native `WebSocket`
- browser cryptographic entropy

Node ports:

- explicit websocket implementation
- Node cryptographic entropy

Newk's direct peer-to-peer RTC service remains separate from NKN
client-to-node WebRTC.

## Native MultiClient direction

Compatibility rules first:

- base address remains `identifier.publicKey`
- subclients use `__N__` identifier prefixes
- one logical send shares one message ID across redundant paths
- inbound copies dedupe by message ID
- at least one connected subclient can make the aggregate ready

The newer Go SDK adds useful cross-send policy vocabulary:

- none
- any connected
- all connected
- prefer stable

Native MultiClient first reproduces official reliability semantics. InfraSim can
then measure all-connected, prefer-stable, and hedged policies using per-link
connection/send/reply/failure metrics.

## Pubsub and minimal chain signer

Pubsub remains a core Newk capability.

Publishing is client messaging after subscriber lookup. Subscribe/unsubscribe
are NKN chain transactions.

Phase 02 already pins and reproduces the narrow subscribe/unsubscribe payload
bytes. Phase 06 owns only the missing account/transaction surface:

- public key and transaction signing
- wallet/program address derivation required by NKN transactions
- nonce query
- subscribe transaction
- unsubscribe transaction
- raw transaction submission
- subscriber/subscription queries

Encrypted password wallet JSON, scrypt keystore management, name operations,
NanoPay, and broad token-wallet behavior stay out unless a concrete consumer
earns them.

## Transfer/session boundary

Do not clone NCP into NativeMultiClient.

Newk owns one reusable bulk-transfer/session contract above packet transports.
It can later use:

- native NKN packet/chunk transport
- direct Newk RTC
- WebTorrent from Plan 06

Official NCP remains a live benchmark/reference path until Newk's replacement
has measured reliability and throughput at least competitive with it.

## Native dependency boundary

The native production graph must remain free of:

- `nkn-sdk`
- libsodium
- Google Protobuf
- NCP
- Babel/core-js runtime polyfills
- axios
- browser Buffer ownership
- direct console logging

`scripts/bench-nkn-native-core.js` bundles `lib/nkn/native/index.js` as a browser
artifact independently of the normal Newk bundle. It fails if heavyweight SDK
owners appear in the module graph and reports raw/minified/gzip size and cold
require time.

The official SDK stays installed during migration because the explicit SDK
adapter and compatibility corpus still use it. Final package removal is earned
only by Plan 05 acceptance.

## Licensing

The official JavaScript SDK is Apache-2.0 reference material. If native Newk
later copies or substantially adapts upstream implementation text, required
attribution/license notices must be retained and modifications identified.

The current native implementation is organized around protocol facts and the
Phase 01 executable corpus rather than vendoring the SDK source tree.
