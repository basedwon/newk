// examples/handshake.js

const assert = require('node:assert/strict')
const { handshake, MemTransport } = require('newk')

async function main() {
  // A short code is only suitable for this local demo, not authentication.
  const opts = {
    seed: '482913',
    TransportClass: MemTransport,
    transportOpts: { registryKey: 'handshake-demo' },
  }
  const realAlice = { id: 'alice', addr: 'alice.demo' }
  const realBob = { id: 'bob', addr: 'bob.demo' }
  const [alice, bob] = await Promise.all([
    handshake.sharedSeedHandshake({ ...opts, role: 'alice', real: realAlice }),
    handshake.sharedSeedHandshake({ ...opts, role: 'bob', real: realBob }),
  ])
  assert.equal(alice.peer.addr, realBob.addr)
  assert.equal(bob.peer.addr, realAlice.addr)
  console.log('Each memory peer received the other peer’s address')
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
