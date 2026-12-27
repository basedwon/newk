# Consensus Service Contract

## Status

Plan 04 is complete and archived. Phases 01–07 are accepted, including
deterministic partition/crash/reorder coverage, persistence and snapshots,
membership changes, leader transfer, multi-group Newk hosting, and the optional
`newk/consensus` package boundary.

`lib/consensus/` is a reusable service seam above Newk transport. It does not
own transport retry, NKN behavior, browser coordination, discovery, or a
consensus algorithm.

A `ConsensusService` requires stable `nodeId` and `groupId`. Discovery may
suggest peers, but discovery is never membership truth. Raft persists committed
membership as consensus state; a discovered process may remain a non-voting
observer until a committed reconfiguration adds it.

## Protocol peer seam

Protocol messages are plain versioned envelopes. `correlationId` identifies the
logical request/proposal being answered; it is not a transport correlation.

```js
{
  version: 1,
  type: 'vote-request',
  groupId: 'orders',
  from: 'node-a',
  to: 'node-b',
  id: 'node-a:1',
  correlationId: 'proposal-7',
  sentAt: 0,
  payload: {},
}
```

An algorithm registers `routeProtocol(type, handler)` and gives the service a
small outbound peer `{ send(envelope): Promise<result> }`. It calls
`sendProtocol(type, payload, { to, correlationId })`; the returned envelope and
result preserve that correlation. Inbound adapters call `dispatch(envelope)`.
This is deliberately not a Newk, transport, or request/reply dependency.
Unknown, malformed, or wrong-group messages are rejected before an algorithm
handler runs.

## Durable store

The injected store exposes `load(groupId)` and
`save(groupId, state, expectedRevision)`. `save` requires
`expectedRevision` and atomically replaces one complete group state only when
it is the record's current revision; it rejects stale writes with
`consensus_store_revision_stale` without changing the record. The replacement's
`revision` must be exactly `expectedRevision + 1`. An implementation must never publish a partial update
of term, vote, log,
snapshot, commit/applied indexes, or proposal outcomes. Reads return a complete
prior state or `null`; returned objects must not share mutable state with the
store. `MemoryConsensusStore` is the deterministic reference implementation.
`ConsensusService` reloads after a stale store rejection and reports
`consensus_durable_state_stale` to its caller.

The current version 3 state is:

```js
{
  version: 3,
  revision: 0,
  term: 0,
  votedFor: null,
  membership: null,
  logBase: { index: 0, term: 0 },
  log: [],
  snapshot: null,
  commitIndex: 0,
  appliedIndex: 0,
  applied: [],
  proposals: [],
  stateMachineSnapshot: null,
}
```

Version 1 records migrate through the Phase 04 snapshot-frontier schema and
version 2 records migrate to version 3 with nullable membership. Once a
`RaftNode` starts a previously static group it durably records the initial
stable membership. Every shown top-level field is required on restored version
3 state. `revision`
is a monotonically increasing compare-and-swap fence: callers may replace a
full record only when it came from the current revision, and stale replacement
is rejected without changing the durable record. Production Raft paths use
transactional mutations rather than full-record replacement. Log indexes are
contiguous positive indexes starting at one. Each proposal is `{ ok: true, status, proposalId, idempotencyKey, correlationId,
command, submittedAt, result, resolvedAt }`: `correlationId` equals
`proposalId`; pending proposals have `result` and `resolvedAt` set to `null`;
resolved proposals have a result and finite `resolvedAt`. `submittedAt` is
finite. Each applied outcome is `{ index, result }`, with every positive index
through `appliedIndex` present in order. Malformed restored state rejects
startup with `consensus_store_state_invalid`. Future algorithm phases own
changes to term, vote, log, and snapshots. They read a clone through
`getDurableState()` and atomically replace a validated record through
`saveDurableState(state)`; they must not update individual fields through
separate store writes.

## Raft election and persistent voting

`RaftNode` (`lib/consensus/raft-node.js`) composes one `ConsensusService`
with durable committed membership. It owns follower/candidate/leader roles,
terms, votes, RequestVote, AppendEntries, follower repair, majority commit,
snapshots, joint-consensus reconfiguration, leader transfer, and operational
quorum state.

A node persists its complete durable record before exposing a new term, a
self-vote, or a granted remote vote in any protocol message. Terms only rise;
a higher-term RequestVote, AppendEntries, or response clears `votedFor` and
steps the node down. A candidate counts at most one granted vote from each
committed voter, including its persisted self-vote. Stable configurations
require one majority; joint configurations require simultaneous majorities of
both the old and new voter sets. Wrong-recipient, malformed, unknown-member,
and stale messages do not alter election state.

