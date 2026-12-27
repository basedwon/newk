// test/secure-bootstrap-smoke.js
// Opt-in live addressed proof; never loaded by the Mocha suite.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const Newk = require('newk')
const { NknNativeNodeClient } = require('newk/nkn/native')

const rpc = 'https://mainnet-rpc-node-0001.nkn.org/mainnet/api/wallet'
const origin = 'https://mcloud.invalid'

async function makePeer(admit) {
  return Newk.init({
    seed: randomBytes(32).toString('hex'),
    transport: Newk.NknTransport,
    client: new NknNativeNodeClient({
      fetch: checkedFetch,
      rpcTimeoutMs: 6000,
    }),
    autoStart: false,
    rtc: false,
    pubsub: false,
    tls: true,
    rpcServers: [rpc],
    WebSocket: SecureWebSocket,
    connectTimeout: 7000,
    forever: false,
    maxConnectRounds: 1,
    numSubClients: 1,
    maxSubClients: 1,
    encrypt: true,
    authenticatedReplies: true,
    authorizeInbound: ({ src, action }) => admit(src, action),
  })
}

async function checkedFetch(url, opts) {
  assert.equal(url, rpc)
  const request = JSON.parse(opts.body)
  assert.equal(request.method, 'getwssaddr')
  const response = await fetch(url, {
    ...opts,
    redirect: 'error',
    headers: { ...opts.headers, origin },
  })
  const body = await response.clone().json()
  console.log(JSON.stringify({ request, http: response.status,
    cors: response.headers.get('access-control-allow-origin'), body }))
  return response
}

class SecureWebSocket extends WebSocket {
  constructor(url, ...args) {
    assert.equal(new URL(url).protocol, 'wss:')
    super(url, ...args)
  }
}

async function main() {
  const peers = []
  const action = 'secure-bootstrap/echo'
  let dispose
  try {
    const a = await makePeer(() => false)
    peers.push(a)
    const from = a.identity.getAddr()
    const b = await makePeer((src, method) => src === from && method === action)
    peers.push(b)
    const to = b.identity.getAddr()
    assert.notEqual(from, to)
    dispose = b.route(action, (body, msg, ctx) => {
      assert.equal(ctx.src, from)
      return { echoed: body.nonce }
    })
    const starts = await Promise.allSettled(peers.map(peer => peer.start()))
    const failures = starts.filter(result => result.status === 'rejected')
    if (failures.length) {
      for (const { reason } of failures) {
        console.error(JSON.stringify({ message: reason.message,
          code: reason.code, data: reason.data }))
      }
      throw new Error('Secure native readiness not established for both peers')
    }
    const nonce = randomBytes(16).toString('hex')
    const reply = await a.send(to, action, { nonce }, { requestTimeoutMs: 8000 })
    assert.deepEqual(reply, { echoed: nonce })
    console.log(JSON.stringify({ from, to, authenticatedAddressedReply: true }))
  } finally {
    if (typeof dispose === 'function') dispose()
    await Promise.all(peers.map(peer => peer.stop()))
  }
}

main().catch(err => {
  console.error(err.message)
  process.exitCode = 1
})
