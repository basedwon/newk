# Newk Secure Messaging Protocol Contract

## Status

Plan 03 is accepted and archived. The optional `newk/secure` service plugin
integrates the accepted X3DH, Double Ratchet, and durable-state owners. Its
focused, broad, browser, live NKN, and package gates passed.

## Purpose

Newk secure messaging is an optional service above transport. Transport moves
bytes and preserves routing identity. Secure messaging owns pairwise secret
state, message encryption, replay resistance, skipped-message recovery, and
post-compromise ratchet behavior.

This contract harvests useful state-machine ideas from the archived ratchet
experiments without treating any archived cryptography as accepted.

## Threat model

The pairwise protocol is intended to protect message content against:

- passive network observers
- storage or relay operators that can read transported ciphertext
- replay, duplicate, delayed, and reordered ciphertext delivery
- later compromise of current ratchet state, to the extent earlier message
  keys and obsolete chain state were actually deleted
- a passive attacker that loses endpoint access and then observes a fresh
  uncompromised DH ratchet step

It does not claim protection against:

- an endpoint that remains actively compromised
- malicious code running inside an endpoint process
- compromise of the sovereign identity key sufficient to impersonate a peer
  when establishing a new session
- metadata analysis performed outside the encrypted message body/header
  contract
- guaranteed secret erasure by the JavaScript engine or storage medium
- post-quantum security in the initial pairwise implementation

"Forward secrecy" means deleted historical message keys are not derivable from
later chain state under the selected ratchet assumptions. "Post-compromise
recovery" means security can recover against a passive attacker only after the
attacker no longer controls an endpoint and fresh uncompromised DH material is
mixed into the root chain. No stronger claim is made.

## Preserved archive signal

The archived experiments correctly identified several durable protocol
requirements:

- distinct root, sending-chain, and receiving-chain keys
- per-message symmetric-key ratcheting
- fresh DH ratchet keys
- message counters `N` and previous-chain counter `PN`
- bounded storage of skipped message keys
- one-time use and deletion of skipped keys after successful decrypt
- out-of-order delivery as a first-class case
- authenticated peer key material during session establishment

The archive is not implementation truth. In particular, direct string
concatenation of secret material, secret logging, ad-hoc KDF inputs, competing
ratchet variants, and unversioned ciphertext formats are rejected.

## Pairwise ratchet algorithm

The first pairwise implementation follows the classical Double Ratchet state
machine from the current Signal specification.

State:

- `DHs`: local X25519 ratchet key pair
- `DHr`: remote X25519 ratchet public key
- `RK`: 32-byte root key
- `CKs`, `CKr`: 32-byte sending and receiving chain keys
- `Ns`, `Nr`: sending and receiving message counters
- `PN`: previous sending-chain length
- `MKSKIPPED`: bounded skipped-message-key map keyed by ratchet public key
  plus message number

A message key is derived once, used once, then discarded. A received new
ratchet public key performs the standard two root-KDF steps: one to establish
the new receiving chain, then one with a fresh local DH key to establish the
new sending chain.

Decrypt state changes are transactional. Authentication or structural failure
discards the candidate state update.

## Primitive suite

The initial classical ratchet selects:

- DH: X25519
- X25519/XEdDSA owner: `curve25519-js@0.0.4`
- sovereign Ed25519 signing owner: `tweetnacl@1.0.3`
- SHA-256/HMAC/HKDF owner: `@noble/hashes@1.8.0`
- root KDF: HKDF-SHA-256
- chain KDF: HMAC-SHA-256 with separate constant inputs for message-key and
  next-chain-key derivation
- root key, chain key, and message key length: 32 bytes
- message encryption: the Signal Double Ratchet recommended
  AES-256-CBC + HMAC-SHA-256 construction, with the message key expanded by
  HKDF-SHA-256 into a 32-byte encryption key, 32-byte authentication key, and
  16-byte IV
- authentication tag: full 32-byte HMAC-SHA-256; no truncation
- message-cipher implementation remains a Phase 03 owner; it must preserve one
  browser/Node byte contract and the selected AES/HMAC construction

No caller may invoke TweetNaCl, Curve25519, HKDF, HMAC, or the message cipher
directly outside the secure-crypto owner.

## Domains and associated data

Every durable derivation domain is versioned and ASCII-labelled. Initial names:

- root KDF info: `newk/secure/pairwise/v1/root`
- message encryption KDF info: `newk/secure/pairwise/v1/message`

The chain KDF uses separate constant inputs for message-key and next-chain-key
outputs as required by the Double Ratchet construction.

Associated data must bind, at minimum:

- protocol version
- session identifier
- sender sovereign identity public key/address
- recipient sovereign identity public key/address
- canonical ratchet header

Associated data and header bytes use one canonical binary encoder. Generic
object stringification is forbidden.

## Header contract

The classical pairwise header contains:

- protocol version
- session identifier
- sender ratchet public key
- `pn`
- `n`

The header is authenticated as associated data. Header encryption is deferred;
the initial contract does not claim metadata hiding.

The v1 header is exactly 73 bytes: one version byte, 32-byte session ID,
32-byte X25519 ratchet public key, unsigned 32-bit big-endian `pn`, and
unsigned 32-bit big-endian `n`. Session IDs are SHA-256 over the versioned
canonical bootstrap core. Complete message-cipher vectors remain a Phase 03
gate before the full secure-message wire format is called stable.