Election timers choose an inclusive timeout from configured minimum/maximum
bounds through an injected random source. A deterministic `SimClock` and seeded
`SimConsensusNetwork.random()` make the choices replayable. Every reset cancels
the prior timer and uses a generation gate; stopping cancels election and
heartbeat timers. Leaders send empty `append-entries` heartbeats, and valid
same-term heartbeats step candidates/leaders down. Split candidates retry on
later timeouts. Restarting a node reloads the service's atomically persisted
term and vote before participating again.

RequestVote grants only when the candidate's `(lastLogTerm, lastLogIndex)` is
lexicographically at least the receiver's tail. The current empty-heartbeat
phase reads the durable log tail but never mutates the log.

## Raft replicated log

A leader accepts `raft.propose(command, { idempotencyKey, proposalId })` only
while it is leader. The service atomically creates its pending proposal and one
immutable contiguous log entry. Entries contain a contiguous `index`, `term`, `command`,
`proposalId`, `idempotencyKey`, and `correlationId`; correlation equals the
proposal id. Reusing the same key and payload returns the stable proposal;
changing either identity or command is a collision.

AppendEntries carries `prevLogIndex`, `prevLogTerm`, contiguous entries,
`leaderCommit`, and an attempt token. Followers check the prefix before any
mutation, persist truncation/appends before success, and return a conflicting
term/index hint on failure. Leaders retain per-peer `nextIndex`, `matchIndex`,
and sent-attempt state, ignore stale/forged responses outside the sent prefix
or local tail, and use hints to retry until a slow or divergent follower catches
up.

A leader advances `commitIndex` only after a majority has replicated an entry
from its current term. It then applies entries in canonical index order. Each
replica persists application output and resolves its matching proposal in the
same durable mutation, so duplicate proposal retries retain a stable result.
Heartbeats propagate commit state; a recovered or formerly isolated follower
repairs from the canonical leader log. Terms, votes, logs, proposal outcomes,
and indexes are changed through service transactional mutations rather than
caller-held durable snapshots.

## Raft membership and operations

Membership uses the Raft joint-consensus transition rather than single-step
voter replacement:

```txt
stable old
  -> joint old + new
  -> stable new
```

The joint entry takes effect for voting, ReadIndex confirmation, replication,
and commit quorum as soon as a node appends it. An entry commits during this
phase only when both the old and new voter sets have their own majority. The
final stable entry is appended only after the joint configuration commits and
it is itself committed under the joint quorum. A leader recovering a committed
joint configuration resumes the stable-finalization step.

Membership entries live in the Raft log but are internal consensus records;
they never run through the application state machine. The durable group record
owns the currently committed configuration. Snapshots created after a
reconfiguration carry the membership at that snapshot frontier. A new or
removed process may remain alive as an observer, but an observer cannot
campaign or grant votes.

`raft.addNode(nodeId)`, `raft.removeNode(nodeId)`, and
`raft.changeMembership(members)` are leader operations. Reconfiguration starts
only from a stable configuration with the leader's prior log fully committed
and applied, and ordinary proposals are rejected while the membership
transition is active. Removing the current leader is legal only if the joint
and final configurations reach their required quorums; once the stable config
excluding it applies, it steps down and becomes an observer.

`raft.transferLeadership(target)` sends a `timeout-now` request only to an
up-to-date current voter. The target starts a new election in a higher term;
the previous leader steps down through ordinary term handling. This is an
operational handoff, not a special transport behavior.

Status exposes stable/joint configuration, committed voter list, leader,
quorum visibility, and an operational state of `healthy`, `degraded`,
`no-quorum`, `observer`, or `stopped`. Raft metrics include term, leader,
commit index, applied index, per-peer match indexes, and snapshot frontier.
Leader quorum health counts only current validated protocol responses inside
the election-timeout freshness window.

## Newk service and multi-group host

`newk/consensus` is the optional integration owner. Installing the plugin
attaches a callable `app.consensus` namespace without changing normal Newk
startup. One process may host any number of independent groups; each group owns
its own `ConsensusService`, `RaftNode`, application state machine, and
consensus-store instance.

All groups share one Newk route, `consensus/v1/protocol`. The host
demultiplexes by `groupId` and rejects any protocol envelope whose Raft
`from` identity differs from the Newk transport source. Group membership
therefore uses Newk peer addresses rather than an unrelated discovery alias.

