// test/integration/group-mls.test.js

const { expect } = require('chai')
const {
  bytesToHex,
} = require('../../lib/bytes')
const {
  makeApp,
  makeApps,
  byAddress,
  createGroup,
  addAll,
  stopAll,
  service,
  capturePublishes,
} = require('../helpers/group')

async function reject(promise, pattern) {
  let err = null
  try {
    await promise
  } catch (cause) {
    err = cause
  }
  expect(err).to.be.an('error')
  if (pattern)
    expect(err.message).to.match(pattern)
  return err
}

describe('group / RFC 9420 MLS integration', () => {
  it('creates a one-member group at epoch zero', async () => {
    const apps = await makeApps(
      ['mls-create-a'],
      'mls-create',
    )
    const [alice] = apps

    const created =
      await alice.group.create()

    expect(created.epoch).to.equal(0)
    expect(created.members).to.deep.equal([
      alice.identity.getAddr(),
    ])
    expect(created.coordinator).to.equal(
      alice.identity.getAddr(),
    )
    expect(created.active).to.equal(true)
    expect(created.durable).to.equal(true)

    await stopAll(apps)
  })
  it('adds a member with a Welcome and advances the epoch', async () => {
    const apps = await makeApps(
      ['mls-add-a', 'mls-add-b'],
      'mls-add',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others

    await owner.group.add(
      groupId,
      bob.identity.getAddr(),
    )

    const a =
      await owner.group.status(groupId)
    const b =
      await bob.group.status(groupId)

    expect(a.epoch).to.equal(1)
    expect(b.epoch).to.equal(1)
    expect(a.members).to.deep.equal(
      b.members,
    )
    expect(a.members).to.have.length(2)

    await stopAll(apps)
  })
  it('delivers one MLS ciphertext to every group peer', async () => {
    const apps = await makeApps(
      [
        'mls-fanout-a',
        'mls-fanout-b',
        'mls-fanout-c',
      ],
      'mls-fanout',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )

    const seen = new Map()
    for (const app of others) {
      app.group.route(
        'chat/group',
        async (data, msg, ctx) => {
          seen.set(
            app.identity.getAddr(),
            {
              data,
              from: ctx.groupPeer,
              epoch: ctx.groupEpoch,
            },
          )
          return true
        },
      )
    }

    const out = await owner.group.send(
      groupId,
      'chat/group',
      {
        text: 'hello group',
      },
    )

    expect(out.deliveries).to.have.length(2)
    expect(seen.size).to.equal(2)
    for (const value of seen.values()) {
      expect(value.data.text).to.equal(
        'hello group',
      )
      expect(value.from).to.equal(
        owner.identity.getAddr(),
      )
      expect(value.epoch).to.equal(2)
    }

    await stopAll(apps)
  })
  it('supports multiple independent group senders', async () => {
    const apps = await makeApps(
      [
        'mls-senders-a',
        'mls-senders-b',
        'mls-senders-c',
      ],
      'mls-senders',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )

    const [bob, carol] = others
    const seen = []
    owner.group.route(
      'chat/from-peer',
      async (data, msg, ctx) => {
        seen.push({
          value: data.value,
          from: ctx.groupPeer,
          generation:
            ctx.groupGeneration,
        })
        return true
      },
    )

    await bob.group.send(
      groupId,
      'chat/from-peer',
      {
        value: 'bob',
      },
    )
    await carol.group.send(
      groupId,
      'chat/from-peer',
      {
        value: 'carol',
      },
    )

    expect(
      seen.map(item => item.value)
        .sort(),
    ).to.deep.equal([
      'bob',
      'carol',
    ])
    expect(
      new Set(
        seen.map(item => item.from),
      ).size,
    ).to.equal(2)

    await stopAll(apps)
  })
  it('rejects ordinary insecure calls to a group-only route', async () => {
    const apps = await makeApps(
      ['mls-route-a', 'mls-route-b'],
      'mls-route',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    bob.group.route(
      'group/only',
      async () => true,
    )

    await reject(
      owner.send(
        bob.identity.getAddr(),
        'group/only',
        {},
      ),
      /group context/i,
    )

    await stopAll(apps)
  })
  it('validates group application schema before encrypting', async () => {
    const apps = await makeApps(
      ['mls-schema-a', 'mls-schema-b'],
      'mls-schema',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )

    await reject(
      owner.group.send(
        groupId,
        'schema/test',
        {
          count: 'wrong',
        },
        {
          schema: {
            count: 'number',
          },
        },
      ),
      /invalid field type/i,
    )

    await stopAll(apps)
  })
  it('rotates a group epoch without changing membership', async () => {
    const apps = await makeApps(
      ['mls-rotate-a', 'mls-rotate-b'],
      'mls-rotate',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )
    const before =
      await owner.group.members(groupId)

    const rotated =
      await owner.group.rotate(groupId)

    expect(rotated.epoch).to.equal(2)
    expect(rotated.members).to.deep.equal(
      before,
    )
    expect(
      (await bob.group.status(groupId))
        .epoch,
    ).to.equal(2)

    await stopAll(apps)
  })
  it('removes a member and excludes it from later epochs', async () => {
    const apps = await makeApps(
      [
        'mls-remove-a',
        'mls-remove-b',
        'mls-remove-c',
      ],
      'mls-remove',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )
    const removed = others[0]
    const remaining = others[1]

    await owner.group.remove(
      groupId,
      removed.identity.getAddr(),
    )

    const removedStatus =
      await removed.group.status(groupId)
    expect(removedStatus.active).to.equal(
      false,
    )
    expect(removedStatus.state).to.equal(
      'removedFromGroup',
    )
    expect(
      (
        await owner.group.members(groupId)
      ).includes(
        removed.identity.getAddr(),
      ),
    ).to.equal(false)

    const subscribers =
      await owner.getSubscribers(
        service(owner).topic(groupId),
        {
          withMeta: false,
        },
      )
    expect(subscribers).to.not.include(
      removed.identity.getAddr(),
    )
    expect(subscribers).to.include(
      remaining.identity.getAddr(),
    )
    expect(
      service(removed)
        .records.get(groupId)
        .subscribed,
    ).to.equal(false)

    let seen = null
    remaining.group.route(
      'after/remove',
      async data => {
        seen = data.value
        return true
      },
    )
    await owner.group.send(
      groupId,
      'after/remove',
      {
        value: 'safe',
      },
    )
    expect(seen).to.equal('safe')

    await stopAll(apps)
  })
  it('prevents a removed member from decrypting a later epoch', async () => {
    const apps = await makeApps(
      [
        'mls-remove-proof-a',
        'mls-remove-proof-b',
        'mls-remove-proof-c',
      ],
      'mls-remove-proof',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )
    const removed = others[0]

    await owner.group.remove(
      groupId,
      removed.identity.getAddr(),
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'after/remove-proof',
      {
        value: 'future',
      },
    )
    capture.restore()

    expect(capture.messages).to.have.length(1)
    await reject(
      service(removed).acceptWire(
        {
          groupId,
          message:
            capture.messages[0],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
    )

    await stopAll(apps)
  })
  it('does not give a new member access to historical epochs', async () => {
    const apps = await makeApps(
      [
        'mls-history-a',
        'mls-history-b',
        'mls-history-c',
      ],
      'mls-history',
    )
    const ordered = byAddress(apps)
    const owner = ordered[0]
    const bob = ordered[1]
    const carol = ordered[2]
    const created =
      await owner.group.create()
    const groupId = created.groupId

    await owner.group.add(
      groupId,
      bob.identity.getAddr(),
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'history/old',
      {
        value: 'before-carol',
      },
    )
    capture.restore()
    const old =
      capture.messages[0]

    await owner.group.add(
      groupId,
      carol.identity.getAddr(),
    )

    await reject(
      service(carol).acceptWire(
        {
          groupId,
          message: old,
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
      /epoch|old|decrypt|validate/i,
    )

    await stopAll(apps)
  })
  it('decrypts a delayed message from a retained prior epoch', async () => {
    const apps = await makeApps(
      ['mls-delay-a', 'mls-delay-b'],
      'mls-delay',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const seen = []
    bob.group.route(
      'delay/old',
      async data => {
        seen.push(data.value)
        return true
      },
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'delay/old',
      {
        value: 'epoch-one',
      },
    )
    capture.restore()

    await owner.group.rotate(groupId)
    await service(bob).acceptWire(
      {
        groupId,
        message:
          capture.messages[0],
      },
      {
        src:
          owner.identity.getAddr(),
      },
    )

    expect(seen).to.deep.equal([
      'epoch-one',
    ])

    await stopAll(apps)
  })
  it('decrypts same-sender messages out of order', async () => {
    const apps = await makeApps(
      ['mls-order-a', 'mls-order-b'],
      'mls-order',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )
    const seen = []
    bob.group.route(
      'order/test',
      async data => {
        seen.push(data.n)
        return true
      },
    )

    const capture =
      capturePublishes(owner)
    for (let n = 0; n < 3; n++) {
      await owner.group.send(
        groupId,
        'order/test',
        {
          n,
        },
      )
    }
    capture.restore()

    for (const index of [2, 0, 1]) {
      await service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[index],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      )
    }

    expect(seen).to.deep.equal([
      2,
      0,
      1,
    ])

    await stopAll(apps)
  })
  it('rejects a generation beyond the configured forward bound', async () => {
    const apps = await makeApps(
      ['mls-bound-a', 'mls-bound-b'],
      'mls-bound',
      {
        default: {
          group: {
            maxForwardSteps: 2,
          },
        },
      },
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    for (let n = 0; n < 4; n++) {
      await owner.group.send(
        groupId,
        'bound/test',
        {
          n,
        },
      )
    }
    capture.restore()

    await reject(
      service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[3],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
    )

    const accepted =
      await service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[0],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      )
    expect(accepted.ok).to.equal(true)

    await stopAll(apps)
  })
  it('rejects an exact replay of an accepted application message', async () => {
    const apps = await makeApps(
      ['mls-replay-a', 'mls-replay-b'],
      'mls-replay',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'replay/test',
      {
        value: 1,
      },
    )
    capture.restore()
    const message =
      capture.messages[0]

    await service(bob).acceptWire(
      {
        groupId,
        message,
      },
      {
        src:
          owner.identity.getAddr(),
      },
    )
    await reject(
      service(bob).acceptWire(
        {
          groupId,
          message,
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
    )

    await stopAll(apps)
  })
  it('rejects MLS ciphertext mutation without state poisoning', async () => {
    const apps = await makeApps(
      ['mls-tamper-a', 'mls-tamper-b'],
      'mls-tamper',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'tamper/test',
      {
        value: 1,
      },
    )
    await owner.group.send(
      groupId,
      'tamper/test',
      {
        value: 2,
      },
    )
    capture.restore()

    const changed =
      new Uint8Array(
        capture.messages[0],
      )
    changed[
      changed.length - 1
    ] ^= 1

    await reject(
      service(bob).acceptWire(
        {
          groupId,
          message: changed,
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
    )

    const next =
      await service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[1],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      )
    expect(next.ok).to.equal(true)

    await stopAll(apps)
  })
  it('selects the lowest sovereign member as coordinator', async () => {
    const apps = await makeApps(
      [
        'mls-coord-a',
        'mls-coord-b',
        'mls-coord-c',
      ],
      'mls-coord',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )

    const addresses =
      apps.map(app => {
        return app.identity.getAddr()
      }).sort()

    for (const app of apps) {
      expect(
        await app.group.coordinator(
          groupId,
        ),
      ).to.equal(addresses[0])
    }

    await stopAll(apps)
  })
  it('rejects membership mutation by a non-coordinator', async () => {
    const apps = await makeApps(
      ['mls-control-a', 'mls-control-b'],
      'mls-control',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [other] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const err = await reject(
      other.group.rotate(groupId),
      /coordinator/i,
    )
    expect(err.code).to.equal(
      'mls_not_coordinator',
    )

    await stopAll(apps)
  })
  it('serializes concurrent coordinator adds', async () => {
    const apps = await makeApps(
      [
        'mls-concurrent-a',
        'mls-concurrent-b',
        'mls-concurrent-c',
      ],
      'mls-concurrent',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)

    await Promise.all(
      others.map(peer => {
        return owner.group.add(
          groupId,
          peer.identity.getAddr(),
        )
      }),
    )

    const status =
      await owner.group.status(groupId)
    expect(status.epoch).to.equal(2)
    expect(status.members).to.have.length(3)

    for (const app of apps) {
      expect(
        (await app.group.status(groupId))
          .epoch,
      ).to.equal(2)
    }

    await stopAll(apps)
  })
  it('catches an offline member up through retained commits', async () => {
    const apps = await makeApps(
      ['mls-catchup-a', 'mls-catchup-b'],
      'mls-catchup',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    await bob.group.close(groupId)
    await owner.group.rotate(groupId)
    await owner.group.rotate(groupId)

    expect(
      (await owner.group.status(groupId))
        .epoch,
    ).to.equal(3)

    const caught =
      await bob.group.catchUp(groupId)
    expect(caught.epoch).to.equal(3)
    expect(caught.active).to.equal(true)

    await stopAll(apps)
  })
  it('denies commit-log catch-up to a removed member', async () => {
    const apps = await makeApps(
      [
        'mls-sync-deny-a',
        'mls-sync-deny-b',
        'mls-sync-deny-c',
      ],
      'mls-sync-deny',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )
    const removed = others[0]

    await owner.group.remove(
      groupId,
      removed.identity.getAddr(),
    )

    const err = await reject(
      removed.send(
        owner.identity.getAddr(),
        'group/v1/sync',
        {
          groupId,
          fromEpoch: 0,
        },
      ),
      /current member/i,
    )
    expect(err.code).to.equal(
      'mls_not_member',
    )

    await stopAll(apps)
  })
  it('bounds the retained commit log', async () => {
    const apps = await makeApps(
      ['mls-log-a', 'mls-log-b'],
      'mls-log',
      {
        default: {
          group: {
            retainCommitEpochs: 2,
          },
        },
      },
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    await addAll(
      owner,
      groupId,
      others,
    )

    await owner.group.rotate(groupId)
    await owner.group.rotate(groupId)
    await owner.group.rotate(groupId)

    const entries =
      await service(owner)
        .readLogs(groupId, -1)
    expect(entries).to.have.length(2)
    expect(
      entries.map(item => item.epoch),
    ).to.deep.equal([3, 4])

    await stopAll(apps)
  })
  it('reopens durable MLS state after Newk restart', async () => {
    const dataA = new Map()
    const dataB = new Map()
    const registry = 'mls-restart'
    const alice = await makeApp(
      'mls-restart-a',
      registry,
      {
        data: dataA,
      },
    )
    const bob = await makeApp(
      'mls-restart-b',
      registry,
      {
        data: dataB,
      },
    )
    const apps = [alice, bob]
    const ordered = byAddress(apps)
    const owner = ordered[0]
    const other = ordered[1]
    const ownerData =
      owner === alice
        ? dataA
        : dataB
    const ownerId =
      owner.identity.id

    const created =
      await owner.group.create()
    const groupId = created.groupId
    await owner.group.add(
      groupId,
      other.identity.getAddr(),
    )

    await owner.stop()
    const reopened = await makeApp(
      ownerId,
      registry,
      {
        data: ownerData,
      },
    )

    const status =
      await reopened.group.status(groupId)
    expect(status.epoch).to.equal(1)
    expect(status.members).to.have.length(2)

    await stopAll([
      reopened,
      other,
    ])
  })
  it('accepts an exact duplicate membership Commit idempotently', async () => {
    const apps = await makeApps(
      ['mls-commit-dupe-a', 'mls-commit-dupe-b'],
      'mls-commit-dupe',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    await owner.group.rotate(groupId)
    capture.restore()
    const commit =
      capture.messages[0]

    const first =
      await service(bob).acceptWire(
        {
          groupId,
          message: commit,
        },
        {
          src:
            owner.identity.getAddr(),
        },
      )
    const second =
      await service(bob).acceptWire(
        {
          groupId,
          message: commit,
        },
        {
          src:
            owner.identity.getAddr(),
        },
      )

    expect(first.epoch).to.equal(2)
    expect(second.duplicate).to.equal(true)
    expect(second.epoch).to.equal(2)

    await stopAll(apps)
  })
  it('recovers after a future Commit arrives first', async () => {
    const apps = await makeApps(
      ['mls-commit-order-a', 'mls-commit-order-b'],
      'mls-commit-order',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    await owner.group.rotate(groupId)
    await owner.group.rotate(groupId)
    capture.restore()

    await reject(
      service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[1],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
    )

    expect(
      (await bob.group.status(groupId))
        .epoch,
    ).to.equal(1)

    await service(bob).acceptWire(
      {
        groupId,
        message:
          capture.messages[0],
      },
      {
        src:
          owner.identity.getAddr(),
      },
    )
    await service(bob).acceptWire(
      {
        groupId,
        message:
          capture.messages[1],
      },
      {
        src:
          owner.identity.getAddr(),
      },
    )

    expect(
      (await bob.group.status(groupId))
        .epoch,
    ).to.equal(3)

    await stopAll(apps)
  })
  it('retries a lost Welcome without creating another epoch', async () => {
    const apps = await makeApps(
      ['mls-welcome-a', 'mls-welcome-b'],
      'mls-welcome',
    )
    const ordered = byAddress(apps)
    const owner = ordered[0]
    const bob = ordered[1]
    const created =
      await owner.group.create()
    const groupId = created.groupId
    const send =
      owner.send.bind(owner)
    let lose = true

    owner.send =
      async (peer, action, data, opts) => {
        const reply =
          await send(
            peer,
            action,
            data,
            opts,
          )
        if (
          lose &&
          action ===
            'group/v1/welcome'
        ) {
          lose = false
          throw new Error(
            'simulated lost Welcome acknowledgement',
          )
        }
        return reply
      }

    await reject(
      owner.group.add(
        groupId,
        bob.identity.getAddr(),
      ),
      /lost Welcome/i,
    )
    expect(
      (await owner.group.status(groupId))
        .epoch,
    ).to.equal(1)
    expect(
      (await bob.group.status(groupId))
        .epoch,
    ).to.equal(1)

    const retried =
      await owner.group.add(
        groupId,
        bob.identity.getAddr(),
      )
    expect(retried.epoch).to.equal(1)
    expect(
      (await owner.group.status(groupId))
        .epoch,
    ).to.equal(1)

    await stopAll(apps)
  })
  it('expires old epoch receive state at the configured bound', async () => {
    const apps = await makeApps(
      ['mls-epoch-bound-a', 'mls-epoch-bound-b'],
      'mls-epoch-bound',
      {
        default: {
          group: {
            retainEpochs: 1,
          },
        },
      },
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    await addAll(
      owner,
      groupId,
      others,
    )

    const capture =
      capturePublishes(owner)
    await owner.group.send(
      groupId,
      'epoch/bound',
      {
        value: 'old',
      },
    )
    capture.restore()

    await owner.group.rotate(groupId)
    await owner.group.rotate(groupId)

    await reject(
      service(bob).acceptWire(
        {
          groupId,
          message:
            capture.messages[0],
        },
        {
          src:
            owner.identity.getAddr(),
        },
      ),
      /epoch|old/i,
    )

    await stopAll(apps)
  })
  it('fails closed on uncertain MLS persistence', async () => {
    const apps = await makeApps(
      ['mls-persist-fail-a'],
      'mls-persist-fail',
    )
    const [alice] = apps
    const created =
      await alice.group.create()
    const groupService =
      service(alice)
    const save =
      groupService.stateStore.save.bind(
        groupService.stateStore,
      )
    let fail = true

    groupService.stateStore.save =
      async (...args) => {
        const out = await save(...args)
        if (
          fail &&
          args[0] === 'state'
        ) {
          fail = false
          throw new Error(
            'simulated ambiguous MLS write',
          )
        }
        return out
      }

    await reject(
      alice.group.send(
        created.groupId,
        'persist/fail',
        {
          value: 1,
        },
      ),
      /reopen required/i,
    )

    const record =
      groupService.records.get(
        created.groupId,
      )
    expect(record.reopenRequired).to.equal(true)
    expect(record.state).to.equal(null)

    groupService.stateStore.save = save
    const reopened =
      await alice.group.status(
        created.groupId,
      )
    expect(reopened).to.be.an('object')

    await stopAll(apps)
  })
  it('fences Commit delivery until its durable record recovers', async () => {
    const apps = await makeApps(
      ['mls-commit-fence-a'],
      'mls-commit-fence',
    )
    const [alice] = apps
    const created =
      await alice.group.create()
    const groupService =
      service(alice)
    const save =
      groupService.stateStore.save.bind(
        groupService.stateStore,
      )
    const capture = capturePublishes(alice)
    let fail = true

    groupService.stateStore.save =
      async (...args) => {
        if (fail && args[0] === 'log') {
          fail = false
          throw new Error(
            'simulated Commit log failure',
          )
        }
        return save(...args)
      }

    await reject(
      alice.group.rotate(created.groupId),
      /reopen required/i,
    )
    expect(capture.messages).to.have.length(0)

    groupService.stateStore.save = save
    const recovered =
      await alice.group.status(created.groupId)
    expect(recovered.epoch).to.equal(1)
    expect(
      await groupService.readLogs(
        created.groupId,
        -1,
      ),
    ).to.have.length(1)

    capture.restore()
    await stopAll(apps)
  })
  it('fences an Add Welcome until its durable invite recovers', async () => {
    const apps = await makeApps(
      ['mls-invite-fence-a', 'mls-invite-fence-b'],
      'mls-invite-fence',
    )
    const {
      owner,
      others,
      groupId,
    } = await createGroup(apps)
    const [bob] = others
    const groupService = service(owner)
    const save =
      groupService.stateStore.save.bind(
        groupService.stateStore,
      )
    let fail = true

    groupService.stateStore.save =
      async (...args) => {
        if (fail && args[0] === 'invite') {
          fail = false
          throw new Error(
            'simulated invite persistence failure',
          )
        }
        return save(...args)
      }

    await reject(
      owner.group.add(
        groupId,
        bob.identity.getAddr(),
      ),
      /reopen required/i,
    )
    expect(
      await bob.group.status(groupId),
    ).to.equal(null)

    groupService.stateStore.save = save
    expect(
      (await owner.group.status(groupId))
        .epoch,
    ).to.equal(1)

    await owner.group.add(
      groupId,
      bob.identity.getAddr(),
    )
    expect(
      (await owner.group.status(groupId))
        .epoch,
    ).to.equal(1)
    expect(
      (await bob.group.status(groupId))
        .epoch,
    ).to.equal(1)

    await stopAll(apps)
  })
  it('rejects durable MLS state under the wrong storage key', async () => {
    const data = new Map()
    const registry =
      'mls-wrong-storage-key'
    let alice = await makeApp(
      'mls-wrong-storage-a',
      registry,
      {
        data,
      },
    )
    const created =
      await alice.group.create()
    const groupId = created.groupId

    await alice.stop()
    alice = await makeApp(
      'mls-wrong-storage-a',
      registry,
      {
        data,
        storageKey:
          new Uint8Array(32).fill(9),
      },
    )

    await reject(
      alice.group.status(groupId),
      /authentication failed/i,
    )

    await stopAll([alice])
  })
  it('rejects an MLS-valid forged Newk credential', async () => {
    const apps = await makeApps(
      ['mls-forge-a', 'mls-forge-b'],
      'mls-forge',
    )
    const ordered = byAddress(apps)
    const owner = ordered[0]
    const peer = ordered[1]
    const created =
      await owner.group.create()
    const groupId = created.groupId
    const peerService =
      service(peer)
    const issued =
      await peerService.issueKeyPackage()
    const saved =
      await peerService.loadPackage(
        issued.packageId,
      )
    const decoded =
      peerService.decodeMls(
        issued.message,
      )
    const forgedCredential = {
      ...decoded.keyPackage
        .leafNode.credential,
      identity:
        new Uint8Array(
          decoded.keyPackage
            .leafNode.credential
            .identity,
        ),
    }
    forgedCredential.identity[
      forgedCredential.identity.length - 1
    ] ^= 1

    const forged =
      await peerService.mls
        .generateKeyPackageWithKey(
          forgedCredential,
          peerService.mls
            .defaultCapabilities(),
          peerService.packageLifetime(),
          [],
          {
            signKey:
              saved.privatePackage
                .signaturePrivateKey,
            publicKey:
              decoded.keyPackage
                .leafNode
                .signaturePublicKey,
          },
          peerService.cipherSuite,
        )

    try {
      const record =
        service(owner).records.get(
          groupId,
        )
      await reject(
        service(owner).commit(
          record,
          [{
            proposalType: 'add',
            add: {
              keyPackage:
                forged.publicPackage,
            },
          }],
          {
            publish: false,
          },
        ),
        /credential/i,
      )
      expect(
        (await owner.group.status(groupId))
          .epoch,
      ).to.equal(0)
    } finally {
      for (
        const value of
        Object.values(
          forged.privatePackage,
        )
      ) {
        if (value instanceof Uint8Array)
          value.fill(0)
      }
    }

    await stopAll(apps)
  })
  it('bounds unconsumed MLS KeyPackages', async () => {
    const app = await makeApp(
      'mls-package-bound-a',
      'mls-package-bound',
      {
        group: {
          maxPendingPackages: 2,
        },
      },
    )
    const groupService =
      service(app)

    const first =
      await groupService.issueKeyPackage()
    const second =
      await groupService.issueKeyPackage()
    const third =
      await groupService.issueKeyPackage()

    expect(
      await groupService.loadPackage(
        first.packageId,
      ),
    ).to.equal(null)
    expect(
      await groupService.loadPackage(
        second.packageId,
      ),
    ).to.be.an('object')
    expect(
      await groupService.loadPackage(
        third.packageId,
      ),
    ).to.be.an('object')
    expect(
      await groupService.packageIds(),
    ).to.have.length(2)

    await stopAll([app])
  })
  it('wipes owned in-memory MLS state on service stop', async () => {
    const app = await makeApp(
      'mls-wipe-a',
      'mls-wipe',
    )
    const created =
      await app.group.create()
    const groupService =
      service(app)
    const record =
      groupService.records.get(
        created.groupId,
      )
    const initSecret =
      record.state.keySchedule
        .initSecret

    const issued =
      await groupService.issueKeyPackage()
    const pending =
      await groupService.loadPackage(
        issued.packageId,
      )
    const initPrivate =
      pending.privatePackage
        .initPrivateKey

    await groupService.stop()

    expect([...initSecret]).to.deep.equal(
      new Array(initSecret.length).fill(0),
    )
    expect([...initPrivate]).to.deep.equal(
      new Array(initPrivate.length).fill(0),
    )
    expect(groupService.records.size).to.equal(0)
    expect(groupService.packages.size).to.equal(0)

    await stopAll([app])
  })
  it('detaches reopened KeyPackage bytes from storage plaintext', async () => {
    const app = await makeApp(
      'mls-package-reopen-a',
      'mls-package-reopen',
    )
    const groupService =
      service(app)
    const issued =
      await groupService.issueKeyPackage()
    const cached =
      groupService.packages.get(
        issued.packageId,
      )

    for (
      const value of
      Object.values(
        cached.privatePackage,
      )
    ) {
      value.fill(0)
    }
    cached.message.fill(0)
    groupService.packages.clear()

    const reopened =
      await groupService.loadPackage(
        issued.packageId,
      )
    expect(
      groupService.decodeMls(
        reopened.message,
      ).wireformat,
    ).to.equal('mls_key_package')
    for (
      const value of
      Object.values(
        reopened.privatePackage,
      )
    ) {
      expect(
        value.some(byte => byte !== 0),
      ).to.equal(true)
    }

    await stopAll([app])
  })
  it('detaches reopened invite bytes from storage plaintext', async () => {
    const app = await makeApp(
      'mls-invite-reopen-a',
      'mls-invite-reopen',
    )
    const groupService =
      service(app)
    const groupId = 'ab'.repeat(32)
    const peer = 'mls-invite-peer'
    const invite = {
      packageId: 'package-1',
      welcome:
        Uint8Array.from([
          1,
          2,
          3,
          4,
        ]),
      commit:
        Uint8Array.from([
          5,
          6,
          7,
          8,
        ]),
      epoch: 3,
    }

    await groupService.saveInvite(
      groupId,
      peer,
      invite,
    )
    invite.welcome.fill(0)
    invite.commit.fill(0)
    groupService.invites.clear()

    const reopened =
      await groupService.loadInvite(
        groupId,
        peer,
      )
    expect(
      [...reopened.welcome],
    ).to.deep.equal([
      1,
      2,
      3,
      4,
    ])
    expect(
      [...reopened.commit],
    ).to.deep.equal([
      5,
      6,
      7,
      8,
    ])

    await stopAll([app])
  })
  it('keeps secret MLS state out of public service status', async () => {
    const apps = await makeApps(
      ['mls-status-a'],
      'mls-status',
    )
    const [alice] = apps
    const created =
      await alice.group.create()
    const status =
      await alice.group.status(
        created.groupId,
      )
    const json = JSON.stringify(status)
    const groupService =
      service(alice)

    expect(json).to.not.match(
      /secret|privateKey|initSecret|encryptionSecret/i,
    )
    expect(
      Object.keys(groupService),
    ).to.not.include('records')
    expect(
      Object.keys(groupService),
    ).to.not.include('packages')
    expect(groupService.opts).to.not.have.property(
      'storageKey',
    )

    await stopAll(apps)
  })
  it('uses a stable 32-byte group id and opaque Newk topic', async () => {
    const apps = await makeApps(
      ['mls-id-a'],
      'mls-id',
    )
    const [alice] = apps
    const created =
      await alice.group.create()

    expect(created.groupId).to.match(
      /^[0-9a-f]{64}$/,
    )
    expect(created.topic).to.match(
      /^ng[A-Za-z0-9._+-]+$/,
    )
    expect(created.topic).to.not.include(
      created.groupId,
    )
    expect(
      bytesToHex(
        Buffer.from(
          created.groupId,
          'hex',
        ),
      ),
    ).to.equal(created.groupId)

    await stopAll(apps)
  })
})
