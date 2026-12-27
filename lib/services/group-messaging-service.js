// lib/services/group-messaging-service.js

const codec = require('../wire/codec')
const {
  toBytes,
  bytesToHex,
  hexToBytes,
  utf8ToBytes,
} = require('../bytes')
const { hashTopic } = require('../pubsub/topic')
const crypto = require('../secure/crypto')
const credential = require('../group/credential')
const GroupStateStore = require(
  '../group/state-store'
)
const { request } = require(
  './request-result'
)

const VERSION = 1
const CIPHERSUITE =
  'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'
const KEY_PACKAGE_ROUTE =
  'group/v1/key-package'
const WELCOME_ROUTE =
  'group/v1/welcome'
const MESSAGE_ROUTE =
  'group/v1/mls'
const SYNC_ROUTE =
  'group/v1/sync'
const APP_AD = utf8ToBytes(
  'newk/group/mls/v1/application',
)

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
  delete out.events
  delete out.transport
  delete out.pubsub
  delete out.router
  delete out.wallet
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
      'group storage key',
    ),
  )
}

function copyPrivatePackage(value) {
  return {
    initPrivateKey:
      crypto.copy(
        value.initPrivateKey,
      ),
    hpkePrivateKey:
      crypto.copy(
        value.hpkePrivateKey,
      ),
    signaturePrivateKey:
      crypto.copy(
        value.signaturePrivateKey,
      ),
  }
}

function wipePrivatePackage(value) {
  if (!value)
    return
  crypto.wipe(
    value.initPrivateKey,
    value.hpkePrivateKey,
    value.signaturePrivateKey,
  )
}

function detachDecodedValue(
  value,
  seen = new Map(),
) {
  if (
    value == null ||
    typeof value !== 'object'
  ) {
    return value
  }
  if (value instanceof Uint8Array)
    return crypto.copy(value)
  if (seen.has(value))
    return seen.get(value)

  if (value instanceof Map) {
    const out = new Map()
    seen.set(value, out)
    for (const [key, item] of value) {
      out.set(
        detachDecodedValue(key, seen),
        detachDecodedValue(item, seen),
      )
    }
    return out
  }
  if (value instanceof Set) {
    const out = new Set()
    seen.set(value, out)
    for (const item of value) {
      out.add(
        detachDecodedValue(item, seen),
      )
    }
    return out
  }
  if (Array.isArray(value)) {
    const out = []
    seen.set(value, out)
    for (const item of value) {
      out.push(
        detachDecodedValue(item, seen),
      )
    }
    return out
  }

  const out = Object.create(
    Object.getPrototypeOf(value),
  )
  seen.set(value, out)
  for (
    const [name, item] of
    Object.entries(value)
  ) {
    out[name] =
      detachDecodedValue(item, seen)
  }
  return out
}

function wipeOwnedState(
  value,
  seen = new Set(),
) {
  if (value == null)
    return
  if (value instanceof Uint8Array) {
    crypto.wipe(value)
    return
  }
  if (
    typeof value !== 'object' ||
    seen.has(value)
  ) {
    return
  }
  seen.add(value)

  if (value instanceof Map) {
    for (const item of value.values()) {
      wipeOwnedState(
        item,
        seen,
      )
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      wipeOwnedState(
        item,
        seen,
      )
    }
    return
  }
  for (const item of Object.values(value)) {
    wipeOwnedState(
      item,
      seen,
    )
  }
}