Outbound Raft protocol messages are queued as one-way Newk casts. The host does
not wait for a remote handler to recursively answer while a local Raft
transition is held. Delivery failures are observable as `consensus:error`
events; Raft election/heartbeat/repair timing remains the algorithm's owner and
is not replaced by transport retry policy.

The public namespace exposes per-group `host`, `close`, `propose`,
`read`, `status`, `leader`, `membership`, `addNode`, `removeNode`,
`changeMembership`, `transferLeadership`, and `compact`. A process may be
a voter in one hosted group and a non-voting observer in another.

The integration accepts an explicit store instance per group or a
`storeFactory({ groupId, nodeId, newk })`. If neither is supplied it uses
`MemoryConsensusStore`. A durable provider must satisfy the consensus
`load/save(expectedRevision)` atomic revision contract. The ordinary Newk
Store facade is not automatically promoted into a Raft store without a
compare-and-swap guarantee.

## Proposals and state machine

`propose(command, { idempotencyKey, proposalId })` returns an immutable pending
proposal. Reusing a key with the same command and proposal id returns the
original proposal with `duplicate: true`; changing either is an
`consensus_idempotency_collision`. Its durable `correlationId` is its
`proposalId`. `resolveProposal(key, result, { correlationId })` accepts a
matching proposal id correlation and persists the immutable resolved outcome.
This phase makes no leader, quorum, ordering, durability, or liveness guarantee
beyond its store seam.

The state machine is called only by `applyCommitted(entry)`. Entries require
`committed: true` and the next positive index. Concurrent calls for the same
next index share one in-flight application. Repeating an already applied index
returns its saved result without calling `apply` again; gaps reject with
`consensus_committed_entry_out_of_order`. A state machine may implement
`snapshot()` and `restore(snapshot)`, exposed as `snapshotStateMachine()` and
`restoreStateMachine()`. The snapshot is persisted in the atomic group state. If a state-machine apply
succeeds but that atomic save fails, the running service retains an explicit
pending persistence outcome and retries only the save; it does not execute the
same entry again in that process. A crash across that boundary cannot promise
exactly-once application: until the Phase 04 crash protocol defines durable
recovery, application and effects must be idempotent by `(groupId, index)`
because recovery replays entries through `apply`. Restore alone is insufficient.

## Time and observability

Pass a logical `{ now() }` clock for deterministic simulations; `SimClock` is
the reference. Production may omit it and uses a non-deterministic wall-clock
fallback. Algorithms requiring replayable election/fault choices must inject a
seeded source such as `SimConsensusNetwork.random()` / `choice(values)`.

`status` snapshots expose lifecycle, identity, committed membership,
membership configuration, quorum health, and metrics. Raft snapshots add term,
leader, commit/applied indexes, peer match indexes, and snapshot frontier.
Events include `started`, `stopped`, `status`, `metrics`, `message`,
`rejected`, `proposal`, `proposal:duplicate`, `proposal:resolved`, and
`committed`.


## Acceptance assumptions and guarantees

Raft safety is tested independently of transport liveness. Deterministic
correctness covers partitions, dropped/duplicated/delayed/reordered messages,
leader loss, crash/restart, divergent logs, snapshot catch-up, and joint
membership changes. The Phase 07 seeded campaign continuously checks election
safety, log matching, leader completeness, and state-machine safety while those
faults are mixed over long logical runs.

Liveness requires the ordinary Raft timing assumptions: a stable majority of
the committed voter configuration must become mutually reachable for long
enough that one election timeout wins and heartbeat/replication traffic can
complete. No bounded progress claim is made while a majority is unavailable,
while faults remain permanently adversarial, or while network delay is
unbounded. A partition may temporarily expose an old isolated leader and a
newer-term majority leader; safety is term/quorum based, and healing must
converge the old leader to the newer term.

Stale reads are local applied-state reads and make no freshness claim.
Linearizable reads are leader-only, term-bound ReadIndex operations. They
require current quorum confirmation, step down or fail if leadership/term
changes, and apply through the confirmed commit frontier before returning.

Application effects outside the consensus store must remain idempotent by
`(groupId, index)`. Newk guarantees deterministic replay of committed
commands, but it cannot make an arbitrary external side effect exactly-once
across a process crash without cooperation from that effect owner.

The optional `newk/consensus` package boundary is physical and lazy. Normal
Node/browser Newk entries do not expose or load the consensus service. Other
algorithms may implement the same high-level service seam only when their
different ordering, quorum, read, durability, and liveness guarantees are
explicit rather than being described as Raft-equivalent.
