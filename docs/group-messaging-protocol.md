# Newk MLS Group Messaging Protocol

## Status

Plan 03 is complete and archived. Newk group messaging selects Messaging Layer
Security (MLS), RFC 9420, for multi-peer forward-secure and post-compromise
group state. The group implementation, durable-state behavior, package
isolation, and final browser/Node acceptance gates passed.

Pairwise `newk/secure` remains a separate X3DH + Double Ratchet owner. Group
state is not a loop of pairwise ratchets and does not reuse pairwise chain keys.

## Standard and implementation

Newk group protocol version 1 selects:

- protocol: MLS 1.0, RFC 9420
- implementation: `ts-mls@1.6.4`, exact optional peer
- MLS Noble peer: `@noble/ciphers@2.1.1`, exact optional peer
- pairwise AES owner: `newk-noble-ciphers-v1` npm alias pinned to
  `@noble/ciphers@1.3.0`
- license: MIT
- ciphersuite:
  `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`
- KEM: DHKEM(X25519, HKDF-SHA-256)
- AEAD: AES-128-GCM
- hash/KDF: SHA-256 / HKDF-SHA-256
- MLS leaf signatures: Ed25519
- Newk sovereign identity: separate Ed25519 identity that attests the MLS leaf
  signing key

Newk does not implement TreeKEM, the MLS key schedule, Secret Tree, HPKE, or MLS
wire encoding itself.

## Identity binding

MLS BasicCredential bytes are Newk-owned and versioned.

A v1 credential contains:

- credential version
- canonical Newk sovereign address
- MLS leaf-signature public key
- sovereign Ed25519 signature over
  `newk/group/mls/v1/credential || version || address || MLS leaf key`

The sovereign address is self-certifying: its final 32-byte hex component is the
expected Newk sovereign Ed25519 public key.

Newk supplies an MLS authentication service that validates this binding for
KeyPackages and group tree leaves. The upstream permissive default
authentication service is not accepted.

The sovereign signing key and MLS leaf signing key are distinct key owners.

## Group and epoch state

Group IDs are random 32-byte values represented by lowercase hexadecimal at the
Newk API boundary.

MLS owns:

- ratchet tree
- group context
- linear epoch number
- epoch key schedule
- per-sender Secret Tree generations
- proposals and commits
- Welcome processing
- retained historical receiver state

Newk exposes only non-secret group status:

- group ID
- epoch
- current sovereign members
- current coordinator
- active/removed state
- delivery topic
- retention counts

## Delivery Service

Newk pubsub is the MLS Delivery Service for group application traffic and normal
epoch Commit distribution.

The topic is deterministically derived from the group ID through Newk's
chain-legal topic hashing owner. The raw group ID is not used as the topic
string.

Application data is encrypted once by MLS and the same MLS ciphertext fans out
to subscribed members. Newk does not pairwise-reencrypt one group message N
times.

KeyPackage and Welcome exchange are point-to-point Newk protocol routes.

For Add:

1. the coordinator fetches the target member's KeyPackage
2. MLS creates and durably commits the Add epoch
3. Newk durably records the exact Commit and Welcome before delivery
4. the Add Commit is delivered to existing members, excluding the invitee
5. the invitee joins directly through Welcome at the resulting epoch
6. lost Commit/Welcome delivery retries the same protocol artifacts rather than
   creating another epoch

Exact already-accepted Commit wire bytes are idempotent at the Newk Delivery
Service boundary.

## Membership-control ordering

Newk v1 selects a deterministic epoch coordinator: the lexicographically lowest
current sovereign Newk address.

Only that coordinator may initiate Newk v1 `add`, `remove`, or `rotate`
operations.

This is a Newk control policy above MLS, not an MLS cryptographic requirement.
It exists to serialize application-driven epoch mutation and avoid same-epoch
Commit forks while Newk does not yet expose a richer proposal-resolution layer.

The coordinator is re-evaluated inside the committed state transition. Inbound membership Commits must have the prior epoch's authenticated coordinator as their MLS sender.

A per-group control queue spans:

- proposal creation
- MLS Commit
- encrypted durable state
- retained Commit log
- Commit distribution
- Welcome distribution when adding a member

For a durable control transition, the encrypted transition record retains the target state, exact Commit, and any Welcome/invite before materialization. An interrupted write fences the live record. Reopen replays the retained write intent before allowing further sends; this does not make the underlying store's separate key writes physically atomic.

Local application sends use the same control queue so an application message
cannot enter a newly-created epoch before a new member's Welcome has completed.

