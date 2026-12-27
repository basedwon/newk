# Addressed Newk integration

Use `Newk.NknTransport` for known peers. A basic connection needs an independent high-entropy transport seed and its peer's exact Newk/NKN address, not a wallet or a subscription. Disable pubsub and RTC for this use. SDK-backed NKN remains the default when NKN is selected; the browser/native export is the explicit SDK-free alternative. The facade's default transport when none is selected remains memory.

```js
// Node. In a Vite browser use `import Newk from 'newk/browser'`.
const Newk = require('newk')
const peer = await Newk.init({
  transport: Newk.NknTransport,
  seed: transportSeedHex, // private random 32 bytes, hex; not a public ID
  autoStart: false,
  pubsub: false,
  rtc: false,
  numSubClients: 1,
  maxSubClients: 1,
  maxPendingSends: 8,
  authenticatedReplies: true,
  authorizeInbound: ({ src, action }) => allowed(src, action),
})
const dispose = peer.route('example/read', async (input, msg, ctx) => {
  // ctx.src is the encrypted provider envelope source, never a body claim.
  return readWithinScope(ctx.src, input)
})
try {
  await peer.start()
  const status = peer.transport.getStatus()
  if (status.sendable) {
    await peer.send(remoteAddress, 'example/read', { key: 'a' }, {
      requestTimeoutMs: 8000, signal,
    })
  }
} finally {
  dispose()
  await peer.stop()
}
```

- **Trust.** Use exact pinned Newk addresses from your own trusted exchange, then enforce your own Account/Device/Node policy and expiry inside routes. NKN encryption authenticates the Ed25519 key in the carrier source; identifier/subclient prefixes are routing labels, not independent principals. For admission use one canonical pinned address per transport key (prefer the bare lowercase 64-hex NKN public key for a new binding), and do not let the same key acquire multiple admission identities. An optional `authorizeInbound` must return exactly `true` on success; it runs before route execution and before a pending or cached reply is released. This is an address-level gate, not a replacement for request credential validation or commit-time authorization. Revocation cannot undo an operation already applied.
- **Authenticated replies.** Set `authenticatedReplies: true` for both product endpoints. It requires a fresh capability on request/reply frames, carried only inside the NKN encrypted request, and verifies the response MAC over the encoded reply and Newk message ID. This closes the SDK API gap where resolution gives Newk only packet-correlated bytes. Never mark a plain legacy response as authenticated. Protected senders must use the replacement on the receiving end; no automatic downgrade. Casts are encrypted, without a peer/application acknowledgement. `cast()` resolving does not prove delivery or authorization. Use request/reply when an application receipt matters.
- **SDK MultiClient.** `nkn-sdk@1.3.6` suppresses duplicate *provider packet* IDs in its MultiClient before calling Newk, without an application-visible sender-scoped key. An ordinary Newk send does not expose that packet ID and uses a fresh provider ID for each attempt. For the initial protected profile use the SDK's single-client class as in the example, or select the explicit native client. Do not treat the SDK MultiClient path as denial-of-service isolation.
- **Discovery.** Exchange opaque locators in the application's existing private invitation or peer directory. A minimal admitted `ping` checks current remote availability; local `getStatus().sendable` means a provider route is ready, not that a specific peer or its writer is available. Use `peer.on('state', fn)` with matching `off()` for connection status. Announce neither Accounts nor enrollment/session secrets. NKN subscribe/unsubscribe are on-chain operations; addressed mode never invokes them.
- **Bounds.** `Uint8Array`/`ArrayBuffer` and plain MessagePack-encodable records are supported. `maxFrameBytes` defaults to 1,000,000 application frame bytes, including metadata and reply proof. Reject oversized data; page/chunk upstream instead of expecting automatic large-message transfer. `maxPendingSends` and `maxPendingInbound` default to 64 and 128; reduce to the product limits. A `signal` or `requestTimeoutMs` (default 20s including readiness and retry) ends the local wait. A provider send which cannot be interrupted retains its capacity slot until settlement. Neither cancellation nor timeout proves a remote write wasn't applied.
- **Identity and retries.** Each independent send gets a fresh random logical message ID, including sends in the same millisecond. Internal retries transmit identical Newk bytes with new provider packet IDs. Optionally supply a stable `msgId` and immutable payload for reissuing the same authorized logical request. Use a new ID for a different operation; reusing an ID for a changed payload/correlation/reply mode is rejected. Pending duplicates share one execution. Completed replies are retained in bounded memory by source and ID (default 60s, 2,000 IDs, 16 MiB reply bytes); byte pressure can evict reply data while retaining execution identity. Eviction, expiry or process death ends this transport guarantee. Keep durable product operation IDs, fingerprints, outcome reconciliation and writer fencing where they already live; never blindly resubmit an unknown write as a new operation.
- **Ownership.** Start a facade once per carrier owner. Repeated start/reconnect joins connection work; stop aborts local waiters and fences late startup. Unbind only owned routes/listeners, stop only a facade your adapter created, and retain the existing transport when no Newk mode is selected. Native browser viability and SDK default do not establish live provider reachability; stage using deterministic endpoints before owned target testing.

See [`examples/addressed.js`](../examples/addressed.js) for a minimal addressed facade constructor. It does not initiate network access at import or construction.