class GroupMessagingService {
  constructor(opts = {}) {
    this.opts = {
      retainGenerations: 10,
      retainEpochs: 4,
      maxForwardSteps: 200,
      retainCommitEpochs: 16,
      maxPendingPackages: 32,
      packageLifetimeSeconds:
        7 * 24 * 60 * 60,
      ...sanitizeOpts(opts),
    }

    for (
      const [name, value] of
      Object.entries({
        newk: opts.newk || null,
        identity: opts.identity || null,
        store: opts.store || null,
        events: opts.events || null,
        records: new Map(),
        packages: new Map(),
        invites: new Map(),
        logs: new Map(),
        logMessages: new Map(),
      })
    ) {
      Object.defineProperty(
        this,
        name,
        {
          value,
          enumerable: false,
          writable: true,
        },
      )
    }
    this.contracts = new Map()
    this.routesBound = false
    this.started = false
    this.mls = null
    this.mlsPrivate = null
    this.cipherSuite = null
    this.clientConfig = null
    this.stateStore = null
    this.indexStore = null
    this.logIndexStore = null
    this.packageIndexStore = null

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
    if (opts.newk)
      this.newk = opts.newk
    if (opts.identity)
      this.identity = opts.identity
    if (opts.store)
      this.store = opts.store
    if (opts.events)
      this.events = opts.events
    if (opts.storageKey) {
      crypto.wipe(this._storageKey)
      this._storageKey = storageKey(
        opts.storageKey,
      )
    }

    await this.initMls()
    this.initPersistence()
    this.bindRoutes()
    return this
  }
  async initMls() {
    if (this.mls)
      return this.mls

    try {
      const loaded = await Promise.all([
        import('ts-mls'),
        import('ts-mls/privateMessage.js'),
      ])
      this.mls = loaded[0]
      this.mlsPrivate = loaded[1]

      const suite =
        this.mls.getCiphersuiteFromName(
          CIPHERSUITE,
        )
      this.cipherSuite =
        await this.mls.getCiphersuiteImpl(
          suite,
        )
    } catch (cause) {
      const err = new Error(
        'Newk MLS group runtime unavailable',
      )
      err.cause = cause
      throw err
    }

    this.clientConfig = {
      keyRetentionConfig: {
        ...this.mls.defaultKeyRetentionConfig,
        retainKeysForGenerations:
          this.opts.retainGenerations,
        retainKeysForEpochs:
          this.opts.retainEpochs,
        maximumForwardRatchetSteps:
          this.opts.maxForwardSteps,
      },
      lifetimeConfig: {
        ...this.mls.defaultLifetimeConfig,
      },
      keyPackageEqualityConfig:
        this.mls.defaultKeyPackageEqualityConfig,
      paddingConfig: {
        ...this.mls.defaultPaddingConfig,
      },
      authService: {
        validateCredential:
          async (value, publicKey) => {
            return credential.verify(
              value,
              publicKey,
            )
          },
      },
    }

    return this.mls
  }
  initPersistence() {
    if (!this.store)
      return null

    this.indexStore = this.store.sub(
      'mls-group-index',
    )
    this.logIndexStore = this.store.sub(
      'mls-group-log-index',
    )
    this.packageIndexStore =
      this.store.sub(
        'mls-group-package-index',
      )

    if (
      this._storageKey &&
      !this.stateStore
    ) {
      this.stateStore =
        new GroupStateStore({
          store: this.store.sub(
            'mls-group-secret',
          ),
          storageKey:
            this._storageKey,
        })
    }
    return this.stateStore
  }
  attach(newk) {
    if (newk)
      this.newk = newk
    const self = this

    const group = async function (
      groupId,
      action,
      data,
      opts = {},
    ) {
      return self.send(
        groupId,
        action,
        data,
        opts,
      )
    }

    group.create = this.create.bind(this)
    group.add = this.add.bind(this)
    group.remove = this.remove.bind(this)
    group.rotate = this.rotate.bind(this)
    group.send = this.send.bind(this)
    group.route = this.route.bind(this)
    group.catchUp = this.catchUp.bind(this)
    group.members = this.members.bind(this)
    group.coordinator =
      this.coordinator.bind(this)
    group.status = this.status.bind(this)
    group.close = this.close.bind(this)
    group.forget = this.forget.bind(this)

    newk.group = group
    return this
  }
  bindRoutes() {
    if (!this.newk || this.routesBound)
      return this

    this.newk.route(
      KEY_PACKAGE_ROUTE,
      async () => {
        return this.issueKeyPackage()
      },
    )
    this.newk.route(
      WELCOME_ROUTE,
      async (data, msg, ctx) => {
        return this.acceptWelcome(
          data,
          ctx,
        )
      },
      {
        groupId: 'string',
        packageId: 'string',
        welcome: 'buffer',
      },
    )
    this.newk.route(
      MESSAGE_ROUTE,
      async (data, msg, ctx) => {
        return this.acceptWire(
          data,
          ctx,
        )
      },
      {
        groupId: 'string',
        message: 'buffer',
      },
    )
    this.newk.route(
      SYNC_ROUTE,
      async (data, msg, ctx) => {
        return this.syncFromPeer(
          data,
          ctx,
        )
      },
      {
        groupId: 'string',
        fromEpoch: 'number',
      },
    )

    this.routesBound = true
    return this
  }
  async start() {
    await this.initMls()
    this.started = true
    await this.loadIndexedGroups()
    return this
  }
  async stop() {
    for (const record of this.records.values()) {
      if (record.subscribed) {
        try {
          await this.newk.unsubscribe(
            record.topic,
          )
        } catch (err) {}
      }
      wipeOwnedState(record.state)
      record.state = null
    }
    this.records.clear()
    for (const value of this.packages.values()) {
      wipePrivatePackage(
        value.privatePackage,
      )
    }
    this.packages.clear()
    this.invites.clear()
    this.started = false
    return this
  }
  groupId(value) {
    const id = String(value || '')
      .toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(id)) {
      throw new Error(
        'MLS group id must be 32-byte hex',
      )
    }
    return id
  }
  topic(groupId) {
    return hashTopic(
      this.groupId(groupId),
      {
        prefix: 'ng',
        salt: 'newk-group-v1',
        length: 48,
      },
    )
  }
  selfAddr() {
    if (
      !this.identity ||
      !this.identity.getAddr
    ) {
      throw new Error(
        'Newk group identity required',
      )
    }
    return this.identity.getAddr()
  }
  async loadIndexedGroups() {
    if (!this.indexStore)
      return []

    const entries =
      await this.indexStore.list()
    for (const item of entries) {
      const value =
        item && item.value
          ? item.value
          : item
      if (
        !value ||
        !value.groupId
      ) {
        continue
      }
      try {
        const record =
          await this.loadGroup(
            value.groupId,
          )
        if (record)
          await this.subscribe(record)
      } catch (err) {
        this.emit(
          'group:error',
          err,
          {
            groupId:
              value.groupId,
            phase: 'load',
          },
        )
      }
    }
    return this.status()
  }
  emit(name, ...args) {
    if (
      this.events &&
      this.events.emit
    ) {
      this.events.emit(
        name,
        ...args,
        this,
      )
    }
  }
  createRecord(groupId, state) {
    const id = this.groupId(groupId)
    return {
      id,
      topic: this.topic(id),
      state,
      queue: Promise.resolve(),
      controlQueue: Promise.resolve(),
      reopenRequired: false,
      subscribed: false,
    }
  }
  register(groupId, state) {
    const record =
      this.createRecord(
        groupId,
        state,
      )
    this.records.set(
      record.id,
      record,
    )
    return record
  }
  async subscribe(record) {
    if (
      !this.newk ||
      !this.newk.pubsub ||
      record.subscribed
    ) {
      return record
    }
    await this.newk.subscribe(
      record.topic,
      {
        groupId: record.id,
      },
    )
    record.subscribed = true
    return record
  }
  async saveIndex(record) {
    if (!this.indexStore)
      return null
    return this.indexStore.put(
      record.id,
      {
        groupId: record.id,
        topic: record.topic,
      },
    )
  }
  async saveStateBytes(record, bytes) {
    if (!this.stateStore)
      return true
    await this.stateStore.save(
      'state',
      record.id,
      bytes,
    )
    return true
  }
  async saveState(record, state) {
    if (!this.stateStore)
      return true

    const bytes =
      this.mls.encodeGroupState(
        state,
      )
    try {
      return await this.saveStateBytes(
        record,
        bytes,
      )
    } finally {
      crypto.wipe(bytes)
    }
  }
  transitionRecord(record, state, artifacts) {
    const bytes =
      this.mls.encodeGroupState(
        state,
      )
    return {
      v: VERSION,
      state: bytes,
      commit:
        artifacts && artifacts.commit
          ? {
              epoch: artifacts.commit.epoch,
              message: crypto.copy(
                artifacts.commit.message,
              ),
            }
          : null,
      invite:
        artifacts && artifacts.invite
          ? {
              peer: artifacts.invite.peer,
              value: detachDecodedValue(
                artifacts.invite.value,
              ),
            }
          : null,
    }
  }
  wipeTransitionRecord(value) {
    if (!value)
      return
    crypto.wipe(value.state)
    if (value.commit)
      crypto.wipe(value.commit.message)
    if (value.invite)
      wipeOwnedState(value.invite.value)
  }
  assertTransitionRecord(value) {
    if (
      !value ||
      value.v !== VERSION ||
      !(value.state instanceof Uint8Array)
    ) {
      throw new Error(
        'Invalid MLS persistence transition',
      )
    }
    if (value.commit) {
      if (
        !Number.isSafeInteger(
          value.commit.epoch,
        ) ||
        !(value.commit.message instanceof Uint8Array)
      ) {
        throw new Error(
          'Invalid MLS persistence Commit',
        )
      }
    }
    if (
      value.invite &&
      (
        typeof value.invite.peer !==
          'string' ||
        !value.invite.value
      )
    ) {
      throw new Error(
        'Invalid MLS persistence invite',
      )
    }
    return value
  }
  async loadTransition(record) {
    if (!this.stateStore)
      return null
    const bytes =
      await this.stateStore.load(
        'transition',
        record.id,
      )
    if (!bytes)
      return null
    try {
      return this.assertTransitionRecord(
        detachDecodedValue(
          codec.decode(bytes),
        ),
      )
    } finally {
      crypto.wipe(bytes)
    }
  }
  async materializeTransition(record, value) {
    if (this.stateStore) {
      await this.saveStateBytes(
        record,
        value.state,
      )
    }
    if (value.commit) {
      await this.logEpoch(
        record.id,
        value.commit.epoch,
        value.commit.message,
      )
    }
    if (value.invite) {
      await this.saveInvite(
        record.id,
        value.invite.peer,
        detachDecodedValue(
          value.invite.value,
        ),
      )
    }
    if (this.stateStore) {
      await this.stateStore.remove(
        'transition',
        record.id,
      )
    }
    return true
  }
  async saveTransition(record, state, artifacts) {
    const value = this.transitionRecord(
      record,
      state,
      artifacts,
    )
    try {
      if (this.stateStore) {
        const bytes = codec.encode(value)
        try {
          await this.stateStore.save(
            'transition',
            record.id,
            bytes,
          )
        } finally {
          crypto.wipe(bytes)
        }
      }
      await this.materializeTransition(
        record,
        value,
      )
      return true
    } finally {
      this.wipeTransitionRecord(value)
    }
  }
  async recoverTransition(record) {
    const value = await this.loadTransition(record)
    if (!value)
      return false
    try {
      await this.materializeTransition(
        record,
        value,
      )
      return true
    } finally {
      this.wipeTransitionRecord(value)
    }
  }
  decodeGroupState(bytes) {
    const decoded =
      this.mls.decodeGroupState(
        bytes,
        0,
      )
    if (
      !decoded ||
      decoded[1] !== bytes.byteLength
    ) {
      throw new Error(
        'Invalid MLS group state',
      )
    }
    const state =
      detachDecodedValue(
        decoded[0],
      )
    return {
      ...state,
      clientConfig:
        this.clientConfig,
    }
  }
  async loadGroup(groupId) {
    const id = this.groupId(groupId)
    let record = this.records.get(id)
    if (
      record &&
      !record.reopenRequired &&
      record.state
    ) {
      return record
    }

    if (!this.stateStore)
      return null

    try {
      await this.recoverTransition({
        id,
      })
    } catch (cause) {
      const err = new Error(
        'MLS persistence recovery required',
      )
      err.cause = cause
      throw err
    }

    const bytes =
      await this.stateStore.load(
        'state',
        id,
      )
    if (!bytes)
      return null

    try {
      const state =
        this.decodeGroupState(bytes)
      record = this.register(
        id,
        state,
      )
      return record
    } finally {
      crypto.wipe(bytes)
    }
  }
  async requireGroup(groupId) {
    const record =
      await this.loadGroup(groupId)
    if (!record) {
      throw new Error(
        `MLS group not found: ${groupId}`,
      )
    }
    return record
  }
  async transition(
    record,
    work,
  ) {
    const previous = record.queue
    let release
    record.queue = new Promise(resolve => {
      release = resolve
    })

    await previous
    try {
      if (
        record.reopenRequired ||
        !record.state
      ) {
        const loaded =
          await this.loadGroup(record.id)
        if (!loaded || !loaded.state) {
          throw new Error(
            'MLS group reopen required',
          )
        }
        record = loaded
      }

      const result =
        await work(record.state)
      if (!result || !result.newState) {
        throw new Error(
          'MLS transition must return state',
        )
      }

      try {
        if (result.durable) {
          await this.saveTransition(
            record,
            result.newState,
            result.durable,
          )
        } else if (this.stateStore) {
          await this.saveState(
            record,
            result.newState,
          )
        }
      } catch (cause) {
        record.state = null
        record.reopenRequired = true
        const err = new Error(
          'MLS persistence outcome uncertain; reopen required',
        )
        err.cause = cause
        throw err
      }

      record.state = result.newState
      record.reopenRequired = false
      for (
        const secret of
        result.consumed || []
      ) {
        this.mls.zeroOutUint8Array(
          secret,
        )
      }
      return result
    } finally {
      release()
    }
  }
  async control(record, work) {
    const previous =
      record.controlQueue
    let release
    record.controlQueue =
      new Promise(resolve => {
        release = resolve
      })

    await previous
    try {
      return await work()
    } finally {
      release()
    }
  }
  packageLifetime() {
    const now = BigInt(
      Math.floor(Date.now() / 1000),
    )
    return {
      notBefore:
        now > 60n
          ? now - 60n
          : 0n,
      notAfter:
        now +
        BigInt(
          this.opts
            .packageLifetimeSeconds,
        ),
    }
  }
  decodeMls(bytes) {
    const value = toBytes(bytes)
    const decoded =
      this.mls.decodeMlsMessage(
        value,
        0,
      )
    if (
      !decoded ||
      decoded[1] !== value.byteLength
    ) {
      throw new Error(
        'Invalid MLS wire message',
      )
    }
    return decoded[0]
  }
  encodeMls(message) {
    return new Uint8Array(
      this.mls.encodeMlsMessage(
        message,
      ),
    )
  }
  packageId(bytes) {
    return bytesToHex(
      crypto.hash(bytes),
    )
  }
  async packageIds() {
    if (!this.packageIndexStore)
      return []
    const ids =
      await this.packageIndexStore.get(
        'ids',
      )
    return Array.isArray(ids)
      ? ids
      : []
  }
  async savePackageIds(ids) {
    if (!this.packageIndexStore)
      return ids
    await this.packageIndexStore.put(
      'ids',
      ids,
    )
    return ids
  }
  async trimPackages(ids) {
    while (
      ids.length >
      this.opts.maxPendingPackages
    ) {
      const old = ids.shift()
      const value =
        this.packages.get(old)
      if (value)
        wipePrivatePackage(
          value.privatePackage,
        )
      this.packages.delete(old)
      if (this.stateStore) {
        await this.stateStore.remove(
          'package',
          old,
        )
      }
    }
    await this.savePackageIds(ids)
    return ids
  }
  async savePackage(id, value) {
    if (this.stateStore) {
      const bytes = codec.encode(value)
      try {
        await this.stateStore.save(
          'package',
          id,
          bytes,
        )
      } finally {
        crypto.wipe(bytes)
      }
    }
    this.packages.set(id, value)
    const ids =
      await this.packageIds()
    if (!ids.includes(id))
      ids.push(id)
    await this.trimPackages(ids)
    return value
  }
  async loadPackage(id) {
    let value = this.packages.get(id)
    if (value)
      return value
    if (!this.stateStore)
      return null

    const bytes =
      await this.stateStore.load(
        'package',
        id,
      )
    if (!bytes)
      return null
    try {
      value = detachDecodedValue(
        codec.decode(bytes),
      )
      this.packages.set(id, value)
      return value
    } finally {
      crypto.wipe(bytes)
    }
  }
  async removePackage(id) {
    const value =
      this.packages.get(id)
    if (value)
      wipePrivatePackage(
        value.privatePackage,
      )
    this.packages.delete(id)
    if (this.stateStore) {
      await this.stateStore.remove(
        'package',
        id,
      )
    }
    const ids =
      await this.packageIds()
    await this.savePackageIds(
      ids.filter(value => {
        return value !== id
      }),
    )
    return true
  }
  async issueKeyPackage() {
    await this.initMls()
    const signature =
      await this.cipherSuite
        .signature.keygen()
    const boundCredential =
      credential.create(
        this.identity,
        signature.publicKey,
      )
    const generated =
      await this.mls
        .generateKeyPackageWithKey(
          boundCredential,
          this.mls.defaultCapabilities(),
          this.packageLifetime(),
          [],
          signature,
          this.cipherSuite,
        )

    const message = this.encodeMls({
      keyPackage:
        generated.publicPackage,
      wireformat:
        'mls_key_package',
      version: 'mls10',
    })
    const id = this.packageId(
      message,
    )

    try {
      await this.savePackage(
        id,
        {
          message,
          privatePackage:
            copyPrivatePackage(
              generated.privatePackage,
            ),
        },
      )
      return {
        packageId: id,
        message,
      }
    } finally {
      wipePrivatePackage(
        generated.privatePackage,
      )
      crypto.wipe(
        signature.signKey,
      )
    }
  }
  memberEntries(state) {
    const out = []
    for (
      let i = 0;
      i < state.ratchetTree.length;
      i++
    ) {
      const node =
        state.ratchetTree[i]
      if (
        !node ||
        node.nodeType !== 'leaf'
      ) {
        continue
      }

      out.push({
        addr: credential.address(
          node.leaf.credential,
        ),
        leafIndex:
          Math.floor(i / 2),
        credential:
          node.leaf.credential,
        signaturePublicKey:
          node.leaf
            .signaturePublicKey,
      })
    }
    return out
  }
  membersFromState(state) {
    return this.memberEntries(state)
      .map(item => item.addr)
      .sort()
  }
  coordinatorFromState(state) {
    const members =
      this.membersFromState(state)
    return members.length
      ? members[0]
      : null
  }
  async members(groupId) {
    const record =
      await this.requireGroup(groupId)
    return this.membersFromState(
      record.state,
    )
  }
  async coordinator(groupId) {
    const record =
      await this.requireGroup(groupId)
    return this.coordinatorFromState(
      record.state,
    )
  }
  assertCoordinator(record) {
    const expected =
      this.coordinatorFromState(
        record.state,
      )
    if (expected !== this.selfAddr()) {
      const err = new Error(
        `MLS epoch coordinator is ${expected}`,
      )
      err.code =
        'mls_not_coordinator'
      throw err
    }
    return true
  }
  async create(opts = {}) {
    await this.initMls()
    const issued =
      await this.issueKeyPackage()
    const packageMessage =
      this.decodeMls(
        issued.message,
      )
    if (
      packageMessage.wireformat !==
        'mls_key_package'
    ) {
      throw new Error(
        'Expected MLS key package',
      )
    }

    const saved =
      await this.loadPackage(
        issued.packageId,
      )
    const privatePackage =
      copyPrivatePackage(
        saved.privatePackage,
      )
    const groupBytes =
      opts.groupId
        ? hexToBytes(
            this.groupId(opts.groupId),
          )
        : this.cipherSuite.rng
          .randomBytes(32)
    const id = bytesToHex(
      groupBytes,
    )

    let state
    try {
      state = await this.mls.createGroup(
        groupBytes,
        packageMessage.keyPackage,
        privatePackage,
        [],
        this.cipherSuite,
        this.clientConfig,
      )
    } catch (err) {
      wipePrivatePackage(
        privatePackage,
      )
      throw err
    }

    crypto.wipe(
      privatePackage.initPrivateKey,
    )

    const record =
      this.register(id, state)
    try {
      await this.saveState(
        record,
        state,
      )
      await this.saveIndex(record)
      await this.subscribe(record)
      await this.removePackage(
        issued.packageId,
      )
      wipePrivatePackage(
        saved.privatePackage,
      )
      return this.publicState(
        record,
      )
    } catch (err) {
      this.records.delete(id)
      throw err
    }
  }
  async saveInvite(groupId, peer, value) {
    const id =
      `${this.groupId(groupId)}:${peer}`
    if (this.stateStore) {
      const bytes = codec.encode(value)
      try {
        await this.stateStore.save(
          'invite',
          id,
          bytes,
        )
      } finally {
        crypto.wipe(bytes)
      }
    }
    this.invites.set(id, value)
    return value
  }
  async loadInvite(groupId, peer) {
    const id =
      `${this.groupId(groupId)}:${peer}`
    let value = this.invites.get(id)
    if (value)
      return value
    if (!this.stateStore)
      return null
    const bytes =
      await this.stateStore.load(
        'invite',
        id,
      )
    if (!bytes)
      return null
    try {
      value = detachDecodedValue(
        codec.decode(bytes),
      )
      this.invites.set(id, value)
      return value
    } finally {
      crypto.wipe(bytes)
    }
  }
  async removeInvite(groupId, peer) {
    const id =
      `${this.groupId(groupId)}:${peer}`
    this.invites.delete(id)
    if (this.stateStore) {
      await this.stateStore.remove(
        'invite',
        id,
      )
    }
    return true
  }
  async logEpoch(groupId, epoch, message) {
    const id = this.groupId(groupId)
    const number = Number(epoch)
    let epochs =
      this.logs.get(id) || []

    if (
      this.stateStore &&
      !epochs.length &&
      this.logIndexStore
    ) {
      epochs =
        await this.logIndexStore.get(id) ||
        []
    }

    if (this.stateStore) {
      await this.stateStore.save(
        'log',
        `${id}:${number}`,
        message,
      )
    }
    if (!epochs.includes(number))
      epochs.push(number)
    epochs.sort((a, b) => a - b)

    while (
      epochs.length >
      this.opts.retainCommitEpochs
    ) {
      const old = epochs.shift()
      if (this.stateStore) {
        await this.stateStore.remove(
          'log',
          `${id}:${old}`,
        )
      }
    }

    let messages =
      this.logMessages.get(id)
    if (!messages) {
      messages = new Map()
      this.logMessages.set(
        id,
        messages,
      )
    }
    messages.set(
      number,
      crypto.copy(message),
    )

    for (
      const old of [...messages.keys()]
    ) {
      if (!epochs.includes(old))
        messages.delete(old)
    }

    this.logs.set(id, epochs)
    if (this.logIndexStore) {
      await this.logIndexStore.put(
        id,
        epochs,
      )
    }
    return number
  }
  async readLogs(groupId, after = -1) {
    const id = this.groupId(groupId)
    let epochs =
      this.logs.get(id) || []
    if (
      this.logIndexStore &&
      !epochs.length
    ) {
      epochs =
        await this.logIndexStore.get(id) ||
        []
      this.logs.set(id, epochs)
    }

    const out = []
    for (
      const epoch of epochs
        .filter(value => value > after)
        .sort((a, b) => a - b)
    ) {
      let message = null
      const cached =
        this.logMessages.get(id)
      if (cached && cached.has(epoch)) {
        message = crypto.copy(
          cached.get(epoch),
        )
      } else if (this.stateStore) {
        message =
          await this.stateStore.load(
            'log',
            `${id}:${epoch}`,
          )
      }
      if (message) {
        out.push({
          epoch,
          message,
        })
      }
    }
    return out
  }
  async readLog(groupId, epoch) {
    const id = this.groupId(groupId)
    const cached =
      this.logMessages.get(id)
    if (cached && cached.has(epoch)) {
      return crypto.copy(
        cached.get(epoch),
      )
    }
    if (!this.stateStore)
      return null
    return this.stateStore.load(
      'log',
      `${id}:${epoch}`,
    )
  }
  async duplicateCommit(
    record,
    decoded,
    wire,
  ) {
    if (
      !decoded ||
      decoded.wireformat !==
        'mls_private_message' ||
      decoded.privateMessage
        .contentType !== 'commit'
    ) {
      return false
    }

    const targetEpoch =
      Number(
        decoded.privateMessage.epoch,
      ) + 1
    const currentEpoch =
      Number(
        record.state
          .groupContext.epoch,
      )
    if (targetEpoch > currentEpoch)
      return false

    const accepted =
      await this.readLog(
        record.id,
        targetEpoch,
      )
    if (!accepted)
      return false
    try {
      return crypto.equal(
        accepted,
        wire,
      )
    } finally {
      crypto.wipe(accepted)
    }
  }
  async deliverCommit(
    record,
    message,
    opts = {},
  ) {
    const excluded =
      new Set(opts.exclude || [])
    const self = this.selfAddr()
    const peers =
      this.membersFromState(record.state)
        .filter(peer => {
          return peer !== self &&
            !excluded.has(peer)
        })
    const out = []
    for (const peer of peers) {
      await this.newk.cast(
        peer,
        MESSAGE_ROUTE,
        {
          groupId: record.id,
          message,
        },
      )
      out.push({
        addr: peer,
        result: true,
      })
    }
    return out
  }
  async publishWire(record, message) {
    return this.newk.publish(
      record.topic,
      MESSAGE_ROUTE,
      {
        groupId: record.id,
        message,
      },
    )
  }
  async commit(
    record,
    proposals = [],
    opts = {},
  ) {
    this.assertCoordinator(record)

    let message = null
    let epoch = null
    let invite = null
    const result =
      await this.transition(
        record,
        async state => {
          this.assertCoordinator({
            state,
          })
          const committed =
            await this.mls.createCommit(
              {
                state,
                cipherSuite:
                  this.cipherSuite,
              },
              {
                extraProposals:
                  proposals,
                wireAsPublicMessage:
                  false,
                ratchetTreeExtension:
                  true,
              },
            )
          message = this.encodeMls(
            committed.commit,
          )
          epoch = Number(
            committed.newState
              .groupContext.epoch,
          )
          if (opts.createInvite) {
            invite = await opts.createInvite({
              ...committed,
              message,
              epoch,
            })
          }
          return {
            ...committed,
            newState:
              committed.newState,
            durable: {
              commit: {
                epoch,
                message,
              },
              invite,
            },
          }
        },
      )

    if (opts.publish !== false) {
      await this.publishWire(
        record,
        message,
      )
    }
    return {
      ...result,
      message,
      epoch,
      invite: invite && invite.value,
    }
  }
  async resendInvite(
    record,
    peer,
    invite,
  ) {
    if (invite.commit) {
      await this.deliverCommit(
        record,
        invite.commit,
        {
          exclude: [peer],
        },
      )
    }
    const reply = await request(
      this.newk,
      peer,
      WELCOME_ROUTE,
      {
        groupId: record.id,
        packageId:
          invite.packageId,
        welcome: invite.welcome,
      },
    )
    if (
      !reply ||
      reply.groupId !== record.id
    ) {
      throw new Error(
        'MLS Welcome acknowledgement mismatch',
      )
    }
    await this.removeInvite(
      record.id,
      peer,
    )
    return reply
  }
  async add(groupId, peer) {
    const record =
      await this.requireGroup(groupId)
    return this.control(
      record,
      async () => {
        this.assertCoordinator(record)

        const pending =
          await this.loadInvite(
            record.id,
            peer,
          )
        if (pending) {
          return this.resendInvite(
            record,
            peer,
            pending,
          )
        }

        const issued =
          await request(
            this.newk,
            peer,
            KEY_PACKAGE_ROUTE,
            {},
          )
        if (
          !issued ||
          !issued.packageId ||
          !issued.message
        ) {
          throw new Error(
            'MLS KeyPackage response required',
          )
        }

        const decoded =
          this.decodeMls(
            issued.message,
          )
        if (
          decoded.wireformat !==
            'mls_key_package'
        ) {
          throw new Error(
            'Expected MLS key package',
          )
        }

        const committed =
          await this.commit(
            record,
            [{
              proposalType: 'add',
              add: {
                keyPackage:
                  decoded.keyPackage,
              },
            }],
            {
              publish: false,
              createInvite: async value => {
                if (!value.welcome) {
                  throw new Error(
                    'MLS add commit missing Welcome',
                  )
                }
                return {
                  peer,
                  value: {
                    packageId:
                      issued.packageId,
                    welcome: this.encodeMls({
                      welcome: value.welcome,
                      wireformat: 'mls_welcome',
                      version: 'mls10',
                    }),
                    commit: value.message,
                    epoch: value.epoch,
                  },
                }
              },
            },
          )
        return this.resendInvite(
          record,
          peer,
          committed.invite,
        )
      },
    )
  }
  async acceptWelcome(data, ctx = {}) {
    await this.initMls()
    const id = this.groupId(
      data.groupId,
    )

    const existing =
      await this.loadGroup(id)
    if (existing) {
      return this.publicState(
        existing,
      )
    }

    const saved =
      await this.loadPackage(
        data.packageId,
      )
    if (!saved) {
      throw new Error(
        'MLS KeyPackage private state not found',
      )
    }

    const publicMessage =
      this.decodeMls(
        saved.message,
      )
    if (
      publicMessage.wireformat !==
        'mls_key_package'
    ) {
      throw new Error(
        'Invalid saved MLS KeyPackage',
      )
    }
    const welcomeMessage =
      this.decodeMls(
        data.welcome,
      )
    if (
      welcomeMessage.wireformat !==
        'mls_welcome'
    ) {
      throw new Error(
        'Expected MLS Welcome',
      )
    }

    const privatePackage =
      copyPrivatePackage(
        saved.privatePackage,
      )
    let state
    try {
      state = await this.mls.joinGroup(
        welcomeMessage.welcome,
        publicMessage.keyPackage,
        privatePackage,
        this.mls.emptyPskIndex,
        this.cipherSuite,
        undefined,
        undefined,
        this.clientConfig,
      )
    } catch (err) {
      wipePrivatePackage(
        privatePackage,
      )
      throw err
    }

    crypto.wipe(
      privatePackage.initPrivateKey,
    )

    const actual =
      bytesToHex(
        state.groupContext.groupId,
      )
    if (actual !== id) {
      throw new Error(
        'MLS Welcome group mismatch',
      )
    }
    const members =
      this.membersFromState(state)
    if (
      ctx.src &&
      !members.includes(ctx.src)
    ) {
      throw new Error(
        'MLS Welcome source is not a member',
      )
    }

    const record =
      this.register(id, state)
    await this.saveState(
      record,
      state,
    )
    await this.saveIndex(record)
    await this.subscribe(record)
    await this.removePackage(
      data.packageId,
    )
    wipePrivatePackage(
      saved.privatePackage,
    )

    this.emit(
      'group:join',
      this.publicState(record),
    )
    return this.publicState(record)
  }
  memberEntry(state, peer) {
    return this.memberEntries(state)
      .find(item => item.addr === peer) ||
      null
  }
  async remove(groupId, peer) {
    const record =
      await this.requireGroup(groupId)
    return this.control(
      record,
      async () => {
        this.assertCoordinator(record)
        if (peer === this.selfAddr()) {
          throw new Error(
            'MLS coordinator cannot remove itself in v1',
          )
        }

        const member =
          this.memberEntry(
            record.state,
            peer,
          )
        if (!member) {
          throw new Error(
            `MLS member not found: ${peer}`,
          )
        }

        const committed =
          await this.commit(
            record,
            [{
              proposalType: 'remove',
              remove: {
                removed:
                  member.leafIndex,
              },
            }],
          )
        return {
          groupId: record.id,
          epoch: committed.epoch,
          members:
            this.membersFromState(
              record.state,
            ),
        }
      },
    )
  }
  async rotate(groupId) {
    const record =
      await this.requireGroup(groupId)
    return this.control(
      record,
      async () => {
        this.assertCoordinator(record)
        const committed =
          await this.commit(
            record,
            [],
          )
        return {
          groupId: record.id,
          epoch: committed.epoch,
          members:
            this.membersFromState(
              record.state,
            ),
        }
      },
    )
  }
  route(action, handler, schema = null) {
    action =
      this.newk.router.normalize(
        action,
      )
    if (typeof handler !== 'function') {
      throw new Error(
        'group.route() requires handler',
      )
    }

    this.contracts.set(
      action,
      {
        schema,
      },
    )
    return this.newk.route(
      action,
      async (data, msg, ctx = {}) => {
        if (!ctx.group) {
          throw new Error(
            'Group route requires MLS group context',
          )
        }
        if (schema) {
          this.newk.router.validateData(
            data,
            schema,
            {
              action,
              data,
              meta: ctx.meta || {},
            },
          )
        }
        return handler(
          data,
          msg,
          ctx,
        )
      },
    )
  }
  encodeApplication(
    action,
    data,
    opts = {},
  ) {
    action =
      this.newk.router.normalize(
        action,
      )
    const known =
      this.contracts.get(action)
    const schema =
      opts.schema ||
      (known && known.schema)
    if (schema) {
      this.newk.router.validateData(
        data,
        schema,
        {
          action,
          data,
          meta: opts.meta || {},
        },
      )
    }

    return codec.encode({
      v: VERSION,
      type: 'application',
      action,
      data,
      meta:
        opts.meta &&
        typeof opts.meta === 'object'
          ? opts.meta
          : {},
    })
  }
  decodeApplication(value) {
    const body = codec.decode(
      toBytes(value),
    )
    if (
      !body ||
      body.v !== VERSION ||
      body.type !== 'application' ||
      typeof body.action !== 'string'
    ) {
      throw new Error(
        'Invalid Newk MLS application envelope',
      )
    }
    body.action =
      this.newk.router.normalize(
        body.action,
      )
    return body
  }
  async send(
    groupId,
    action,
    data,
    opts = {},
  ) {
    const record =
      await this.requireGroup(groupId)
    return this.control(
      record,
      async () => {
        return this.sendNow(
          record,
          action,
          data,
          opts,
        )
      },
    )
  }
  async sendNow(
    record,
    action,
    data,
    opts = {},
  ) {
    const plaintext =
      this.encodeApplication(
        action,
        data,
        opts,
      )

    const result =
      await this.transition(
        record,
        async state => {
          const created =
            await this.mls
              .createApplicationMessage(
                state,
                plaintext,
                this.cipherSuite,
                APP_AD,
              )
          return {
            ...created,
            newState:
              created.newState,
          }
        },
      )

    const message =
      this.encodeMls({
        privateMessage:
          result.privateMessage,
        wireformat:
          'mls_private_message',
        version: 'mls10',
      })
    const deliveries =
      await this.publishWire(
        record,
        message,
      )

    this.emit(
      'group:send',
      {
        groupId: record.id,
        epoch: Number(
          record.state
            .groupContext.epoch,
        ),
        action:
          this.newk.router.normalize(
            action,
          ),
      },
    )
    return {
      groupId: record.id,
      epoch: Number(
        record.state
          .groupContext.epoch,
      ),
      deliveries,
    }
  }
  senderContext(state, message) {
    if (
      message.wireformat !==
        'mls_private_message'
    ) {
      return null
    }
    const pm = message.privateMessage
    const epoch =
      pm.epoch
    let tree
    let secret

    if (
      epoch === state.groupContext.epoch
    ) {
      tree = state.ratchetTree
      secret =
        state.keySchedule
          .senderDataSecret
    } else {
      const historical =
        state.historicalReceiverData
          .get(epoch)
      if (!historical)
        return null
      tree = historical.ratchetTree
      secret =
        historical.senderDataSecret
    }

    return {
      tree,
      secret,
      message: pm,
    }
  }
  async senderOf(state, message) {
    const context =
      this.senderContext(
        state,
        message,
      )
    if (!context)
      return null

    const sender =
      await this.mlsPrivate
        .decryptSenderData(
          context.message,
          context.secret,
          this.cipherSuite,
        )
    if (!sender)
      return null

    const node =
      context.tree[
        sender.leafIndex * 2
      ]
    if (
      !node ||
      node.nodeType !== 'leaf'
    ) {
      throw new Error(
        'MLS sender leaf not found',
      )
    }

    return {
      addr: credential.address(
        node.leaf.credential,
      ),
      leafIndex:
        sender.leafIndex,
      generation:
        sender.generation,
      epoch:
        Number(
          context.message.epoch,
        ),
    }
  }
  async acceptWire(data, ctx = {}) {
    const record =
      await this.requireGroup(
        data.groupId,
      )
    const wire = crypto.copy(
      toBytes(data.message),
    )
    try {
      const message = this.decodeMls(wire)
      const beforeEpoch =
        Number(
          record.state
            .groupContext.epoch,
        )
      if (
        await this.duplicateCommit(
          record,
          message,
          wire,
        )
      ) {
        return {
          ok: true,
          kind: 'epoch',
          epoch: beforeEpoch,
          duplicate: true,
        }
      }
      const sender =
        message.wireformat ===
          'mls_private_message'
          ? await this.senderOf(
              record.state,
              message,
            )
          : null
      const isCommit =
        message.wireformat ===
          'mls_private_message' &&
        message.privateMessage
          .contentType === 'commit'
      if (isCommit) {
        const expected =
          this.coordinatorFromState(
            record.state,
          )
        if (!sender || sender.addr !== expected) {
          const err = new Error(
            'MLS Commit sender is not coordinator',
          )
          err.code = 'mls_not_coordinator'
          throw err
        }
      }

      const result =
        await this.transition(
          record,
          async state => {
            const processed =
              await this.mls
                .processMessage(
                  message,
                  state,
                  this.mls.emptyPskIndex,
                  this.mls.acceptAll,
                  this.cipherSuite,
                )
            const afterEpoch = Number(
              processed.newState
                .groupContext.epoch,
            )
            return {
              ...processed,
              newState:
                processed.newState,
              durable:
                afterEpoch > beforeEpoch
                  ? {
                      commit: {
                        epoch: afterEpoch,
                        message: wire,
                      },
                    }
                  : null,
            }
          },
        )

      const afterEpoch =
        Number(
          record.state
            .groupContext.epoch,
        )
      const removed =
        record.state.groupActiveState.kind ===
          'removedFromGroup'
      if (
        removed &&
        record.subscribed
      ) {
        await this.newk.unsubscribe(
          record.topic,
        )
        record.subscribed = false
      }
      if (afterEpoch > beforeEpoch) {
        this.emit(
          'group:epoch',
          this.publicState(record),
        )
        return {
          ok: true,
          kind: 'epoch',
          epoch: afterEpoch,
        }
      }

      if (
        result.kind ===
          'applicationMessage'
      ) {
        const body =
          this.decodeApplication(
            result.message,
          )
        try {
          await this.newk.router
            .handleMessage(
              {
                payload: {
                  action:
                    body.action,
                  data: body.data,
                  meta:
                    body.meta || {},
                },
              },
              {
                ...ctx,
                group: true,
                groupId: record.id,
                groupPeer:
                  sender &&
                  sender.addr,
                groupEpoch:
                  sender &&
                  sender.epoch,
                groupGeneration:
                  sender &&
                  sender.generation,
                meta:
                  body.meta || {},
              },
            )
        } catch (err) {
          this.emit(
            'group:error',
            err,
            {
              groupId: record.id,
              action: body.action,
            },
          )
        }

        const event = {
          groupId: record.id,
          from:
            sender &&
            sender.addr,
          epoch:
            sender &&
            sender.epoch,
          generation:
            sender &&
            sender.generation,
          action: body.action,
          data: body.data,
          meta:
            body.meta || {},
        }
        this.emit(
          'group:message',
          event,
        )
        return {
          ok: true,
          kind: 'application',
        }
      }

      return {
        ok: true,
        kind: 'control',
      }
    } finally {
      crypto.wipe(wire)
    }
  }
  async syncFromPeer(data, ctx = {}) {
    const record =
      await this.requireGroup(
        data.groupId,
      )
    const members =
      this.membersFromState(
        record.state,
      )
    if (
      !ctx.src ||
      !members.includes(ctx.src)
    ) {
      const err = new Error(
        'MLS sync requester is not a current member',
      )
      err.code =
        'mls_not_member'
      throw err
    }

    return {
      groupId: record.id,
      epoch: Number(
        record.state
          .groupContext.epoch,
      ),
      entries:
        await this.readLogs(
          record.id,
          data.fromEpoch,
        ),
    }
  }
  async catchUp(groupId) {
    const record =
      await this.requireGroup(groupId)
    let epoch = Number(
      record.state
        .groupContext.epoch,
    )
    const peers =
      this.membersFromState(
        record.state,
      )
        .filter(peer => {
          return peer !==
            this.selfAddr()
        })

    let lastError = null
    for (const peer of peers) {
      let reply
      try {
        reply = await request(
          this.newk,
          peer,
          SYNC_ROUTE,
          {
            groupId: record.id,
            fromEpoch: epoch,
          },
        )
      } catch (err) {
        lastError = err
        continue
      }

      const entries =
        reply &&
        Array.isArray(reply.entries)
          ? reply.entries
          : []
      for (
        const entry of entries
          .sort((a, b) => {
            return a.epoch - b.epoch
          })
      ) {
        if (entry.epoch <= epoch)
          continue
        await this.acceptWire(
          {
            groupId: record.id,
            message:
              entry.message,
          },
          {
            src: peer,
            catchUp: true,
          },
        )
        epoch = Number(
          record.state
            .groupContext.epoch,
        )
      }
      await this.subscribe(record)
      return this.publicState(record)
    }

    if (lastError)
      throw lastError
    return this.publicState(record)
  }
  publicState(record) {
    const state = record.state
    if (!state) {
      return {
        groupId: record.id,
        reopenRequired: true,
      }
    }

    return {
      groupId: record.id,
      epoch: Number(
        state.groupContext.epoch,
      ),
      topic: record.topic,
      members:
        this.membersFromState(state),
      coordinator:
        this.coordinatorFromState(
          state,
        ),
      active:
        state.groupActiveState.kind ===
        'active',
      state:
        state.groupActiveState.kind,
      durable: !!this.stateStore,
      retainedEpochs:
        state.historicalReceiverData
          .size,
    }
  }
  async status(groupId = null) {
    if (groupId) {
      const record =
        await this.loadGroup(groupId)
      return record
        ? this.publicState(record)
        : null
    }
    return [...this.records.values()]
      .map(record => {
        return this.publicState(
          record,
        )
      })
  }
  async close(groupId) {
    const record =
      this.records.get(
        this.groupId(groupId),
      )
    if (!record)
      return true
    if (record.subscribed) {
      await this.newk.unsubscribe(
        record.topic,
      )
    }
    wipeOwnedState(record.state)
    record.state = null
    this.records.delete(record.id)
    return true
  }
  async forget(groupId) {
    const id = this.groupId(groupId)
    const record =
      this.records.get(id)
    if (record)
      await this.close(id)
    if (this.indexStore)
      await this.indexStore.del(id)
    if (this.logIndexStore) {
      const epochs =
        await this.logIndexStore.get(id) ||
        []
      for (const epoch of epochs) {
        if (this.stateStore) {
          await this.stateStore.remove(
            'log',
            `${id}:${epoch}`,
          )
        }
      }
      await this.logIndexStore.del(id)
    }
    if (this.stateStore) {
      await this.stateStore.remove(
        'state',
        id,
      )
    }
    this.logs.delete(id)
    this.logMessages.delete(id)
    return true
  }
}

GroupMessagingService.VERSION = VERSION
GroupMessagingService.CIPHERSUITE =
  CIPHERSUITE
GroupMessagingService.KEY_PACKAGE_ROUTE =
  KEY_PACKAGE_ROUTE
GroupMessagingService.WELCOME_ROUTE =
  WELCOME_ROUTE
GroupMessagingService.MESSAGE_ROUTE =
  MESSAGE_ROUTE
GroupMessagingService.SYNC_ROUTE =
  SYNC_ROUTE

module.exports = GroupMessagingService