Remote members remain independent MLS senders and do not route application
traffic through the coordinator.

## Removal and history

A Remove Commit advances the epoch and excludes the removed leaf from the new
TreeKEM state.

Once a local member processes its own removal it unsubscribes from the Newk
group delivery topic.

A removed member:

- cannot derive future epoch secrets
- cannot decrypt future group application messages
- cannot request Newk retained Commit catch-up from a current member

A newly added member joins at the Welcome epoch and is not given historical
receiver state for epochs before admission.

## Sender generations and resource bounds

Newk v1 explicitly configures the MLS retention owner:

- retained message generations per sender: 10
- retained historical epochs: 4
- maximum forward sender-ratchet steps: 200
- retained Newk Commit epochs for catch-up: 16
- pending private KeyPackages: 32

These are implementation policy defaults and may be lowered by a caller.

Duplicate application generations are rejected by MLS. Out-of-order generations
within retained bounds remain decryptable.

## Offline catch-up

Every accepted epoch Commit is retained by epoch, bounded by the Newk Commit
retention policy.

A returning current member may request Commits after its local epoch from
another current member and apply them sequentially.

The sync provider authenticates the requester through its transport address
against the provider's current MLS sovereign membership before returning
Commits.

Catch-up does not provide application-message history. Application history is a
separate application/storage concern.

## Persistence

Durable group use requires an explicit caller-owned 32-byte local storage
master key. It is never derived implicitly from the sovereign identity.

MLS group state, pending private KeyPackages, pending Welcome artifacts, and
retained Commit wire bytes are stored through a versioned
XSalsa20-Poly1305 envelope.

Per-record storage keys are HKDF-SHA-256 derived with
`newk/group/mls/v1/storage` and a scope/id-specific salt.

A successful local MLS state transition is persisted before its application
ciphertext or control result is externally committed.

An ambiguous persistence outcome makes the live group record unusable until it
is reopened from durable state.

## Secret custody

Normal Newk status, logs, events, public indexes, and package metadata must not
contain MLS private keys, epoch secrets, Secret Tree nodes, HPKE private keys,
or decrypted application payloads.

Pending private KeyPackages and live group state are kept on non-enumerable
service owners.

On service stop or explicit group close Newk overwrites reachable owned
`Uint8Array` state before dropping process references. JavaScript cannot
guarantee erasure of engine/provider copies.

## Accepted boundaries and deferred scope

The accepted implementation does not claim:

- formal audit of Newk group integration
- formal audit of the selected MLS library
- post-quantum MLS
- multiple-device Sesame-style identity/session selection
- Byzantine consensus over competing group administrators
- unlimited offline history
- guaranteed JavaScript secret erasure

Use Node 20.19+ for the selected MLS Node peer set (`@noble/ciphers@2.1.1` declares that engine floor). The published
Newk package therefore exposes `ts-mls@1.6.4` and
`@noble/ciphers@2.1.1` as optional peers rather than unconditional runtime
dependencies. Pairwise `newk/secure` keeps its accepted Noble v1 AES owner
under the `newk-noble-ciphers-v1` alias. Normal Newk installs do not pull the
MLS/Noble-v2 runtime and retain the Node >=16 package boundary.

Final Plan 03 acceptance included the explicit `newk/group` package/browser
runtime gate.

## Accepted Phase 06 evidence

Plan 03 acceptance proved at minimum:

- sovereign credential binding and forged-credential rejection
- group create
- Add + Welcome
- Remove and future exclusion
- empty update/rotation Commit
- multiple independent senders
- per-sender generation progression
- same-epoch reordering
- duplicate application rejection
- delayed prior-epoch message within retention
- expired prior-epoch rejection
- maximum forward-ratchet bound
- new member cannot decrypt pre-admission history
- removed member cannot decrypt future traffic
- duplicate Commit idempotence
- out-of-order Commit recovery without accepted-state poisoning
- concurrent coordinator mutations serialize into successive epochs
- lost Welcome retry without a second epoch
- retained-Commit offline catch-up
- removed-member catch-up refusal
- bounded pending KeyPackages and Commit log
- encrypted durable state reopen
- wrong storage key and ambiguous persistence behavior
- package isolation from normal Newk and `newk/secure`

## References

- IETF RFC 9420, The Messaging Layer Security (MLS) Protocol:
  https://www.rfc-editor.org/rfc/rfc9420
- `ts-mls@1.6.4`:
  https://github.com/LukaJCB/ts-mls/tree/v1.6.4
