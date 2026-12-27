// lib/newk.js

const { _, Events } = require('./utils')
const Identity = require('./core/identity')
const Router = require('./core/router')
const Store = require('./core/store')
const MemTransport = require('./transport/mem-transport')
const MemPubsub = require('./pubsub/mem-pubsub')
const { unwrap } = require('./transport/result')

class Newk {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.identity = null
    this.store = null
    this.router = null
    this.transport = null
    this.pubsub = null
    this.services = {}
    this.wallet = null
    this.started = false
    this.startTask = null
    this.startOwner = null
    this.stopTask = null
    this.generation = 0
  }
  static async init(opts = {}) {
    const app = new this(opts)
    await app.init(opts)
    return app
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    this.identity = await this.createIdentity(this.opts)
    this.store = await this.createStore(this.opts)
    this.router = await this.createRouter(this.opts)
    this.transport = await this.createTransport(this.opts)
    this.pubsub = await this.createPubsub(this.opts)
    this.wallet = this.pubsub && this.pubsub.wallet ? this.pubsub.wallet : null
    await this.initServices(this.opts)
    if (this.opts.autoStart !== false) await this.start()
    return this
  }
  extendOpts(opts = {}, extra = {}) {
    return {
      ...this.opts,
      ...opts,
      events: this.events,
      ...extra,
    }
  }
  async createIdentity(opts = {}) {
    let { identity } = opts
    const xopts = this.extendOpts(opts)
    if (identity && !_.isFunction(identity))
      return identity
    if (!identity) identity = Identity
    if (_.isFunction(identity)) identity = new identity(xopts)
    if (_.isFunction(identity.init)) await identity.init(xopts)
    return identity
  }
  async createStore(opts = {}) {
    let { store } = opts
    const xopts = this.extendOpts(opts, {
      autoStart: false,
      identity: this.identity,
    })
    if (!store) store = Store
    if (_.isFunction(store)) store = new store(xopts)
    if (_.isFunction(store.init)) await store.init(xopts)
    return store
  }
  async createRouter(opts = {}) {
    let { router } = opts
    const xopts = this.extendOpts(opts, {
      identity: this.identity,
      store: this.store,
    })
    if (!router) router = Router
    if (_.isFunction(router)) router = new router(xopts)
    return router
  }
  async createTransport(opts = {}) {
    let { transport } = opts
    const xopts = this.extendOpts(opts, {
      autoStart: false,
      identity: this.identity,
      store: this.store,
      router: this.router,
    })
    if (!transport) transport = MemTransport
    if (_.isFunction(transport)) transport = new transport(xopts)
    if (_.isFunction(transport.init)) await transport.init(xopts)
    return transport
  }
  async createPubsub(opts = {}) {
    let { pubsub } = opts
    const xopts = this.extendOpts(opts, {
      autoStart: false,
      identity: this.identity,
      store: this.store,
      router: this.router,
      transport: this.transport,
    })
    if (pubsub === false) return null
    if (!pubsub) pubsub = MemPubsub
    if (_.isFunction(pubsub)) pubsub = new pubsub(xopts)
    if (_.isFunction(pubsub.init)) await pubsub.init(xopts)
    return pubsub
  }
  getSyncServiceType() {
    return require('./services/sync-service')
  }
  getWebrtcServiceType() {
    return require('./services/webrtc-service')
  }
  getWebrtcServiceOpts(opts = {}) {
    return { ...opts }
  }
  getSyncServiceOpts(opts = {}) {
    return { ...opts }
  }
  async initServices(opts = {}) {
    const tasks = []
    if (opts.sync) {
      const syncOpts = opts.sync === true ? {} : opts.sync
      tasks.push(this.use(this.getSyncServiceType(), {
        name: 'sync',
        ...this.getSyncServiceOpts(syncOpts),
      }))
    }
    const rtcOpts = opts.rtc || opts.webrtc
    if (rtcOpts) {
      const serviceOpts = rtcOpts === true
        ? {}
        : rtcOpts
      tasks.push(this.use(
        this.getWebrtcServiceType(),
        {
          name: 'rtc',
          ...this.getWebrtcServiceOpts(
            serviceOpts,
          ),
        },
      ))
    }
    await Promise.all(tasks)

    return this
  }
  createServiceOpts(opts = {}, extra = {}) {
    return this.extendOpts(opts, {
      newk: this,
      identity: this.identity,
      store: this.store,
      router: this.router,
      transport: this.transport,
      pubsub: this.pubsub,
      wallet: this.wallet,
      ...extra,
    })
  }
  getServiceName(service, opts = {}) {
    return opts.name ||
      service.name ||
      _.kebabCase(
        service.constructor && service.constructor.name || 'service'
      )
  }
  getService(name) {
    return this.services[name] || null
  }
  hasService(name) {
    return !!this.getService(name)
  }
  attachServiceMethods(service, opts = {}) {
    if (_.isFunction(service.attach)) {
      service.attach(this, this.createServiceOpts(opts))
      return service
    }
    const methods = opts.methods || service.methods || []
    for (const name of methods) {
      if (!_.isFunction(service[name])) continue
      if (this[name] && !opts.overrideMethods) continue
      this[name] = service[name].bind(service)
    }
    return service
  }
  registerService(name, service, opts = {}) {
    this.services[name] = service
    this.attachServiceMethods(service, opts)
    return service
  }
  start() {
    if (this.stopTask)
      return this.stopTask.then(() => this.start())
    if (this.startTask)
      return this.startTask
    if (this.started)
      return Promise.resolve(this)
    const generation = this.generation
    this.startTask = Promise.resolve().then(() => this.runStart(generation))
      .finally(() => {
        this.startTask = null
        this.startOwner = null
      })
    return this.startTask
  }
  async runStart(generation) {
    const step = async (owner, ...args) => {
      if (generation !== this.generation)
        throw new Error('Newk start stopped')
      if (owner && _.isFunction(owner.start)) {
        this.startOwner = owner
        await owner.start(...args)
        this.startOwner = null
      }
    }
    await step(this.store)
    await step(this.transport)
    await step(this.pubsub)
    this.wallet = this.pubsub && this.pubsub.wallet || this.wallet
    for (const service of Object.values(this.services))
      await step(service, this.createServiceOpts())
    if (generation !== this.generation)
      throw new Error('Newk start stopped')
    this.started = true
    this.events.emit('start', this)
    return this
  }
  stop() {
    if (this.stopTask)
      return this.stopTask
    this.generation += 1
    const starting = this.startTask
    const interrupt = starting && this.startOwner === this.transport
    this.stopTask = Promise.resolve().then(() => this.runStop(starting, interrupt))
      .finally(() => { this.stopTask = null })
    return this.stopTask
  }
  async runStop(starting, interrupt) {
    const wasStarted = this.started
    let failed = false
    let failure
    const owners = [
      ...Object.values(this.services).map(service => [
        service, [this.createServiceOpts()],
      ]),
      [this.pubsub, []],
      [this.transport, []],
      [this.store, []],
    ]
    const stopOwner = async (owner, args) => {
      if (!owner || !_.isFunction(owner.stop))
        return
      try {
        await owner.stop(...args)
      } catch (err) {
        if (!failed) {
          failed = true
          failure = err
        }
      }
    }
    // An NKN transport can wait for readiness indefinitely; stop it first
    // when it is the start stage, then unwind the store and other owners.
    if (interrupt)
      await stopOwner(this.transport, [])
    if (starting)
      await starting.catch(() => {})
    for (const [owner, args] of owners) {
      if (!interrupt || owner !== this.transport)
        await stopOwner(owner, args)
    }
    this.started = false
    if (wasStarted)
      this.events.emit('stop', this)
    if (failed)
      throw failure
    return this
  }
  route(action, fn, schema = null) {
    if (!this.router || !_.isFunction(this.router.route))
      throw new Error('Router not ready')
    return this.router.route(action, fn, schema)
  }
  unroute(action) {
    if (!this.router || !_.isFunction(this.router.unroute)) return this
    this.router.unroute(action)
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
  async send(to, action, data, opts = {}) {
    if (!this.transport || !_.isFunction(this.transport.send))
      throw new Error('Transport not ready')
    const payload = this.router.encode(action, data, opts)
    return unwrap(
      await this.transport.send(
        to,
        payload,
        opts,
      ),
    )
  }
  async cast(to, action, data, opts = {}) {
    if (!this.transport || !_.isFunction(this.transport.cast))
      throw new Error('Transport not ready')
    const payload = this.router.encode(action, data, opts)
    unwrap(
      await this.transport.cast(
        to,
        payload,
        opts,
      ),
    )
    return true
  }
  async subscribe(topic, meta = {}, opts = {}) {
    if (!this.pubsub || !_.isFunction(this.pubsub.subscribe))
      throw new Error('Pubsub not ready')
    return this.pubsub.subscribe(topic, meta, opts)
  }
  async unsubscribe(topic, opts = {}) {
    if (!this.pubsub || !_.isFunction(this.pubsub.unsubscribe))
      throw new Error('Pubsub not ready')
    return this.pubsub.unsubscribe(topic, opts)
  }
  async getSubscribers(topic, opts = {}) {
    if (!this.pubsub || !_.isFunction(this.pubsub.getSubscribers))
      throw new Error('Pubsub not ready')
    return this.pubsub.getSubscribers(topic, opts)
  }
  async waitForSubscribers(topic, opts = {}) {
    if (!this.pubsub || !_.isFunction(this.pubsub.waitForSubscribers))
      throw new Error('Pubsub not ready')
    return this.pubsub.waitForSubscribers(topic, opts)
  }
  async publish(topic, action, data, opts = {}) {
    if (!this.pubsub || !_.isFunction(this.pubsub.publish))
      throw new Error('Pubsub not ready')
    const payload = this.router.encode(action, data, opts)
    const result = await this.pubsub.publish(
      topic,
      payload,
      opts,
    )
    if (!opts.awaitReply || !Array.isArray(result))
      return result
    return result.map(entry => {
      return {
        ...entry,
        result: unwrap(entry.result),
      }
    })
  }
  async use(plugin, opts = {}) {
    const xopts = this.createServiceOpts(opts)
    if (_.isFunction(plugin)) {
      const isClass = plugin.prototype &&
        plugin.prototype.constructor === plugin
      plugin = isClass ? new plugin(xopts) : plugin(this, xopts)
      if (plugin && _.isFunction(plugin.then)) plugin = await plugin
    }
    if (!plugin) return this
    if (_.isFunction(plugin.init))
      await plugin.init(xopts)
    const name = this.getServiceName(
      plugin,
      opts,
    )
    const service = this.registerService(
      name,
      plugin,
      opts,
    )
    if (
      this.started &&
      _.isFunction(service.start)
    ) {
      await service.start(
        this.createServiceOpts(opts),
      )
    }
    return service
  }
}

module.exports = Newk
