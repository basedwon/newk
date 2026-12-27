// lib/services/secure-messaging-service.js

const { Events } = require('../utils')
const codec = require('../wire/codec')
const { request } = require('./request-result')
const {
  toBytes,
  bytesToHex,
  bytesToBase64,
  base64ToBytes,
  hexToBytes,
  utf8ToBytes,
} = require('../bytes')
const crypto = require('../secure/crypto')
const {
  X3DHIdentity,
  makeInitial,
  respond,
  verifyBundle,
} = require('../secure/x3dh')
const DoubleRatchet = require(
  '../secure/double-ratchet'
)
const RatchetStateStore = require(
  '../secure/ratchet-state-store'
)
const PersistentRatchet = require(
  '../secure/persistent-ratchet'
)

const VERSION = 1
const PREKEY_ROUTE = 'secure/v1/prekey'
const BOOTSTRAP_ROUTE = 'secure/v1/bootstrap'
const REQUEST_ROUTE = 'secure/v1/request'
const CAST_ROUTE = 'secure/v1/cast'
const INTERNAL_PREFIX = 'secure/v1/'

function isHexKey(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{64}$/i.test(value)
}

function sanitizeOpts(opts = {}) {
  const out = {
    ...opts,
  }
  delete out.storageKey
  delete out.identity
  delete out.store
  delete out.newk
  delete out.router
  delete out.transport
  delete out.pubsub
  delete out.wallet
  delete out.events

  if (
    out.secure &&
    typeof out.secure === 'object'
  ) {
    out.secure = {
      ...out.secure,
    }
    delete out.secure.storageKey
  }
  return out
}

function storageKey(value) {
  if (!value)
    return null
  return crypto.copy(
    crypto.assertBytes(
      isHexKey(value)
        ? hexToBytes(value)
        : value,
      crypto.KEY_BYTES,
      'secure storage key',
    ),
  )
}

function publicKeyFromAddr(addr) {
  const value = String(addr || '')
  const tail = value.split('.').pop()
  if (!/^[0-9a-f]{64}$/i.test(tail)) {
    throw new Error(
      'Secure peer address must end in a sovereign public key',
    )
  }
  return hexToBytes(tail)
}

function sessionHex(value) {
  return bytesToHex(
    crypto.assertBytes(
      value,
      crypto.KEY_BYTES,
      'secure session id',
    ),
  )
}

function messageSessionId(message) {
  if (
    !message ||
    !message.header ||
    !message.header.sessionId
  ) {
    throw new Error(
      'Secure message session id required',
    )
  }
  return message.header.sessionId
}

function normalizeContract(contract = {}) {
  if (
    !contract ||
    typeof contract !== 'object' ||
    Array.isArray(contract)
  ) {
    return {
      requestSchema: contract || null,
      responseSchema: null,
      meta: {},
      version: VERSION,
    }
  }

  const hasContractKeys =
    Object.prototype.hasOwnProperty.call(
      contract,
      'request',
    ) ||
    Object.prototype.hasOwnProperty.call(
      contract,
      'requestSchema',
    ) ||
    Object.prototype.hasOwnProperty.call(
      contract,
      'response',
    ) ||
    Object.prototype.hasOwnProperty.call(
      contract,
      'responseSchema',
    ) ||
    Object.prototype.hasOwnProperty.call(
      contract,
      'meta',
    ) ||
    Object.prototype.hasOwnProperty.call(
      contract,
      'version',
    )

  if (!hasContractKeys) {
    return {
      requestSchema: contract,
      responseSchema: null,
      meta: {},
      version: VERSION,
    }
  }

  return {
    requestSchema:
      contract.requestSchema ||
      contract.request ||
      null,
    responseSchema:
      contract.responseSchema ||
      contract.response ||
      null,
    meta:
      contract.meta &&
      typeof contract.meta === 'object'
        ? { ...contract.meta }
        : {},
    version:
      contract.version == null
        ? VERSION
        : Number(contract.version),
  }
}

