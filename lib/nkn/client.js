// lib/nkn/client.js
const { _, Events } = require('../utils')
const codec = require('../wire/codec')
const getNknSdk = require('./sdk')
const {
  toBytes,
} = require('../bytes')

const DEFAULT_MAX_FRAME_BYTES = 1000000

function hasSource(raw) {
  return !!raw &&
    typeof raw.src === 'string' &&
    raw.src.trim().length > 0
}

function socketOpen(socket) {
  if (!socket || typeof socket.readyState !== 'number')
    return null
  return socket.readyState === 1
}

function payloadSize(value) {
  if (value == null)
    return -1
  if (typeof value === 'string')
    return toBytes(value).byteLength
  if (typeof value.byteLength === 'number')
    return value.byteLength
  return -1
}

class NknClient {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.identity = opts.identity || null
    this.client = null
    this.connected = false
    this.rpcServerAddr = opts.rpcServerAddr || null
    this.numSubClients = opts.numSubClients || null
    this.nodes = {}
    this.nkn = opts.nkn || opts.nknSdk || null
    this.ClientType = opts.ClientType || null
    this.MultiClientType = opts.MultiClientType || null
    this.onRequest = opts.onRequest || null
    this.generation = 0
    this.unitReady = new WeakMap()
    this.registeredSockets = new WeakMap()
    this.boundSockets = new WeakSet()
  }
  async init(opts = {}) {
    this.opts = { ...this.opts, ...opts }
    if (opts.events) this.events = opts.events
    if (opts.identity) this.identity = opts.identity
    if (opts.rpcServerAddr) this.rpcServerAddr = opts.rpcServerAddr
    if (opts.numSubClients != null) this.numSubClients = opts.numSubClients
    if (opts.nkn || opts.nknSdk)
      this.nkn = opts.nkn || opts.nknSdk
    if (opts.ClientType) this.ClientType = opts.ClientType
    if (opts.MultiClientType)
      this.MultiClientType = opts.MultiClientType
    return this
  }
  getSeed() {
    if (this.client && _.isFunction(this.client.getSeed))
      return this.client.getSeed()
    return this.identity ? this.identity.seed : null
  }
  getPublicKey() {
    if (this.client && _.isFunction(this.client.getPublicKey))
      return this.client.getPublicKey()
    return this.identity ? this.identity.pubk : null
  }
  getAddr() {
    if (this.client && this.client.addr) return this.client.addr
    if (this.identity && _.isFunction(this.identity.getAddr))
      return this.identity.getAddr()
    return null
  }
  getIdentifier() {
    return this.identity ? this.identity.id : null
  }
  getMinReady() {
    return Math.max(1, Number(this.opts.minReady) || 1)
  }
  getMaxFrameBytes() {
    const value = Number(this.opts.maxFrameBytes)
    return Number.isSafeInteger(value) && value > 0
      ? value
      : DEFAULT_MAX_FRAME_BYTES
  }
  getClientOpts(
    rpcServerAddr = this.rpcServerAddr,
    numSubClients = this.numSubClients,
  ) {
    return _.omitBy({
      identifier: this.getIdentifier() || undefined,
      seed: this.getSeed() || undefined,
      rpcServerAddr: rpcServerAddr || undefined,
      numSubClients: numSubClients > 1 ? numSubClients : undefined,
      originalClient: this.opts.originalClient,
      responseTimeout: this.opts.responseTimeout,
      connectTimeout: this.opts.connectTimeout,
      reconnectIntervalMin: this.opts.reconnectIntervalMin,
      reconnectIntervalMax: this.opts.reconnectIntervalMax,
      msgHoldingSeconds: this.opts.msgHoldingSeconds,
      encrypt: this.opts.encrypt,
      tls: this.opts.tls,
      webrtc: this.opts.nknWebrtc,
      stunServerAddr: this.opts.stunServerAddr,
      worker: this.opts.worker,
      simNetwork: this.opts.simNetwork,
      clock: this.opts.clock,
    }, value => value == null)
  }
  getSdk() {
    return getNknSdk({ nkn: this.nkn })
  }
  createClient(
    rpcServerAddr = this.rpcServerAddr,
    numSubClients = this.numSubClients,
  ) {
    const opts = this.getClientOpts(
      rpcServerAddr,
      numSubClients,
    )
    let ClientType = this.ClientType
    let MultiClientType = this.MultiClientType

    if (!ClientType ||
        (numSubClients > 1 && !MultiClientType)) {
      const sdk = this.getSdk()
      ClientType = ClientType || sdk.Client
      MultiClientType = MultiClientType || sdk.MultiClient
    }

    if (numSubClients > 1)
      return new MultiClientType(opts)
    return new ClientType(opts)
  }
  async create(
    rpcServerAddr = this.rpcServerAddr,
    numSubClients = this.numSubClients,
  ) {
    await this.close()
    this.rpcServerAddr = rpcServerAddr || null
    this.numSubClients = numSubClients || 1
    this.nodes = {}
    this.connected = false
    this.client = this.createClient(this.rpcServerAddr, this.numSubClients)
    this.bind(this.client)
    return this.client
  }
  decodeInbound(raw) {
    if (!hasSource(raw) || raw.isEncrypted !== true)
      return null
    const size = payloadSize(raw.payload)
    if (size < 0 || size > this.getMaxFrameBytes())
      return null

    let body
    try {
      body = codec.decode(raw.payload)
    } catch (err) {
      return null
    }

    if (!_.isObject(body)) {
      return {
        src: raw.src,
        payload: body,
        meta: {},
        noReply: raw.noReply === true,
      }
    }

    return {
      ...body,
      // The decoded Newk frame is remote-controlled. The authenticated NKN
      // envelope source is the only source forwarded to the transport.
      src: raw.src,
      noReply: raw.noReply === true,
    }
  }
  isCurrent(client, generation) {
    return this.client === client &&
      this.generation === generation
  }
  bindSocket(client, generation, owner = this.client) {
    const socket = client && client.ws
    if (!socket)
      return this
    this.registeredSockets.set(client, socket)
    if (this.boundSockets.has(socket))
      return this
    this.boundSockets.add(socket)

    const onClose = event => {
      if (!this.isCurrent(owner, generation) || client.ws !== socket)
        return
      this.unitReady.set(client, false)
      this.refreshReadiness({
        reason: 'sdk-close',
        event,
      })
    }

    if (_.isFunction(socket.addEventListener))
      socket.addEventListener('close', onClose)
    else if (_.isFunction(socket.on))
      socket.on('close', onClose)
    return this
  }
  unitIsReady(client) {
    if (!client || client.isClosed || client.closed)
      return false
    if (client.isReady === false)
      return false
    const open = socketOpen(client.ws)
    if (open != null)
      return open && this.registeredSockets.get(client) === client.ws
    if (this.unitReady.has(client))
      return this.unitReady.get(client)
    if (_.isFunction(client.getReadyCount))
      return client.getReadyCount() > 0
    return !!(client.isReady || client.ready)
  }
  refreshReadiness(data = null) {
    const readyCount = this.getReadyCount()
    const ready = readyCount >= this.getMinReady()
    if (ready && !this.connected) {
      this.connected = true
      this.events.emit('connect', data, this)
    } else if (!ready && this.connected) {
      this.connected = false
      this.events.emit('disconnect', {
        readyCount,
        minReady: this.getMinReady(),
        ...(data || {}),
      }, this)
    }
    return ready
  }
  bind(client = this.client) {
    if (!client) return this
    if (client !== this.client)
      this.client = client
    const generation = this.generation
    const active = () => this.isCurrent(client, generation)

    client.onMessage(async raw => {
      if (!active()) return false
      const msg = this.decodeInbound(raw)
      if (!msg) return false

      let reply
      if (_.isFunction(this.onRequest))
        reply = await this.onRequest(msg)
      if (!active()) return false

      this.events.emit('message', msg, this)
      if (reply === undefined ||
          reply === null ||
          raw.noReply) {
        return undefined
      }
      return toBytes(codec.encode(reply))
    })
    client.onConnect(data => {
      if (!active()) return
      this.unitReady.set(client, true)
      this.bindSocket(client, generation, client)
      if (data && data.node) this.noteNode(data.node)
      this.refreshReadiness(data)
    })
    if (_.isFunction(client.onConnectFailed)) {
      client.onConnectFailed(err => {
        if (active()) this.events.emit('connectFailed', err, this)
      })
    }
    if (_.isFunction(client.onWsError)) {
      client.onWsError(err => {
        if (active()) this.events.emit('wsError', err, this)
      })
    }
    if (!client.clients) return this
    for (const clientID of Object.keys(client.clients)) {
      const sub = client.clients[clientID]
      sub.onConnect(data => {
        if (!active()) return
        this.unitReady.set(sub, true)
        this.bindSocket(sub, generation, client)
        if (data && data.node) this.noteNode(data.node, clientID)
        this.events.emit('subConnect', clientID, data, this)
        this.refreshReadiness(data)
      })
      if (_.isFunction(sub.onConnectFailed)) {
        sub.onConnectFailed(err => {
          if (active())
            this.events.emit('subConnectFailed', clientID, err, this)
        })
      }
      if (_.isFunction(sub.onWsError)) {
        sub.onWsError(err => {
          if (active())
            this.events.emit('subWsError', clientID, err, this)
        })
      }
    }
    return this
  }
  noteNode(node, clientID = null) {
    if (!node || !node.rpcAddr) return null
    const item = {
      rpcAddr: node.rpcAddr,
      wsAddr: node.wsAddr || null,
      addr: node.addr || null,
      clientID,
    }
    const isNew = !this.nodes[item.rpcAddr]
    this.nodes[item.rpcAddr] = item
    this.events.emit('node', item, isNew, this)
    return item
  }
  getNodes() {
    return Object.values(this.nodes)
  }
  getReadyCount(client = this.client) {
    if (!client) return 0
    if (client.clients && Object.keys(client.clients).length) {
      return Object.keys(client.clients)
        .filter(clientID => this.unitIsReady(client.clients[clientID]))
        .length
    }
    if (this.unitIsReady(client)) return 1
    return 0
  }
  isReady(client = this.client) {
    return this.getReadyCount(client) >= this.getMinReady()
  }
  async send(to, payload, opts = {}) {
    if (!this.client) throw new Error('NknClient not created')
    const authenticatedReplies =
      opts.authenticatedReplies ||
      this.opts.authenticatedReplies
    if (opts.encrypt === false ||
        (!authenticatedReplies &&
          opts.encrypt == null &&
          this.opts.encrypt === false)) {
      throw new Error('Newk NKN routed messages require encryption')
    }
    const sendOpts = authenticatedReplies
      ? { ...opts, encrypt: true }
      : opts
    const addr = _.isObject(to) ? to.addr : to
    const bytes = toBytes(payload)
    this.events.emit(
      'send',
      addr,
      bytes,
      sendOpts,
      this,
    )
    return this.client.send(
      addr,
      bytes,
      sendOpts,
    )
  }
  async close() {
    const client = this.client
    this.generation += 1
    this.client = null
    this.connected = false
    if (!client) return this
    try {
      await client.close()
    } catch (err) {
      this.events.emit('closeError', err, this)
    }
    this.events.emit('close', this)
    return this
  }
}

module.exports = NknClient
