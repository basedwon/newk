// test/fakes/nkn/sim-wallet.js
// Deterministic stand-in for nkn.Wallet's pubsub surface. A shared SimChain
// lets multiple wallets see each other's subscriptions; block height advances
// only when a test says so, so renewal/expiry/rendezvous are reproducible.

class SimChain {
  constructor() {
    this.height = 0
    this.topics = {} // topic -> { addr -> { meta, expiresAt } }
  }
  advance(n = 1) {
    this.height += n
    return this.height
  }
  subscribe(topic, addr, record) {
    if (!this.topics[topic]) this.topics[topic] = {}
    this.topics[topic][addr] = record
  }
  unsubscribe(topic, addr) {
    if (this.topics[topic]) delete this.topics[topic][addr]
  }
  getSubscribers(topic, withMeta) {
    const subs = this.topics[topic] || {}
    const out = {}
    for (const addr of Object.keys(subs)) out[addr] = withMeta ? (subs[addr].meta || '') : ''
    return out
  }
  getSubscription(topic, addr) {
    const subs = this.topics[topic] || {}
    return subs[addr] || { meta: '', expiresAt: 0 }
  }
}

class SimWallet {
  constructor(opts = {}) {
    this.chain = opts.chain || new SimChain()
    this.addr = opts.addr || 'sim.addr'
  }
  async getLatestBlock() {
    return { height: this.chain.height }
  }
  async subscribe(topic, duration, identifier, meta) {
    this.chain.subscribe(topic, this.addr, { meta, expiresAt: this.chain.height + duration })
    return { txHash: 'sim-sub' }
  }
  async unsubscribe(topic) {
    this.chain.unsubscribe(topic, this.addr)
    return { txHash: 'sim-unsub' }
  }
  async getSubscribers(topic, opts = {}) {
    return { subscribers: this.chain.getSubscribers(topic, !!opts.meta) }
  }
  async getSubscription(topic, addr) {
    return this.chain.getSubscription(topic, addr || this.addr)
  }
}

module.exports = { SimChain, SimWallet }
