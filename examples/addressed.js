// examples/addressed.js

const Newk = require('newk')

// `seed` is a private, random 32-byte key encoded as 64 hex characters.
// Never substitute a Device ID, an Account key or a public string.
async function addressedPeer(opts) {
  const { seed, admit, runtime = {}, id } = opts
  if (typeof seed !== 'string' || !/^[a-f0-9]{64}$/.test(seed))
    throw new Error('A private transport seed is required')
  if (typeof admit !== 'function')
    throw new Error('An admission callback is required')
  return Newk.init({
    numSubClients: 1,
    maxSubClients: 1,
    ...runtime,
    seed,
    id,
    transport: Newk.NknTransport,
    autoStart: false,
    rtc: false,
    pubsub: false,
    maxPendingSends: 8,
    authenticatedReplies: true,
    authorizeInbound: ({ src, action }) => admit(src, action),
  })
}

module.exports = { addressedPeer }
