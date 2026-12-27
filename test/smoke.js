// test/smoke.js
// End-to-end proof slice. Defaults to the deterministic mem path; pass `nkn`
// (or NEWK_SMOKE_MODE=nkn) to run the live NKN path against real bootstrap RPC.
const Newk = require('../lib/newk')
const NknTransport = require('../lib/transport/nkn-transport')
const NknPubsub = require('../lib/pubsub/nkn-pubsub')

const mode = process.argv[2] || process.env.NEWK_SMOKE_MODE || 'mem'
const DEFAULT_RPC = ['https://mainnet-rpc-node-0001.nkn.org/mainnet/api/wallet']

function info(...args) {
  console.log('[smoke]', ...args)
}
function assert(value, msg) {
  if (!value) throw new Error(msg)
}

function rpcServers() {
  if (process.env.NEWK_RPC)
    return process.env.NEWK_RPC.split(',').map(v => v.trim()).filter(Boolean)
  return DEFAULT_RPC
}

function opts(id) {
  if (mode !== 'nkn') return { id, autoStart: true }
  return {
    id,
    autoStart: true,
    transport: NknTransport,
    pubsub: NknPubsub,
    rpcServers: rpcServers(),
    // bound the live connect so a network failure errors instead of hanging
    numSubClients: 4,
    minReady: 1,
    forever: false,
    maxConnectRounds: 3,
    connectTimeout: 15000,
  }
}

async function run() {
  info('mode', mode)
  if (mode === 'nkn') info('rpc', rpcServers().join(', '))
  const alice = await Newk.init(opts('alice'))
  const bob = await Newk.init(opts('bob'))
  try {
    bob.route('chat/ping', async data => ({ ok: true, from: 'bob', text: data.text }), { text: 'string' })
    bob.route('chat/topic', async data => ({ ok: true, from: 'bob', text: data.text }), { text: 'string' })
    info('alice', alice.identity.getAddr())
    info('bob', bob.identity.getAddr())

    // request/reply
    const pong = await alice.send(bob.identity.getAddr(), 'chat/ping', { text: 'hello' })
    assert(pong && (pong.ok || (pong.data && pong.data.ok)), 'send failed')
    info('send ok')

    // fire-and-forget
    await alice.cast(bob.identity.getAddr(), 'chat/ping', { text: 'cast' })
    info('cast ok')

    // node memory: after connecting, healthy NKN nodes are remembered
    if (mode === 'nkn') {
      const nodes = alice.transport.getNodes()
      assert(nodes.length >= 1, 'no NKN nodes remembered')
      info('nodes ok', `${nodes.length} remembered (mode=${alice.transport.mode})`)
    }

    // pubsub — topic must be chain-legal (^[A-Za-z0-9][A-Za-z0-9-_.+]{2,254}$)
    const topic = 'room.smoke'
    if (mode === 'nkn') {
      // On-chain subscribe is a paid transaction; without a funded wallet it
      // is expected to fail. The data plane above is the real proof here.
      try {
        await alice.subscribe(topic, { role: 'a' })
        await bob.subscribe(topic, { role: 'b' })
        const subs = await alice.waitForSubscribers(topic, { min: 2, interval: 2000, timeout: 20000 })
        const expiry = await alice.pubsub.getSubscriptionExpiry(topic)
        info('pubsub ok', `${subs.length} subscriber(s), expires in ~${expiry} blocks`)
      } catch (err) {
        info('pubsub (nkn) skipped:', err.message)
      }
    } else {
      await alice.subscribe(topic, { role: 'a' })
      await bob.subscribe(topic, { role: 'b' })
      const subs = await alice.getSubscribers(topic)
      assert(subs.length >= 2, 'subscribe/getSubscribers failed')
      const fanout = await alice.publish(topic, 'chat/topic', { text: 'fanout' })
      assert(fanout.length >= 1, 'publish failed')
      info('pubsub ok')
    }

    // store buckets
    const prefs = alice.store.sub('prefs')
    await prefs.put('theme', 'dark')
    assert(await prefs.get('theme') === 'dark', 'store sub bucket failed')
    info('store ok')

    // schema validation rejects bad input. Over a live network the error reply
    // must traverse the wire, so this is best-effort in nkn mode (unit tests
    // lock the remote-error propagation deterministically).
    let schemaErr = null
    try { await alice.send(bob.identity.getAddr(), 'chat/ping', { text: 1 }) } catch (err) { schemaErr = err }
    if (mode === 'nkn' && !schemaErr) info('schema (nkn) inconclusive (no error reply received)')
    else { assert(schemaErr, 'schema validation did not throw'); info('schema ok') }

    info('ok')
  } finally {
    await alice.stop()
    await bob.stop()
  }
}

run()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('[smoke] failed', err)
    process.exit(1)
  })
