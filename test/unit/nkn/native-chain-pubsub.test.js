// test/unit/nkn/native-chain-pubsub.test.js

const { expect } = require('chai')
const nkn = require('nkn-sdk')
const {
  bytesToHex,
} = require('../../../lib/bytes')
const NknPubsubRuntime =
  require('../../../lib/nkn/pubsub')
const NknNativeChain =
  require('../../../lib/nkn/native/chain')
const {
  encodeSubscribePayload,
  encodeUnsubscribePayload,
} = require(
  '../../../lib/nkn/native/protocol/transaction-payload'
)
const corpus = require(
  '../../fixtures/nkn-native/corpus.json'
)

const SEED =
  '000102030405060708090a0b0c0d0e0f' +
  '101112131415161718191a1b1c1d1e1f'

class FakeRpc {
  constructor(results = {}) {
    this.results = results
    this.calls = []
  }
  async call(addr, method, params) {
    this.calls.push({ addr, method, params })
    const value = this.results[method]
    return typeof value === 'function'
      ? value(params, this.calls)
      : value
  }
}

function nativeChain(opts = {}) {
  return new NknNativeChain({
    seed: SEED,
    rpcServerAddr: 'https://rpc.test',
    ...opts,
  })
}

describe('native NKN chain signer + pubsub', () => {
  it('keeps subscribe and unsubscribe payload bytes exact', () => {
    const subscriber = Uint8Array.from(
      Buffer.from(corpus.vectors.crypto.publicKeyA, 'hex'),
    )
    const subscribe = encodeSubscribePayload({
      subscriber,
      identifier: 'alice',
      topic: 'newk-native-corpus',
      duration: 1000,
      meta: 'role=test',
    })
    const unsubscribe = encodeUnsubscribePayload({
      subscriber,
      identifier: 'alice',
      topic: 'newk-native-corpus',
    })
    expect(bytesToHex(subscribe)).to.equal(
      corpus.vectors.protobuf.subscribePayload,
    )
    expect(bytesToHex(unsubscribe)).to.equal(
      corpus.vectors.protobuf.unsubscribePayload,
    )
  })

  it('derives the same wallet address as the official SDK', () => {
    const official = new nkn.Wallet({ seed: SEED })
    const native = nativeChain()
    expect(native.address).to.equal(official.address)
    expect(native.getPublicKey()).to.equal(
      official.getPublicKey(),
    )
    native.close()
  })

  it('builds the exact official subscribe transaction', async () => {
    const official = new nkn.Wallet({ seed: SEED })
    const native = nativeChain()
    const opts = {
      nonce: 7,
      fee: '0.1',
      attrs: '010203',
      buildOnly: true,
    }
    const expected = await official.subscribe(
      'phase-six',
      100,
      'alice',
      'role=test',
      opts,
    )
    const actual = await native.subscribe(
      'phase-six',
      100,
      'alice',
      'role=test',
      opts,
    )
    expect(bytesToHex(actual.serializeBinary())).to.equal(
      bytesToHex(expected.serializeBinary()),
    )
    expect(actual.hash).to.equal(expected.hash)
    native.close()
  })

  it('builds the exact official unsubscribe transaction', async () => {
    const official = new nkn.Wallet({ seed: SEED })
    const native = nativeChain()
    const opts = {
      nonce: 8,
      buildOnly: true,
    }
    const expected = await official.unsubscribe(
      'phase-six',
      'alice',
      opts,
    )
    const actual = await native.unsubscribe(
      'phase-six',
      'alice',
      opts,
    )
    expect(bytesToHex(actual.serializeBinary())).to.equal(
      bytesToHex(expected.serializeBinary()),
    )
    expect(actual.hash).to.equal(expected.hash)
    native.close()
  })

  it('uses txpool nonce when it is newer', async () => {
    const rpc = new FakeRpc({
      getnoncebyaddr: {
        nonce: 4,
        nonceInTxPool: 9,
      },
    })
    const chain = nativeChain({ rpc })
    expect(await chain.getNonce()).to.equal(9)
    expect(rpc.calls[0]).to.deep.equal({
      addr: 'https://rpc.test',
      method: 'getnoncebyaddr',
      params: {
        address: chain.address,
      },
    })
    chain.close()
  })

  it('queries subscribers with official RPC defaults', async () => {
    const rpc = new FakeRpc({
      getsubscribers: {
        subscribers: {},
      },
    })
    const chain = nativeChain({ rpc })
    await chain.getSubscribers('phase-six', {
      meta: true,
    })
    expect(rpc.calls[0]).to.deep.equal({
      addr: 'https://rpc.test',
      method: 'getsubscribers',
      params: {
        topic: 'phase-six',
        offset: 0,
        limit: 1000,
        meta: true,
        txPool: false,
      },
    })
    chain.close()
  })

  it('queries one subscription by topic and address', async () => {
    const rpc = new FakeRpc({
      getsubscription: {
        meta: 'role=test',
        expiresAt: 50,
      },
    })
    const chain = nativeChain({ rpc })
    await chain.getSubscription(
      'phase-six',
      'alice.addr',
    )
    expect(rpc.calls[0]).to.deep.equal({
      addr: 'https://rpc.test',
      method: 'getsubscription',
      params: {
        topic: 'phase-six',
        subscriber: 'alice.addr',
      },
    })
    chain.close()
  })

  it('signs and sends one subscribe transaction', async () => {
    const rpc = new FakeRpc({
      getnoncebyaddr: {
        nonce: 2,
        nonceInTxPool: 3,
      },
      sendrawtransaction: 'transaction-hash',
    })
    const chain = nativeChain({ rpc })
    const result = await chain.subscribe(
      'phase-six',
      100,
      'alice',
      'role=test',
    )
    expect(result).to.equal('transaction-hash')
    expect(rpc.calls.map(call => call.method)).to.deep.equal([
      'getnoncebyaddr',
      'sendrawtransaction',
    ])
    expect(rpc.calls[1].params.tx).to.match(/^[0-9a-f]+$/)
    chain.close()
  })

  it('returns the latest block without wallet extras', async () => {
    const rpc = new FakeRpc({
      getlatestblockhash: {
        height: 42,
        hash: 'abcd',
      },
    })
    const chain = nativeChain({ rpc })
    expect(await chain.getLatestBlock()).to.deep.equal({
      height: 42,
      hash: 'abcd',
    })
    chain.close()
  })

  it('lets pubsub adopt the native client chain owner', async () => {
    const rpc = new FakeRpc({})
    const client = {
      sessions: {},
      defaultClient: { rpc },
      rpcServerAddr: 'https://rpc.test',
      getSeed() {
        return SEED
      },
      readyClientIDs() {
        return ['__0__']
      },
    }
    const runtime = new NknPubsubRuntime({
      transport: { client },
      renewInterval: 0,
    })
    await runtime.start()
    const wallet = runtime.wallet
    expect(wallet).to.be.instanceof(NknNativeChain)
    expect(wallet.getSeed()).to.equal(null)
    await runtime.stop()
    expect(wallet.snapshot().closed).to.equal(true)
    expect(runtime.wallet).to.equal(null)
  })

  it('preserves the explicit SDK wallet sibling seam', async () => {
    class FakeWallet {
      constructor(opts) {
        this.opts = opts
      }
    }
    const runtime = new NknPubsubRuntime({
      identity: {
        seed: SEED,
      },
      WalletType: FakeWallet,
      renewInterval: 0,
    })
    await runtime.start()
    expect(runtime.wallet).to.be.instanceof(FakeWallet)
    expect(runtime.wallet.opts.seed).to.equal(SEED)
    await runtime.stop()
  })

  it('wipes the native signer and refuses chain work after close', async () => {
    const chain = nativeChain()
    chain.close()
    expect(chain.snapshot().closed).to.equal(true)
    let error = null
    try {
      await chain.subscribe(
        'phase-six',
        100,
        'alice',
        '',
        {
          nonce: 1,
          buildOnly: true,
        },
      )
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceof(Error)
    expect(error.message).to.equal(
      'Native NKN chain signer is closed',
    )
  })
})