## Skip, replay, and resource bounds

`MAX_SKIP` is 1000 in v1 and caps both derivation work and retained skipped
keys.

A skipped message key:

- is indexed by ratchet public key plus message number
- may decrypt at most one accepted ciphertext
- is deleted immediately after successful use
- is never restored by replay

A message beyond the configured skip bound fails without advancing accepted
state.

## Identity and key separation

Newk sovereign Ed25519 signing identity authenticates the peer/session binding.
Ratchet X25519 keys are separate encryption/DH material. The implementation must
not reuse the Ed25519 signing secret directly as an X25519 ratchet private key
or derive both purposes through the same unlabelled branch.

No private identity key, DH private key, root key, chain key, message key,
plaintext, or decrypted payload may appear in normal logs, diagnostics, status,
errors, or public serialization.

## Persistence contract

Durable ratchet persistence is a versioned encrypted local-state owner, not
part of the peer wire protocol.

The Phase 04 contract is:

- one complete accepted ratchet state per session is the atomic persistence unit
- the state record includes root/chain state, DH state, counters, bounded
  skipped keys, replay window, receive-event index, and ratchet-key generation
  index
- the stored JSON-visible envelope contains only version, algorithm, nonce, and
  ciphertext
- state ciphertext uses TweetNaCl XSalsa20-Poly1305 `secretbox`
- the caller supplies a separate 32-byte local storage master key
- a per-session storage key is derived with HKDF-SHA-256 using the session ID
  and `newk/secure/ratchet-storage/v1`
- the storage master key is never derived implicitly from sovereign identity
- a fresh 24-byte nonce is generated for every normal save
- send state is persisted before ciphertext may be returned to its caller
- receive state is persisted after successful authentication but before
  plaintext may be returned to its caller
- failed authentication does not persist candidate receive state
- any ambiguous persistence outcome fails the live wrapper closed and requires
  reopening from durable state before further ratchet work

A restart must never roll back to a state that reuses an already-consumed
message key. A committed-but-unreturned send may consume a message key without
delivering its ciphertext; that is an acceptable safety loss. Reusing that key
is not.

Skipped-message keys remain bounded by `MAX_SKIP` and are additionally deleted
after a deterministic number of accepted receive events. The v1 default
retention is 1000 receive events. The replay ledger is also bounded; the v1
default window is 2048 accepted message identifiers.

These deletion policies are deterministic rather than wall-clock based so peers
using the same implementation do not gain avoidable timing fingerprints.

## Initial key agreement

The classical pairwise bootstrap uses X3DH with X25519:

- each side has a dedicated X3DH identity key distinct from sovereign Ed25519
  signing identity
- the receiver publishes a signed X25519 prekey plus an optional one-time prekey
- the sovereign Ed25519 identity attests the X3DH identity and prekey bundle
- the initiator verifies that bundle against the expected sovereign peer before
  deriving any accepted session state
- the initiator derives DH1/DH2/DH3 and optional DH4, then HKDF-SHA-256 over
  `0xff * 32 || DH1 || DH2 || DH3 [|| DH4]`, zero salt, and
  `newk/secure/x3dh/v1`
- the responder derives the same 32-byte root secret
- one-time prekeys are consumed once; bootstrap IDs are replay-tracked
- the X3DH shared secret seeds the Double Ratchet; it is not used as a reusable
  application encryption key

Sovereign Ed25519 and X25519/X3DH material are deliberately separate. The
implementation does not convert the sovereign signing secret into the X3DH
identity key.

The accepted pairwise bootstrap now proves possession of compatible ratchet
state before either side reports connection success. The initiator sends the
first Double-Ratchet-encrypted bootstrap confirmation; the responder decrypts
it and returns an encrypted ratchet acknowledgement. A plaintext transport
acknowledgement alone cannot establish the secure session.

One-time prekeys are reserved when a service bundle publishes them so concurrent
initiators are not handed the same OTK. Once the finite OTK pool is unavailable,
the valid three-DH X3DH path remains available.

## Deferred scope

The following remain outside the first pairwise engine:

- post-quantum or Triple Ratchet construction
- encrypted Double Ratchet headers
- multi-device Sesame-style session selection
- multi-peer/group epoch ratchet
- attachment/file encryption policy

Group security remains Phase 06 and is a distinct protocol owner, not a
pairwise-ratchet loop over every member.

## Acceptance vectors required before stable v1

The implementation must eventually prove:

- deterministic root/chain/message-key vectors
- Alice/Bob initialization and bidirectional exchange
- multiple messages in one chain
- DH ratchet transition in both directions
- delayed and reordered messages
- skipped-key one-time use
- duplicate/replay rejection
- `MAX_SKIP` refusal without accepted state mutation
- one-byte header, ciphertext, and tag corruption
- wrong-peer associated-data failure
- failed decrypt rollback
- persistence/restart without key reuse
- browser/Node byte-for-byte interoperability
- absence of secret fields in status/log/public persistence surfaces

## References

- Signal, The Double Ratchet Algorithm, Revision 4 (2025-11-04):
  https://signal.org/docs/specifications/doubleratchet/
- Signal, The X3DH Key Agreement Protocol, Revision 1 (2016-11-04):
  https://signal.org/docs/specifications/x3dh/
