// test/unit/nkn/native-corpus.test.js

const { expect } = require('chai')
const corpus = require(
  '../../fixtures/nkn-native/corpus.json'
)
const {
  captureOfficialCorpus,
} = require('../../helpers/nkn-official-corpus')

function selected(capture) {
  return {
    crypto: {
      publicKeyA:
        capture.crypto.publicKeyA,
      publicKeyB:
        capture.crypto.publicKeyB,
      signDigest:
        capture.crypto.signDigest,
      signature:
        capture.crypto.signature,
      nonce:
        capture.crypto.nonce,
      plaintext:
        capture.crypto.plaintext,
      ciphertext:
        capture.crypto.ciphertext,
    },
    protobuf: capture.protobuf,
    sigchain: capture.sigchain,
  }
}

describe('native NKN compatibility corpus', () => {
  it(
    'pins the official SDK and source lineage',
    async () => {
      const capture =
        await captureOfficialCorpus()

      expect(capture.sdk.version)
        .to.equal(
          corpus.upstream.javascript.version,
        )
      expect(
        capture.sdk.directDependencies,
      ).to.deep.equal(
        [...corpus.sdkDependencies].sort(),
      )
      expect(
        corpus.upstream.go.commit,
      ).to.have.length(40)
      expect(
        corpus.upstream.node.commit,
      ).to.have.length(40)
    },
  )

  it(
    'replays official wire and crypto vectors exactly',
    async () => {
      const first =
        await captureOfficialCorpus()
      const second =
        await captureOfficialCorpus()

      expect(selected(first))
        .to.deep.equal(corpus.vectors)
      expect(selected(second))
        .to.deep.equal(corpus.vectors)
      expect(first.crypto.decrypted)
        .to.equal(
          corpus.vectors.crypto.plaintext,
        )
    },
  )

  it(
    'pins the packet constants used by Newk native',
    async () => {
      const capture =
        await captureOfficialCorpus()

      expect(capture.constants)
        .to.deep.equal({
          messageIdSize:
            corpus.constants.messageIdSize,
          maxClientMessageSize:
            corpus.constants.maxClientMessageSize,
        })
      expect(
        corpus.constants.nonceLength,
      ).to.equal(24)
      expect(
        corpus.constants.signatureLength,
      ).to.equal(64)
    },
  )

  it(
    'pins MultiClient identifier compatibility',
    async () => {
      const capture =
        await captureOfficialCorpus()
      const pattern = new RegExp(
        corpus.constants
          .multiClientIdentifierPattern,
      )

      expect(capture.multiclient.prefixed)
        .to.equal(
          '__0__.' +
          capture.multiclient.baseAddr,
        )
      expect(
        capture.multiclient.removed.addr,
      ).to.equal(
        capture.multiclient.baseAddr,
      )
      expect(
        capture.multiclient.removed.clientID,
      ).to.equal('__0__')
      expect(pattern.test('__0__'))
        .to.equal(true)
      expect(pattern.test('client'))
        .to.equal(false)
    },
  )

  it(
    'keeps pubsub transaction fixtures narrow',
    () => {
      expect(
        corpus.vectors.protobuf
          .subscribePayload.slice(0, 2),
      ).to.equal('08')
      expect(
        corpus.vectors.protobuf
          .unsubscribePayload.slice(0, 2),
      ).to.equal('08')
      expect(corpus.rpcMethods)
        .to.include.members([
          'getsubscribers',
          'getsubscription',
          'getnoncebyaddr',
          'sendrawtransaction',
        ])
    },
  )
})