class SecureMessagingService {
  constructor(opts = {}) {
    this.opts = {
      prekeyCount: 8,
      autoConnect: true,
      ...sanitizeOpts(opts),
    }
    this.events = opts.events || new Events(opts)

    Object.defineProperty(this, 'newk', {
      value: opts.newk || null,
      enumerable: false,
      writable: true,
    })
    Object.defineProperty(this, 'identity', {
      value: opts.identity || null,
      enumerable: false,
      writable: true,
    })
    Object.defineProperty(this, 'store', {
      value: opts.store || null,
      enumerable: false,
      writable: true,
    })
    this.x3dh = null
    this.stateStore = null
    this.peerStore = null
    this.bootstrapStore = null
    this.pendingStore = null
    this.sessions = new Map()
    this.bootstrapIndex = new Map()
    this.pending = new Map()
    this.connecting = new Map()
    this.contracts = new Map()
    this.routesBound = false
    this.started = false

    Object.defineProperty(this, '_storageKey', {
      value: storageKey(opts.storageKey),
      enumerable: false,
      writable: true,
    })
  }
  async init(opts = {}) {
    this.opts = {
      ...this.opts,
      ...sanitizeOpts(opts),
    }
    if (opts.events)
      this.events = opts.events
    if (opts.newk)
      this.newk = opts.newk
    if (opts.identity)
      this.identity = opts.identity
    if (opts.store)
      this.store = opts.store
    if (opts.storageKey) {
      crypto.wipe(this._storageKey)
      this._storageKey = storageKey(
        opts.storageKey,
      )
    }

    this.initX3DH()
    this.initPersistence()
    if (this.newk)
      this.bindRoutes()
    return this
  }
  initX3DH() {
    if (this.x3dh)
      return this.x3dh
    if (!this.identity) {
      throw new Error(
        'SecureMessagingService requires identity',
      )
    }

    const xopts = {
      ...(this.opts.x3dh || {}),
    }
    if (
      !xopts.oneTimePrekeys &&
      this.opts.prekeyCount > 0
    ) {
      xopts.oneTimePrekeys = []
      for (
        let i = 0;
        i < this.opts.prekeyCount;
        i++
      ) {
        xopts.oneTimePrekeys.push({
          id: i + 1,
          seed: crypto.randomBytes(
            crypto.KEY_BYTES,
          ),
        })
      }
    }

    this.x3dh = new X3DHIdentity(
      this.identity,
      xopts,
    )
    return this.x3dh
  }
  initPersistence() {
    if (!this._storageKey || !this.store)
      return null
    if (typeof this.store.sub !== 'function') {
      throw new Error(
        'Secure durable state requires Store.sub()',
      )
    }
    if (this.stateStore)
      return this.stateStore

    this.stateStore = new RatchetStateStore({
      store: this.store.sub(
        'secure-ratchets',
      ),
      storageKey: this._storageKey,
    })
    this.peerStore = this.store.sub(
      'secure-peers',
    )
    this.bootstrapStore = this.store.sub(
      'secure-bootstraps',
    )
    this.pendingStore = this.store.sub(
      'secure-pending',
    )
    return this.stateStore
  }
  attach(newk) {
    if (newk)
      this.newk = newk

    const self = this
    const secure = async function (
      peer,
      action,
      data,
      opts = {},
    ) {
      return self.send(
        peer,
        action,
        data,
        opts,
      )
    }

    secure.connect = this.connect.bind(this)
    secure.send = this.send.bind(this)
    secure.cast = this.cast.bind(this)
    secure.route = this.route.bind(this)
    secure.define = this.define.bind(this)
    secure.has = this.has.bind(this)
    secure.status = this.status.bind(this)
    secure.bundle = this.bundle.bind(this)
    secure.close = this.close.bind(this)
    secure.forget = this.forget.bind(this)

    newk.secure = secure
    return this
  }
  bindRoutes() {
    if (!this.newk || this.routesBound)
      return this

    this.newk.route(
      PREKEY_ROUTE,
      async () => {
        return this.bundle({
          reserveOneTime: true,
        })
      },
    )
    this.newk.route(
      BOOTSTRAP_ROUTE,
      async (data, msg, ctx) => {
        return this.acceptBootstrap(
          data,
          ctx,
        )
      },
      {
        initial: 'object',
        message: 'object',
      },
    )
    this.newk.route(
      REQUEST_ROUTE,
      async (data, msg, ctx) => {
        return this.acceptRequest(
          data,
          ctx,
        )
      },
      {
        message: 'object',
      },
    )
    this.newk.route(
      CAST_ROUTE,
      async (data, msg, ctx) => {
        return this.acceptCast(
          data,
          ctx,
        )
      },
      {
        message: 'object',
      },
    )

    this.routesBound = true
    return this
  }
  async start() {
    if (!this.x3dh)
      this.initX3DH()
    this.started = true
    return this
  }
  async savePending(peer, pending) {
    if (!this.pendingStore)
      return null

    const value = bytesToBase64(
      codec.encode({
        v: VERSION,
        peer,
        sessionId:
          sessionHex(pending.sessionId),
        initial: pending.initial,
        signedPrekey: pending.signedPrekey,
        message: pending.message,
      }),
    )
    await this.pendingStore.put(
      this.peerKey(peer),
      value,
    )
    return value
  }
  async loadPending(peer) {
    const local =
      this.pending.get(peer)
    if (local)
      return local
    if (
      !this.pendingStore ||
      !this.stateStore
    ) {
      return null
    }

    const raw = await this.pendingStore.get(
      this.peerKey(peer),
    )
    if (!raw)
      return null

    const value = codec.decode(
      base64ToBytes(raw),
    )
    if (
      !value ||
      value.v !== VERSION ||
      value.peer !== peer ||
      !isHexKey(value.sessionId) ||
      !value.initial ||
      typeof value.initial.id !== 'string' ||
      (value.signedPrekey != null && !isHexKey(value.signedPrekey)) ||
      !value.message
    ) {
      throw new Error(
        'Invalid secure pending-bootstrap record',
      )
    }

    const sessionId =
      hexToBytes(value.sessionId)
    if (
      sessionHex(
        messageSessionId(value.message),
      ) !== value.sessionId
    ) {
      throw new Error(
        'Secure pending-bootstrap session mismatch',
      )
    }

    const ratchet =
      await this.openRatchet(sessionId)
    const pending = {
      initial: value.initial,
      signedPrekey: value.signedPrekey,
      sessionId,
      ratchet,
      message: value.message,
    }
    this.pending.set(peer, pending)
    return pending
  }
  async closePending(peer) {
    const pending =
      this.pending.get(peer)
    if (!pending)
      return false
    if (
      pending.ratchet &&
      typeof pending.ratchet.close ===
        'function'
    ) {
      pending.ratchet.close()
    }
    this.pending.delete(peer)
    return true
  }
  async discardPending(peer) {
    let pending =
      this.pending.get(peer)
    if (!pending) {
      pending =
        await this.loadPending(peer)
    }

    if (pending) {
      if (
        pending.ratchet &&
        typeof pending.ratchet.close ===
          'function'
      ) {
        pending.ratchet.close()
      }
      if (
        this.stateStore &&
        pending.sessionId
      ) {
        await this.stateStore.remove(
          pending.sessionId,
        )
      }
    }
    if (this.pendingStore) {
      await this.pendingStore.del(
        this.peerKey(peer),
      )
    }
    this.pending.delete(peer)
    return !!pending
  }
  async stop() {
    for (const record of this.sessions.values()) {
      if (
        record.ratchet &&
        typeof record.ratchet.close ===
          'function'
      ) {
        record.ratchet.close()
      }
    }
    this.sessions.clear()
    this.bootstrapIndex.clear()
    this.connecting.clear()
    for (
      const peer of
      [...this.pending.keys()]
    ) {
      await this.closePending(peer)
    }
    if (
      this.x3dh &&
      typeof this.x3dh.close === 'function'
    ) {
      this.x3dh.close()
    }
    this.x3dh = null
    this.started = false
    return this
  }
  bundle(opts = {}) {
    return this.x3dh.getBundle(opts)
  }
  normalizeAction(action) {
    if (
      !this.newk ||
      !this.newk.router
    ) {
      throw new Error(
        'SecureMessagingService requires router',
      )
    }
    const value =
      this.newk.router.normalize(action)
    if (value.startsWith(INTERNAL_PREFIX)) {
      throw new Error(
        'Secure internal routes are reserved',
      )
    }
    return value
  }
  define(action, contract = {}) {
    action = this.normalizeAction(action)
    const normalized =
      normalizeContract(contract)
    if (normalized.version !== VERSION) {
      throw new Error(
        'Unsupported secure method version',
      )
    }
    this.contracts.set(
      action,
      normalized,
    )
    return normalized
  }
  contract(action, opts = {}) {
    action = this.normalizeAction(action)
    const known =
      this.contracts.get(action) ||
      normalizeContract({})
    const override =
      normalizeContract({
        requestSchema:
          opts.requestSchema || null,
        responseSchema:
          opts.responseSchema || null,
        meta:
          opts.methodMeta || {},
        version:
          opts.methodVersion == null
            ? VERSION
            : opts.methodVersion,
      })

    const contract = {
      requestSchema:
        override.requestSchema ||
        known.requestSchema,
      responseSchema:
        override.responseSchema ||
        known.responseSchema,
      meta: {
        ...known.meta,
        ...override.meta,
      },
      version:
        override.version ||
        known.version ||
        VERSION,
    }
    if (contract.version !== VERSION) {
      throw new Error(
        'Unsupported secure method version',
      )
    }
    return contract
  }
  validate(schema, value, body = null) {
    if (!schema)
      return true
    return this.newk.router.validateData(
      value,
      schema,
      body,
    )
  }
  route(action, handler, contract = {}) {
    if (typeof handler !== 'function') {
      throw new Error(
        'secure.route() requires handler',
      )
    }
    action = this.normalizeAction(action)
    const method = this.define(
      action,
      contract,
    )

    return this.newk.route(
      action,
      async (data, msg, ctx = {}) => {
        if (!ctx.secure) {
          throw new Error(
            'Secure route requires secure session',
          )
        }
        if (
          ctx.secureMethodVersion !==
          method.version
        ) {
          throw new Error(
            'Secure method version mismatch',
          )
        }

        this.validate(
          method.requestSchema,
          data,
          {
            action,
            data,
            meta: ctx.meta || {},
          },
        )
        const result = await handler(
          data,
          msg,
          ctx,
        )
        this.validate(
          method.responseSchema,
          result,
          {
            action,
            data: result,
            meta: ctx.meta || {},
          },
        )
        return result
      },
    )
  }
  peerKey(peer) {
    return bytesToHex(
      crypto.hash(
        utf8ToBytes(String(peer)),
      ),
    )
  }
  async loadPeerMeta(peer) {
    if (!this.peerStore)
      return null
    const value = await this.peerStore.get(
      this.peerKey(peer),
    )
    if (!value)
      return null
    if (
      value.v !== VERSION ||
      value.peer !== peer ||
      !isHexKey(value.sessionId)
    ) {
      throw new Error(
        'Invalid secure peer record',
      )
    }
    return value
  }
  async retireSession(
    sessionId,
    keepSessionId = null,
  ) {
    if (!this.stateStore || !sessionId)
      return false
    const oldId = sessionHex(sessionId)
    const keepId = keepSessionId
      ? sessionHex(keepSessionId)
      : null
    if (keepId && oldId === keepId)
      return false
    return this.stateStore.remove(
      sessionId,
    )
  }
  async savePeerMeta(
    peer,
    sessionId,
    bootstrapId = null,
  ) {
    if (!this.peerStore)
      return null

    const value = {
      v: VERSION,
      peer,
      sessionId: sessionHex(sessionId),
      bootstrapId:
        bootstrapId || null,
    }
    await this.peerStore.put(
      this.peerKey(peer),
      value,
    )
    if (
      bootstrapId &&
      this.bootstrapStore
    ) {
      await this.bootstrapStore.put(
        bootstrapId,
        value,
      )
    }
    return value
  }
  async findBootstrap(peer, id) {
    const local =
      this.bootstrapIndex.get(id)
    if (local) {
      if (local.peer !== peer) {
        throw new Error(
          'Secure bootstrap peer mismatch',
        )
      }
      return local
    }

    const peerMeta =
      await this.loadPeerMeta(peer)
    if (
      peerMeta &&
      peerMeta.bootstrapId === id
    ) {
      return peerMeta
    }

    if (!this.bootstrapStore)
      return null
    const value =
      await this.bootstrapStore.get(id)
    if (!value)
      return null
    if (value.peer !== peer) {
      throw new Error(
        'Secure bootstrap peer mismatch',
      )
    }
    return value
  }
  async wrapRatchet(ratchet) {
    if (!this.stateStore)
      return ratchet
    return PersistentRatchet.create({
      ratchet,
      stateStore: this.stateStore,
    })
  }
  async openRatchet(sessionId) {
    if (!this.stateStore)
      return null
    return PersistentRatchet.open({
      stateStore: this.stateStore,
      sessionId,
    })
  }
  register(
    peer,
    sessionId,
    ratchet,
    opts = {},
  ) {
    const id = sessionHex(sessionId)
    const previous =
      this.sessions.get(peer)
    if (
      previous &&
      previous.ratchet !== ratchet &&
      previous.ratchet &&
      typeof previous.ratchet.close ===
        'function'
    ) {
      previous.ratchet.close()
    }

    const record = {
      peer,
      id,
      sessionId: crypto.copy(sessionId),
      ratchet,
      durable:
        ratchet instanceof PersistentRatchet,
      bootstrapId:
        opts.bootstrapId || null,
      queue: Promise.resolve(),
    }
    this.sessions.set(peer, record)
    if (record.bootstrapId) {
      this.bootstrapIndex.set(
        record.bootstrapId,
        {
          peer,
          sessionId: id,
          bootstrapId:
            record.bootstrapId,
        },
      )
    }

    this.events.emit(
      'secure:session',
      this.publicSession(record),
      this,
    )
    return record
  }
  async loadSession(
    peer,
    expectedSessionId = null,
  ) {
    let record = this.sessions.get(peer)
    if (record) {
      if (
        expectedSessionId &&
        record.id !==
          sessionHex(expectedSessionId)
      ) {
        throw new Error(
          'Secure session mismatch',
        )
      }

      if (
        record.ratchet &&
        typeof record.ratchet.status ===
          'function'
      ) {
        const status =
          record.ratchet.status()
        if (!status.open) {
          record.ratchet.close()
          this.sessions.delete(peer)
          record = null
        }
      }

      if (record)
        return record
    }

    if (!this.stateStore)
      return null

    const meta = await this.loadPeerMeta(peer)
    if (!meta)
      return null
    if (
      expectedSessionId &&
      meta.sessionId !==
        sessionHex(expectedSessionId)
    ) {
      throw new Error(
        'Secure session mismatch',
      )
    }

    const sessionId = hexToBytes(
      meta.sessionId,
    )
    const ratchet =
      await this.openRatchet(sessionId)
    record = this.register(
      peer,
      sessionId,
      ratchet,
      {
        bootstrapId:
          meta.bootstrapId,
      },
    )
    return record
  }
  async requireSession(
    peer,
    expectedSessionId = null,
  ) {
    const record = await this.loadSession(
      peer,
      expectedSessionId,
    )
    if (!record) {
      throw new Error(
        `No secure session for peer: ${peer}`,
      )
    }
    return record
  }
  async transition(
    record,
    kind,
    fn,
  ) {
    const previous = record.queue
    let release
    record.queue = new Promise(resolve => {
      release = resolve
    })

    await previous
    try {
      const result = await fn(
        record.ratchet,
      )
      this.events.emit(
        `secure:${kind}`,
        {
          peer: record.peer,
          sessionId: record.id,
        },
        this,
      )
      return result
    } finally {
      release()
    }
  }
  async encrypt(record, plaintext) {
    return this.transition(
      record,
      'encrypt',
      ratchet => ratchet.encrypt(
        plaintext,
      ),
    )
  }
  async decrypt(record, message) {
    return this.transition(
      record,
      'decrypt',
      ratchet => ratchet.decrypt(
        message,
      ),
    )
  }
  encodeBootstrap(type, id) {
    return codec.encode({
      v: VERSION,
      type,
      id,
    })
  }
  decodeBootstrap(value, type, id) {
    const body = codec.decode(
      toBytes(value),
    )
    if (
      !body ||
      body.v !== VERSION ||
      body.type !== type ||
      body.id !== id
    ) {
      throw new Error(
        'Secure bootstrap proof mismatch',
      )
    }
    return body
  }
  async fetchPrekey(peer, opts) {
    return request(this.newk, peer, PREKEY_ROUTE, {}, opts.transport || {})
  }
  async changedPrekey(peer, pending, opts) {
    const bundle = await this.fetchPrekey(peer, opts)
    verifyBundle(bundle, publicKeyFromAddr(peer), opts.x3dh)
    const { initial, signedPrekey } = pending
    const unchanged = crypto.equal(
      initial.recipientIdentityKey, bundle.identityKey,
    ) && initial.signedPrekeyId === Number(bundle.signedPrekey.id) && (
      !signedPrekey || signedPrekey === bytesToHex(bundle.signedPrekey.publicKey)
    )
    return unchanged ? null : bundle
  }
  async sendBootstrap(peer, pending, opts) {
    return request(this.newk, peer, BOOTSTRAP_ROUTE, {
      initial: pending.initial,
      message: pending.message,
    }, opts.transport || {})
  }
  async createPending(peer, opts = {}, fresh = null) {
    const bundle = fresh || await this.fetchPrekey(peer, opts)
    const started = makeInitial(this.x3dh, bundle, {
      ...(opts.x3dh || {}),
      remoteSovereignPublicKey: publicKeyFromAddr(peer),
    })
    const ratchet =
      DoubleRatchet.initAlice({
        rootKey:
          started.secret.rootKey,
        remoteRatchetPublic:
          started.secret
            .remoteRatchetPublic,
        sessionId:
          started.sessionId,
        associatedData:
          started.associatedData,
      })
    crypto.wipe(
      started.secret.rootKey,
    )

    let wrapped
    try {
      wrapped =
        await this.wrapRatchet(ratchet)
      const message =
        await wrapped.encrypt(
          this.encodeBootstrap(
            'bootstrap-confirm',
            started.initial.id,
          ),
        )

      const pending = {
        initial: started.initial,
        signedPrekey: bytesToHex(bundle.signedPrekey.publicKey),
        sessionId:
          started.sessionId,
        ratchet: wrapped,
        message,
      }
      await this.savePending(
        peer,
        pending,
      )
      this.pending.set(peer, pending)
      return pending
    } catch (err) {
      if (
        wrapped &&
        typeof wrapped.close === 'function'
      ) {
        wrapped.close()
      } else {
        ratchet.close()
      }
      if (this.stateStore) {
        try {
          await this.stateStore.remove(
            started.sessionId,
          )
        } catch (cleanupErr) {}
      }
      throw err
    }
  }
  async connect(peer, opts = {}) {
    const active =
      this.connecting.get(peer)
    if (active)
      return active

    const task = this.connectOnce(
      peer,
      opts,
    )
    this.connecting.set(peer, task)

    try {
      return await task
    } finally {
      if (
        this.connecting.get(peer) === task
      ) {
        this.connecting.delete(peer)
      }
    }
  }
  async connectOnce(peer, opts = {}) {
    const existing =
      await this.loadSession(peer)
    if (existing && !opts.force)
      return this.publicSession(existing)
    const previousSessionId = existing
      ? crypto.copy(existing.sessionId)
      : null

    let pending =
      await this.loadPending(peer)
    if (pending && opts.force) {
      await this.discardPending(peer)
      pending = null
    }
    if (!pending) {
      pending = await this.createPending(
        peer,
        opts,
      )
    }

    let reply
    try {
      reply = await this.sendBootstrap(peer, pending, opts)
    } catch (err) {
      // Ambiguous failures retain the same pending handshake for idempotence.
      // Rebuild once only if an authenticated bundle proves the keys changed.
      const fresh = await this.changedPrekey(peer, pending, opts).catch(
        () => null,
      )
      if (!fresh)
        throw err
      await this.discardPending(peer)
      pending = await this.createPending(peer, opts, fresh)
      reply = await this.sendBootstrap(peer, pending, opts)
    }

    const expected =
      sessionHex(pending.sessionId)
    if (
      !reply ||
      reply.ok !== true ||
      reply.sessionId !== expected ||
      !reply.message
    ) {
      throw new Error(
        'Secure bootstrap acknowledgement mismatch',
      )
    }

    const proof =
      await pending.ratchet.decrypt(
        reply.message,
      )
    this.decodeBootstrap(
      proof,
      'bootstrap-ack',
      pending.initial.id,
    )

    await this.savePeerMeta(
      peer,
      pending.sessionId,
      pending.initial.id,
    )
    await this.retireSession(
      previousSessionId,
      pending.sessionId,
    )
    const record = this.register(
      peer,
      pending.sessionId,
      pending.ratchet,
      {
        bootstrapId:
          pending.initial.id,
      },
    )
    this.pending.delete(peer)
    if (this.pendingStore) {
      await this.pendingStore.del(
        this.peerKey(peer),
      )
    }

    return this.publicSession(record)
  }
  async acceptBootstrap(data, ctx = {}) {
    const peer = ctx.src
    if (!peer)
      throw new Error(
        'Secure bootstrap source required',
      )
    const initial = data &&
      data.initial
    if (!initial)
      throw new Error(
        'Secure bootstrap initial message required',
      )

    const known = await this.findBootstrap(
      peer,
      initial.id,
    )
    if (known) {
      const sessionId = hexToBytes(
        known.sessionId,
      )
      const record =
        await this.requireSession(
          peer,
          sessionId,
        )
      await this.savePeerMeta(
        peer,
        sessionId,
        initial.id,
      )
      const message =
        await this.encrypt(
          record,
          this.encodeBootstrap(
            'bootstrap-ack',
            initial.id,
          ),
        )
      return {
        ok: true,
        sessionId: known.sessionId,
        message,
        resumed: true,
      }
    }

    const previousMeta =
      await this.loadPeerMeta(peer)
    const previousSessionId =
      previousMeta
        ? hexToBytes(previousMeta.sessionId)
        : null

    const accepted = respond(
      this.x3dh,
      initial,
      {
        remoteSovereignPublicKey:
          publicKeyFromAddr(peer),
      },
    )
    const ratchet =
      DoubleRatchet.initBob({
        rootKey:
          accepted.secret.rootKey,
        localRatchetKeyPair:
          accepted.secret
            .localRatchetKeyPair,
        sessionId:
          accepted.sessionId,
        associatedData:
          accepted.associatedData,
      })
    crypto.wipe(
      accepted.secret.rootKey,
      accepted.secret
        .localRatchetKeyPair
        .privateKey,
    )

    let wrapped
    try {
      wrapped =
        await this.wrapRatchet(ratchet)
      const proof =
        await wrapped.decrypt(
          data.message,
        )
      this.decodeBootstrap(
        proof,
        'bootstrap-confirm',
        initial.id,
      )
    } catch (err) {
      if (
        wrapped &&
        typeof wrapped.close === 'function'
      ) {
        wrapped.close()
      } else {
        ratchet.close()
      }
      if (this.stateStore) {
        try {
          await this.stateStore.remove(
            accepted.sessionId,
          )
        } catch (cleanupErr) {}
      }
      throw err
    }

    let record
    try {
      await this.savePeerMeta(
        peer,
        accepted.sessionId,
        initial.id,
      )
      await this.retireSession(
        previousSessionId,
        accepted.sessionId,
      )
    } catch (err) {
      this.register(
        peer,
        accepted.sessionId,
        wrapped,
        {
          bootstrapId: initial.id,
        },
      )
      throw err
    }

    record = this.register(
      peer,
      accepted.sessionId,
      wrapped,
      {
        bootstrapId: initial.id,
      },
    )
    const message =
      await this.encrypt(
        record,
        this.encodeBootstrap(
          'bootstrap-ack',
          initial.id,
        ),
      )

    return {
      ok: true,
      sessionId: record.id,
      message,
      resumed: false,
    }
  }
  encodeCall(
    type,
    action,
    data,
    opts = {},
  ) {
    action = this.normalizeAction(action)
    const contract = this.contract(
      action,
      opts,
    )
    this.validate(
      contract.requestSchema,
      data,
      {
        action,
        data,
        meta: opts.meta || {},
      },
    )

    const meta = {
      ...contract.meta,
      ...(
        opts.meta &&
        typeof opts.meta === 'object'
          ? opts.meta
          : {}
      ),
    }

    return {
      contract,
      bytes: codec.encode({
        v: VERSION,
        type,
        methodVersion:
          contract.version,
        action,
        data,
        meta,
      }),
    }
  }
  decodeCall(value, type) {
    const body = codec.decode(
      toBytes(value),
    )
    if (
      !body ||
      body.v !== VERSION ||
      body.type !== type ||
      body.methodVersion !== VERSION ||
      typeof body.action !== 'string'
    ) {
      throw new Error(
        'Invalid secure call envelope',
      )
    }
    body.action =
      this.normalizeAction(body.action)
    return body
  }
  encodeResponse(result) {
    return codec.encode({
      v: VERSION,
      type: 'response',
      ...result,
    })
  }
  decodeResponse(value) {
    const body = codec.decode(
      toBytes(value),
    )
    if (
      !body ||
      body.v !== VERSION ||
      body.type !== 'response' ||
      typeof body.ok !== 'boolean' ||
      body.methodVersion !== VERSION
    ) {
      throw new Error(
        'Invalid secure response envelope',
      )
    }
    return body
  }
  async dispatch(body, ctx = {}) {
    return this.newk.router.handleMessage(
      {
        payload: {
          action: body.action,
          data: body.data,
          meta: body.meta || {},
        },
      },
      {
        ...ctx,
        secure: true,
        securePeer: ctx.src,
        secureMethodVersion:
          body.methodVersion,
        meta: body.meta || {},
      },
    )
  }
  async acceptRequest(data, ctx = {}) {
    const peer = ctx.src
    const message = data &&
      data.message
    const record =
      await this.requireSession(
        peer,
        messageSessionId(message),
      )
    const plaintext =
      await this.decrypt(
        record,
        message,
      )
    const body = this.decodeCall(
      plaintext,
      'request',
    )

    let response
    try {
      const result = await this.dispatch(
        body,
        {
          ...ctx,
          secureSessionId:
            record.id,
        },
      )
      response = {
        ok: true,
        methodVersion:
          body.methodVersion,
        data: result,
      }
    } catch (err) {
      response = {
        ok: false,
        methodVersion:
          body.methodVersion,
        error:
          err && err.message
            ? err.message
            : 'Secure remote handler error',
        code:
          err && err.code
            ? err.code
            : null,
      }
    }

    const encrypted =
      await this.encrypt(
        record,
        this.encodeResponse(response),
      )

    return {
      message: encrypted,
    }
  }
  async acceptCast(data, ctx = {}) {
    const peer = ctx.src
    const message = data &&
      data.message
    const record =
      await this.requireSession(
        peer,
        messageSessionId(message),
      )

    try {
      const plaintext =
        await this.decrypt(
          record,
          message,
        )
      const body = this.decodeCall(
        plaintext,
        'cast',
      )
      await this.dispatch(
        body,
        {
          ...ctx,
          secureSessionId:
            record.id,
        },
      )
    } catch (err) {
      this.events.emit(
        'secure:error',
        err,
        {
          peer,
          type: 'cast',
        },
        this,
      )
    }
    return true
  }
  async send(
    peer,
    action,
    data,
    opts = {},
  ) {
    const call = this.encodeCall(
      'request',
      action,
      data,
      opts,
    )
    let record =
      await this.loadSession(peer)
    if (!record) {
      if (
        opts.autoConnect === false ||
        this.opts.autoConnect === false
      ) {
        throw new Error(
          `No secure session for peer: ${peer}`,
        )
      }
      await this.connect(peer, opts)
      record =
        await this.requireSession(peer)
    }

    const message =
      await this.encrypt(
        record,
        call.bytes,
      )

    const reply = await request(
      this.newk,
      peer,
      REQUEST_ROUTE,
      {
        message,
      },
      opts.transport || {},
    )
    if (!reply || !reply.message) {
      throw new Error(
        'Secure response message required',
      )
    }

    const plaintext =
      await this.decrypt(
        record,
        reply.message,
      )
    const response =
      this.decodeResponse(plaintext)

    if (!response.ok) {
      const err = new Error(
        response.error ||
        'Secure remote handler error',
      )
      if (response.code)
        err.code = response.code
      err.__newkRemote = true
      err.secure = true
      throw err
    }

    this.validate(
      call.contract.responseSchema,
      response.data,
      {
        action:
          this.normalizeAction(action),
        data: response.data,
        meta: opts.meta || {},
      },
    )
    return response.data
  }
  async cast(
    peer,
    action,
    data,
    opts = {},
  ) {
    const call = this.encodeCall(
      'cast',
      action,
      data,
      opts,
    )
    let record =
      await this.loadSession(peer)
    if (!record) {
      if (
        opts.autoConnect === false ||
        this.opts.autoConnect === false
      ) {
        throw new Error(
          `No secure session for peer: ${peer}`,
        )
      }
      await this.connect(peer, opts)
      record =
        await this.requireSession(peer)
    }

    const message =
      await this.encrypt(
        record,
        call.bytes,
      )

    await this.newk.cast(
      peer,
      CAST_ROUTE,
      {
        message,
      },
      opts.transport || {},
    )
    return true
  }
  has(peer) {
    return this.sessions.has(peer)
  }
  ratchetState(record) {
    if (
      record.ratchet &&
      typeof record.ratchet.status ===
        'function'
    ) {
      const status =
        record.ratchet.status()
      return status.state || null
    }
    if (
      record.ratchet &&
      typeof record.ratchet.publicState ===
        'function'
    ) {
      return record.ratchet.publicState()
    }
    return null
  }
  publicSession(record) {
    const state =
      this.ratchetState(record)
    return {
      peer: record.peer,
      sessionId: record.id,
      durable: record.durable,
      state: state
        ? {
            version: state.version,
            ns: state.ns,
            nr: state.nr,
            pn: state.pn,
            skipped: state.skipped,
          }
        : null,
    }
  }
  status(peer = null) {
    if (peer) {
      const record =
        this.sessions.get(peer)
      return record
        ? this.publicSession(record)
        : null
    }
    return [...this.sessions.values()]
      .map(record => {
        return this.publicSession(record)
      })
  }
  async close(peer, opts = {}) {
    const record =
      this.sessions.get(peer)
    if (record) {
      if (
        record.ratchet &&
        typeof record.ratchet.close ===
          'function'
      ) {
        record.ratchet.close()
      }
      this.sessions.delete(peer)
    }
    if (opts.forget)
      await this.forget(peer)
    return true
  }
  async forget(peer) {
    await this.discardPending(peer)

    const meta =
      await this.loadPeerMeta(peer)
    const record =
      this.sessions.get(peer)
    const sessionId = record
      ? record.sessionId
      : meta
        ? hexToBytes(meta.sessionId)
        : null

    if (record)
      await this.close(peer)

    if (
      sessionId &&
      this.stateStore
    ) {
      await this.stateStore.remove(
        sessionId,
      )
    }
    if (
      meta &&
      meta.bootstrapId &&
      this.bootstrapStore
    ) {
      await this.bootstrapStore.del(
        meta.bootstrapId,
      )
      this.bootstrapIndex.delete(
        meta.bootstrapId,
      )
    }
    if (this.peerStore) {
      await this.peerStore.del(
        this.peerKey(peer),
      )
    }
    return true
  }
}

SecureMessagingService.VERSION = VERSION
SecureMessagingService.PREKEY_ROUTE =
  PREKEY_ROUTE
SecureMessagingService.BOOTSTRAP_ROUTE =
  BOOTSTRAP_ROUTE
SecureMessagingService.REQUEST_ROUTE =
  REQUEST_ROUTE
SecureMessagingService.CAST_ROUTE =
  CAST_ROUTE
SecureMessagingService.publicKeyFromAddr =
  publicKeyFromAddr

module.exports = SecureMessagingService
