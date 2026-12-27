// lib/nkn/pubsub.js
const { _, Events, sleep } = require('../utils')
const { resolveTopic } = require('../pubsub/topic')
const getNknSdk = require('./sdk')
const {
  getNativeChainType: getRegisteredNativeChainType,
} = require('./native/chain-registry')

class NknPubsubRuntime {
  constructor(opts = {}) {
    this.opts = {
      subDuration: 100,
      renewBefore: 5,
      renewInterval: 30000,
      ...opts,
    }
    this.events = opts.events || new Events(opts)
    this.identity = opts.identity || null
    this.store = opts.store || null
    this.transport = opts.transport || null
    this.wallet = opts.wallet || null
    this.nkn = opts.nkn || opts.nknSdk || null
    this.WalletType = opts.WalletType || null
    this.NativeChainType = opts.NativeChainType || null
    this.started = false
    this.stopped = false
    this.topics = {}
    this._heart = null
    this._ownsNativeWallet = false
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.identity) this.identity = opts.identity
    if (opts.store) this.store = opts.store
    if (opts.transport) this.transport = opts.transport
    if (opts.wallet) this.wallet = opts.wallet
    if (opts.nkn || opts.nknSdk)
      this.nkn = opts.nkn || opts.nknSdk
    if (opts.WalletType)
      this.WalletType = opts.WalletType
    if (opts.NativeChainType)
      this.NativeChainType = opts.NativeChainType
    return this
  }
  on(name, fn) {
    this.events.on(name, fn)
    return this
  }
  off(name, fn) {
    this.events.off(name, fn)
    return this
  }
  getSeed() {
    if (this.identity && this.identity.seed)
      return this.identity.seed
    if (this.transport && this.transport.client &&
      _.isFunction(this.transport.client.getSeed))
      return this.transport.client.getSeed()
    return null
  }
  getIdentifier() {
    if (this.identity && this.identity.id)
      return this.identity.id
    return null
  }
  getSubscriberAddr() {
    if (this.transport && _.isFunction(this.transport.getSelfAddr)) {
      const addr = this.transport.getSelfAddr()
      if (addr) return addr
    }
    if (this.identity && _.isFunction(this.identity.getAddr))
      return this.identity.getAddr()
    return null
  }
  resolveTopic(topic, opts = {}) {
    return resolveTopic(String(topic), {
      hash: opts.hash != null ? opts.hash : this.opts.hashTopics,
      hashInvalid: opts.hashInvalid != null
        ? opts.hashInvalid
        : this.opts.hashInvalidTopics,
      salt: opts.salt != null ? opts.salt : this.opts.topicSalt,
      prefix: opts.prefix != null ? opts.prefix : this.opts.topicPrefix,
      length: opts.length,
    })
  }
  _now() {
    return this.opts.clock && _.isFunction(this.opts.clock.now)
      ? this.opts.clock.now()
      : Date.now()
  }
  async _sleep(ms) {
    if (_.isFunction(this.opts.sleep)) return this.opts.sleep(ms)
    return sleep(ms)
  }
  getRpcServerAddr() {
    if (this.transport && this.transport.connector &&
      this.transport.connector.profile &&
      this.transport.connector.profile.rpcServerAddr)
      return this.transport.connector.profile.rpcServerAddr
    if (this.transport && this.transport.client &&
      this.transport.client.rpcServerAddr)
      return this.transport.client.rpcServerAddr
    return this.opts.rpcServerAddr || null
  }
  getNknStore() {
    if (!this.store || !_.isFunction(this.store.sub)) return null
    return this.store.sub('nkn')
  }
  getPubsubStore() {
    const store = this.getNknStore()
    if (!store) return null
    return store.sub('pubsub')
  }
  getTopicStore() {
    const store = this.getPubsubStore()
    if (!store) return null
    return store.sub('topics')
  }
  getTopicKey(topic) {
    return String(topic)
  }
  normalizeMeta(meta = {}) {
    if (_.isString(meta)) return meta
    if (!_.isObject(meta)) return ''
    try {
      return JSON.stringify(meta)
    } catch (err) {
      return ''
    }
  }
  parseMeta(meta) {
    if (!meta) return null
    if (_.isObject(meta)) return meta
    try {
      return JSON.parse(meta)
    } catch (err) {
      return meta
    }
  }
  getNativeClient() {
    const client = this.transport && this.transport.client
    if (!client || !_.isFunction(client.getSeed))
      return null
    if (client.sessions &&
      _.isFunction(client.readyClientIDs)) {
      return client
    }
    if (client.responses &&
      _.isFunction(client.createClientLink)) {
      return client
    }
    return null
  }
  getNativeChainType(client) {
    const ClientType = client && client.constructor
    const clientOpts = client && client.opts
    return this.NativeChainType ||
      client && client.NativeChainType ||
      clientOpts && clientOpts.NativeChainType ||
      ClientType && ClientType.NativeChainType ||
      getRegisteredNativeChainType()
  }
  createNativeWallet(client, opts = {}) {
    const NativeChainType = this.getNativeChainType(client)
    if (!_.isFunction(NativeChainType)) {
      throw new Error(
        'Native NKN pubsub requires NativeChainType',
      )
    }
    const packet = client.defaultClient || client
    const rpc = packet && packet.rpc || null
    return new NativeChainType({
      ...opts,
      seed: this.getSeed(),
      rpcServerAddr: this.getRpcServerAddr(),
      ...(rpc ? { rpc } : {}),
    })
  }
  async createWallet() {
    const seed = this.getSeed()
    const rpcServerAddr = this.getRpcServerAddr()
    const opts = _.omitBy({
      seed,
      rpcServerAddr,
    }, value => value == null)
    const nativeClient = this.getNativeClient()
    if (nativeClient) {
      this.wallet = this.createNativeWallet(
        nativeClient,
        opts,
      )
      this._ownsNativeWallet = true
      return this.wallet
    }

    const WalletType = this.WalletType ||
      getNknSdk({ nkn: this.nkn }).Wallet
    this.wallet = new WalletType(opts)
    this._ownsNativeWallet = false
    return this.wallet
  }
  async start() {
    if (this.started) return this
    if (!this.wallet) await this.createWallet()
    this.started = true
    this.stopped = false
    if (this.opts.renewInterval &&
      this.opts.autoRenew !== false)
      this.startHeart()
    this.events.emit('nkn:pubsub:start', this)
    return this
  }
  async stop() {
    if (!this.started) return this
    this.stopped = true
    this.stopHeart()
    this.started = false
    if (this._ownsNativeWallet && this.wallet &&
      _.isFunction(this.wallet.close)) {
      this.wallet.close()
      this.wallet = null
      this._ownsNativeWallet = false
    }
    this.events.emit('nkn:pubsub:stop', this)
    return this
  }
  async rememberTopic(topic, value = {}) {
    const store = this.getTopicStore()
    if (!store || !_.isFunction(store.put)) return value
    await store.put(this.getTopicKey(topic), {
      ...(value || {}),
      topic: String(topic),
      updatedAt: Date.now(),
    })
    return value
  }
  async forgetTopic(topic) {
    const store = this.getTopicStore()
    if (!store || !_.isFunction(store.del)) return true
    await store.del(this.getTopicKey(topic))
    return true
  }
  async subscribe(topic, meta = {}, opts = {}) {
    await this.start()
    const chainTopic = this.resolveTopic(topic, opts)
    const duration = opts.duration || this.opts.subDuration || 100
    const identifier = this.getIdentifier()
    const textMeta = this.normalizeMeta(meta)
    const result = await this.wallet.subscribe(
      chainTopic,
      duration,
      identifier,
      textMeta,
      opts,
    )
    const height = await this.getBlockHeight()
    this.topics[chainTopic] = {
      topic: chainTopic,
      source: String(topic),
      meta,
      duration,
      next: height != null ? height + duration : null,
    }
    await this.rememberTopic(chainTopic, {
      duration,
      identifier,
      meta,
      source: String(topic),
    })
    this.events.emit(
      'subscribe',
      chainTopic,
      meta,
      opts,
      result,
      this,
    )
    return result
  }
  async unsubscribe(topic, opts = {}) {
    await this.start()
    const chainTopic = this.resolveTopic(topic, opts)
    const result = await this.wallet.unsubscribe(
      chainTopic,
      this.getIdentifier(),
      opts,
    )
    delete this.topics[chainTopic]
    await this.forgetTopic(chainTopic)
    this.events.emit(
      'unsubscribe',
      chainTopic,
      opts,
      result,
      this,
    )
    return result
  }
  async getSubscribers(topic, opts = {}) {
    await this.start()
    topic = this.resolveTopic(topic, opts)
    const withMeta = opts.withMeta !== false
    const out = await this.wallet.getSubscribers(topic, {
      meta: withMeta,
      ...opts,
    })
    const subscribers = out && out.subscribers
      ? out.subscribers
      : {}
    if (!withMeta) {
      const addrs = Object.keys(subscribers)
      this.events.emit(
        'subscribers',
        topic,
        addrs,
        opts,
        this,
      )
      return addrs
    }
    const entries = Object.keys(subscribers).map(addr => ({
      addr,
      meta: this.parseMeta(subscribers[addr]),
    }))
    this.events.emit(
      'subscribers',
      topic,
      entries,
      opts,
      this,
    )
    return entries
  }
  async getBlockHeight() {
    if (!this.wallet ||
      !_.isFunction(this.wallet.getLatestBlock)) {
      return null
    }
    try {
      const block = await this.wallet.getLatestBlock()
      return block && block.height != null
        ? block.height
        : null
    } catch (err) {
      this.events.emit('error', err, this)
      return null
    }
  }
  async getSubscription(topic, addr, opts = {}) {
    await this.start()
    if (!this.wallet ||
      !_.isFunction(this.wallet.getSubscription)) {
      return null
    }
    const chainTopic = this.resolveTopic(topic, opts)
    return this.wallet.getSubscription(
      chainTopic,
      addr || this.getSubscriberAddr(),
    )
  }
  async getSubscriptionExpiry(topic, addr, opts = {}) {
    const sub = await this.getSubscription(topic, addr, opts)
    const exp = sub && sub.expiresAt
    if (!exp) return exp || 0
    const height = await this.getBlockHeight()
    return height != null ? exp - height : exp
  }
  async renew(height) {
    if (height == null) height = await this.getBlockHeight()
    if (height == null) return []
    const renewed = []
    for (const chainTopic of Object.keys(this.topics)) {
      const entry = this.topics[chainTopic]
      const before = this.opts.renewBefore || 0
      if (entry.next != null &&
        entry.next > height + before) {
        continue
      }
      await this.subscribe(
        entry.source || chainTopic,
        entry.meta,
        { duration: entry.duration },
      )
      this.events.emit(
        'renew',
        chainTopic,
        height,
        this,
      )
      renewed.push(chainTopic)
    }
    return renewed
  }
  startHeart(opts = {}) {
    if (this._heart || !this.opts.renewInterval) return this
    const interval = opts.interval || this.opts.renewInterval
    this._heart = setInterval(() => {
      this.renew().catch(err => {
        this.events.emit('error', err, this)
      })
    }, interval)
    if (_.isFunction(this._heart.unref)) this._heart.unref()
    return this
  }
  stopHeart() {
    if (this._heart) {
      clearInterval(this._heart)
      this._heart = null
    }
    return this
  }
  async waitForSubscribers(topic, opts = {}) {
    await this.start()
    const min = opts.min || 1
    const interval = opts.interval || 1000
    const timeout = opts.timeout || 0
    const startedAt = this._now()
    while (!this.stopped) {
      const subs = await this.getSubscribers(topic, opts)
      const list = _.isArray(subs) ? subs : []
      if (list.length >= min) {
        this.events.emit(
          'rendezvous',
          topic,
          list,
          this,
        )
        return list
      }
      if (timeout &&
        this._now() - startedAt >= timeout) {
        throw new Error(
          `rendezvous timeout for ${topic}`,
        )
      }
      await this._sleep(interval)
    }
    throw new Error('rendezvous aborted')
  }
}

module.exports = NknPubsubRuntime
