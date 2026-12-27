// lib/nkn/native/chain.js

const {
  ripemd160,
} = require('@noble/hashes/ripemd160')
const {
  bytesToHex,
  concatBytes,
  toBytes,
} = require('../../bytes')
const {
  NknNativeKey,
  sha256Bytes,
} = require('./crypto/key')
const {
  encodeSubscribePayload,
  encodeUnsubscribePayload,
} = require('./protocol/transaction-payload')
const {
  buildTransaction,
  signatureRedeem,
} = require('./protocol/transaction')
const {
  NknNativeRpc,
} = require('./rpc')

const BASE58 =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const ADDRESS_PREFIX = Uint8Array.of(0x02, 0xb8, 0x25)

function base58Encode(value) {
  const bytes = toBytes(value)
  if (bytes.length === 0)
    return ''

  const digits = [0]
  for (const byte of bytes) {
    let carry = byte
    for (let i = 0; i < digits.length; i++) {
      const next = digits[i] * 256 + carry
      digits[i] = next % 58
      carry = Math.floor(next / 58)
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = Math.floor(carry / 58)
    }
  }

  let out = ''
  for (
    let i = 0;
    i < bytes.length - 1 && bytes[i] === 0;
    i++
  ) {
    out += BASE58[0]
  }
  for (let i = digits.length - 1; i >= 0; i--)
    out += BASE58[digits[i]]
  return out
}

function doubleSha256(value) {
  return sha256Bytes(
    sha256Bytes(value),
  )
}

function programHash(publicKey) {
  return Uint8Array.from(
    ripemd160(
      sha256Bytes(
        signatureRedeem(publicKey),
      ),
    ),
  )
}

function accountAddress(publicKey) {
  const body = concatBytes([
    ADDRESS_PREFIX,
    programHash(publicKey),
  ])
  const checksum =
    doubleSha256(body).slice(0, 4)
  return base58Encode(
    concatBytes([
      body,
      checksum,
    ]),
  )
}

function asTransactionBytes(txn) {
  if (txn &&
      typeof txn.serializeBinary === 'function') {
    return txn.serializeBinary()
  }
  if (txn && txn.bytes)
    return toBytes(txn.bytes)
  return toBytes(txn)
}

class NknNativeChain {
  constructor(opts = {}) {
    this.opts = opts
    this.rpcServerAddr =
      opts.rpcServerAddr || null
    this.rpc =
      opts.rpc ||
      new NknNativeRpc(opts)
    this.key = new NknNativeKey(opts.seed)
    this.publicKey = this.key.publicKey
    this.address = accountAddress(
      this.publicKey,
    )
    this.closed = false
  }
  assertOpen() {
    if (this.closed)
      throw new Error('Native NKN chain signer is closed')
  }
  getSeed() {
    return null
  }
  getPublicKey() {
    return this.publicKey
  }
  getAddress() {
    return this.address
  }
  async call(method, params = {}, opts = {}) {
    this.assertOpen()
    const addr = opts.rpcServerAddr === undefined
      ? this.rpcServerAddr
      : opts.rpcServerAddr
    return this.rpc.call(
      addr,
      method,
      params,
    )
  }
  async getNonce(opts = {}) {
    const result = await this.call(
      'getnoncebyaddr',
      {
        address: this.address,
      },
      opts,
    )
    if (!result ||
        !Number.isSafeInteger(result.nonce)) {
      throw new Error('NKN nonce response is invalid')
    }
    let nonce = result.nonce
    if (
      opts.txPool !== false &&
      Number.isSafeInteger(result.nonceInTxPool) &&
      result.nonceInTxPool > nonce
    ) {
      nonce = result.nonceInTxPool
    }
    return nonce
  }
  getLatestBlock(opts = {}) {
    return this.call(
      'getlatestblockhash',
      {},
      opts,
    )
  }
  getSubscribers(topic, opts = {}) {
    return this.call(
      'getsubscribers',
      {
        topic,
        offset: opts.offset == null
          ? 0
          : opts.offset,
        limit: opts.limit == null
          ? 1000
          : opts.limit,
        meta: opts.meta === true,
        txPool: opts.txPool === true,
      },
      opts,
    )
  }
  getSubscription(topic, subscriber, opts = {}) {
    return this.call(
      'getsubscription',
      {
        topic,
        subscriber,
      },
      opts,
    )
  }
  buildTransaction(payload, nonce, opts = {}) {
    this.assertOpen()
    return buildTransaction({
      key: this.key,
      payload,
      nonce,
      fee: opts.fee == null
        ? '0'
        : opts.fee,
      attributes:
        opts.attributes == null
          ? opts.attrs
          : opts.attributes,
    })
  }
  async sendTransaction(txn, opts = {}) {
    const bytes =
      asTransactionBytes(txn)
    return this.call(
      'sendrawtransaction',
      {
        tx: bytesToHex(bytes),
      },
      opts,
    )
  }
  async subscribe(
    topic,
    duration,
    identifier = '',
    meta = '',
    opts = {},
  ) {
    this.assertOpen()
    const nonce = opts.nonce == null
      ? await this.getNonce(opts)
      : opts.nonce
    const payload = encodeSubscribePayload({
      subscriber: this.key.publicBytes,
      identifier,
      topic,
      duration,
      meta,
    })
    const txn = this.buildTransaction(
      payload,
      nonce,
      opts,
    )
    if (opts.buildOnly)
      return txn
    return this.sendTransaction(txn, opts)
  }
  async unsubscribe(
    topic,
    identifier = '',
    opts = {},
  ) {
    this.assertOpen()
    const nonce = opts.nonce == null
      ? await this.getNonce(opts)
      : opts.nonce
    const payload =
      encodeUnsubscribePayload({
        subscriber: this.key.publicBytes,
        identifier,
        topic,
      })
    const txn = this.buildTransaction(
      payload,
      nonce,
      opts,
    )
    if (opts.buildOnly)
      return txn
    return this.sendTransaction(txn, opts)
  }
  snapshot() {
    return {
      address: this.address,
      publicKey: this.publicKey,
      rpcServerAddr: this.rpcServerAddr,
      closed: this.closed,
    }
  }
  close() {
    if (this.closed)
      return
    this.key.close()
    this.closed = true
  }
}

module.exports = NknNativeChain
module.exports.NknNativeChain = NknNativeChain
module.exports.base58Encode = base58Encode
module.exports.programHash = programHash
module.exports.accountAddress = accountAddress
