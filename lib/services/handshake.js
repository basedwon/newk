// lib/services/handshake.js
// Two ways for two peers to exchange real identities (public keys / addresses)
// without a central registry:
//
//   1. shared-seed: both parties enter the same short human seed (e.g. a
//      6-digit code) and pick a role (alice/bob). The seed deterministically
//      derives a TEMPORARY keypair per role, so each side already knows the
//      other's temporary address. Each reaches out on that temp channel and
//      swaps its real identity. Security is intentionally light and ephemeral —
//      the temp channel only carries the real-key exchange.
//
//   2. rendezvous: both subscribe to a (typically hashed) pubsub topic, wait
//      for each other to appear, then swap real identities over the transport.
const { _, Crypto, sleep } = require('../utils')
const Identity = require('../core/identity')
const Router = require('../core/router')

// Derive the deterministic temp keypairs for a shared seed. Both parties know
// the seed, so both can derive both identities (and thus each other's address).
async function deriveTempIdentities(seed, opts = {}) {
  const s = String(seed)
  const salt = opts.salt || 'newk-handshake'
  const alice = await new Identity({ id: opts.aliceId || 'hs-a', seed: Crypto.hash(`${salt}:alice:${s}`) }).init()
  const bob = await new Identity({ id: opts.bobId || 'hs-b', seed: Crypto.hash(`${salt}:bob:${s}`) }).init()
  return { alice, bob }
}

function readInfo(reply) {
  if (!reply) return null
  if (reply.info) return reply.info
  if (reply.data && reply.data.info) return reply.data.info
  return null
}

// Run the shared-seed handshake for one side. Returns the peer's real info.
// `TransportClass` + `transportOpts` build a throwaway transport bound to this
// side's temp identity; `real` is the identity info to share.
async function sharedSeedHandshake(opts = {}) {
  const { seed, role, real, TransportClass } = opts
  if (!seed || !role || !TransportClass) throw new Error('sharedSeedHandshake needs { seed, role, TransportClass }')
  const { alice, bob } = await deriveTempIdentities(seed, opts)
  const myTemp = role === 'alice' ? alice : bob
  const peerTemp = role === 'alice' ? bob : alice

  const router = new Router()
  const transport = await new TransportClass({ identity: myTemp, router, ...(opts.transportOpts || {}) }).init()
  if (_.isFunction(transport.start)) await transport.start()

  let peerInfo = null
  let resolvePeer
  const done = new Promise(resolve => { resolvePeer = resolve })
  const settle = info => { if (info && !peerInfo) { peerInfo = info; resolvePeer(info) } }

  router.route('hs/swap', async data => {
    settle(data && data.info)
    return { info: real }
  })

  const peerAddr = peerTemp.getAddr()
  const deadline = Date.now() + (opts.timeout || 10000)
  ;(async () => {
    while (!peerInfo && Date.now() < deadline) {
      try {
        const reply = await transport.send(peerAddr, { action: 'hs/swap', data: { info: real } })
        settle(readInfo(reply))
        if (peerInfo) break
      } catch (err) { /* peer not up yet */ }
      await sleep(opts.retryDelay || 30)
    }
  })()

  const timer = new Promise((_resolve, reject) => {
    const t = setTimeout(() => reject(new Error('handshake timeout')), opts.timeout || 10000)
    if (_.isFunction(t.unref)) t.unref()
  })

  try {
    const info = await Promise.race([done, timer])
    // brief linger so the peer can also complete its swap before we tear down
    await sleep(opts.linger != null ? opts.linger : 40)
    return { peer: info, temp: myTemp.getAddr(), transport }
  } finally {
    if (opts.keepOpen !== true && _.isFunction(transport.stop)) await transport.stop()
  }
}

// Rendezvous over a pubsub topic using the app's existing transport + pubsub.
// Subscribes, waits for peers, then swaps real identities with each.
async function rendezvousHandshake(opts = {}) {
  const { pubsub, transport, router, topic, real } = opts
  if (!pubsub || !transport || !router || !topic) throw new Error('rendezvousHandshake needs { pubsub, transport, router, topic }')
  const min = opts.min || 2

  let resolveOne
  const first = new Promise(resolve => { resolveOne = resolve })
  router.route('hs/swap', async data => {
    if (data && data.info) resolveOne(data.info)
    return { info: real }
  })

  await pubsub.subscribe(topic, { handshake: true })
  const subs = await pubsub.waitForSubscribers(topic, { min, interval: opts.interval || 200, timeout: opts.timeout || 10000 })
  const self = _.isFunction(transport.getSelfAddr) ? transport.getSelfAddr() : null
  const peers = subs.map(s => (s && s.addr ? s.addr : s)).filter(addr => addr && addr !== self)

  const results = []
  for (const addr of peers) {
    try {
      const reply = await transport.send(addr, { action: 'hs/swap', data: { info: real } })
      const info = readInfo(reply)
      if (info) results.push({ addr, info })
    } catch (err) { /* peer may reach us first */ }
  }
  if (!results.length) {
    const info = await first
    results.push({ info })
  }
  return results
}

module.exports = { deriveTempIdentities, sharedSeedHandshake, rendezvousHandshake }
