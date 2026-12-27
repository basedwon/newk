// test/fakes/secure/ratchet-fixture.js

const {
  utf8ToBytes,
} = require('../../../lib/bytes')
const crypto = require('../../../lib/secure/crypto')
const DoubleRatchet = require(
  '../../../lib/secure/double-ratchet'
)

function seed(value) {
  return crypto.hash(
    utf8ToBytes(value),
  )
}

function generator(prefix) {
  return index => {
    return crypto.curveKeyPair(
      seed(`${prefix}-${index}`),
    )
  }
}

function makePair(opts = {}) {
  const rootKey = seed(
    opts.root || 'persist-root',
  )
  const sessionId = seed(
    opts.session || 'persist-session',
  )
  const bobInitial = crypto.curveKeyPair(
    seed(
      opts.bobInitial ||
      'persist-bob-initial',
    ),
  )
  const associatedData = utf8ToBytes(
    opts.associatedData ||
    'persist-associated-data',
  )
  const common = {
    sessionId,
    associatedData,
    maxSkip: opts.maxSkip,
    skippedRetention:
      opts.skippedRetention,
    maxReplay: opts.maxReplay,
  }

  const alice = DoubleRatchet.initAlice({
    ...common,
    rootKey,
    remoteRatchetPublic:
      bobInitial.publicKey,
    generateKeyPair:
      generator(
        opts.alicePrefix ||
        'persist-alice',
      ),
  })
  const bob = DoubleRatchet.initBob({
    ...common,
    rootKey,
    localRatchetKeyPair:
      bobInitial,
    generateKeyPair:
      generator(
        opts.bobPrefix ||
        'persist-bob',
      ),
  })

  return {
    alice,
    bob,
    sessionId,
    associatedData,
  }
}

module.exports = {
  seed,
  generator,
  makePair,
}
