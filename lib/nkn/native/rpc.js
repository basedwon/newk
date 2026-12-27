// lib/nkn/native/rpc.js

const { bytesToBase64, hexToBytes } = require('../../bytes')

const DEFAULT_RPC_SERVER =
  'https://mainnet-rpc-node-0001.nkn.org/mainnet/api/wallet'
const DEFAULT_RPC_TIMEOUT_MS = 10000

function normalizeRpcAddr(value) {
  const addr = value || DEFAULT_RPC_SERVER
  if (/^https?:\/\//i.test(addr))
    return addr
  return `http://${addr}`
}

function getFetch(opts = {}) {
  if (typeof opts.fetch === 'function')
    return opts.fetch
  if (typeof globalThis !== 'undefined' &&
      typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis)
  }
  throw new Error(
    'Native NKN RPC requires fetch or an injected fetch implementation',
  )
}

function serverError(error) {
  const message = error && typeof error === 'object'
    ? error.message || error.data || 'NKN RPC server error'
    : String(error || 'NKN RPC server error')
  const err = new Error(message)
  if (error && typeof error === 'object') {
    if (error.code != null)
      err.code = -Number(error.code)
    if (error.data != null)
      err.data = error.data
  }
  return err
}

class NknNativeRpc {
  constructor(opts = {}) {
    this.opts = opts
    this.timeoutMs = opts.rpcTimeoutMs == null
      ? DEFAULT_RPC_TIMEOUT_MS
      : Number(opts.rpcTimeoutMs)
    this.requestId = opts.rpcRequestId || 'newk-native'
  }

  async call(addr, method, params = {}) {
    const fetch = getFetch(this.opts)
    const controller =
      typeof AbortController !== 'undefined'
        ? new AbortController()
        : null
    let timer = null

    if (controller && this.timeoutMs > 0) {
      timer = setTimeout(() => {
        controller.abort()
      }, this.timeoutMs)
    }

    let response
    try {
      response = await fetch(
        normalizeRpcAddr(addr),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            id: this.requestId,
            jsonrpc: '2.0',
            method,
            params,
          }),
          signal: controller
            ? controller.signal
            : undefined,
        },
      )
    } catch (err) {
      const wrapped = new Error(
        err && err.name === 'AbortError'
          ? `NKN RPC timeout after ${this.timeoutMs}ms`
          : `NKN RPC failed: ${err.message || err}`,
      )
      wrapped.cause = err
      throw wrapped
    } finally {
      if (timer)
        clearTimeout(timer)
    }

    if (!response || typeof response.json !== 'function')
      throw new Error('NKN RPC returned an invalid response')

    if (response.ok === false) {
      throw new Error(
        `NKN RPC HTTP ${response.status || 'error'}`,
      )
    }

    const data = await response.json()
    if (data && data.error)
      throw serverError(data.error)
    if (data && data.result !== undefined)
      return data.result

    throw new Error(
      'NKN RPC response contains no result or error field',
    )
  }

  getWsAddr(address, rpcServerAddr) {
    return this.call(
      rpcServerAddr,
      'getwsaddr',
      {
        address,
      },
    )
  }

  getWssAddr(address, rpcServerAddr) {
    return this.call(
      rpcServerAddr,
      'getwssaddr',
      {
        address,
      },
    )
  }

  async getPeerAddr(address, offer, rpcServerAddr) {
    const node = await this.call(
      rpcServerAddr,
      'getpeeraddr',
      {
        address,
        offer,
      },
    )
    // Upstream forwards getpeeraddr through a Go JSON []byte field, which
    // base64-decodes the original hex strings, then NodeInfo hex-encodes them.
    const forwarded = /^[0-9a-f]{96}$/
    if (!forwarded.test(node?.pubkey) || !forwarded.test(node?.id))
      return node
    const pubkey = bytesToBase64(hexToBytes(node.pubkey))
    const id = bytesToBase64(hexToBytes(node.id))
    const canonical = /^[0-9a-f]{64}$/
    if (!canonical.test(pubkey) || !canonical.test(id))
      throw new Error('Invalid forwarded NKN RTC node identity')
    return { ...node, pubkey, id }
  }
}

module.exports = {
  DEFAULT_RPC_SERVER,
  DEFAULT_RPC_TIMEOUT_MS,
  normalizeRpcAddr,
  NknNativeRpc,
}
