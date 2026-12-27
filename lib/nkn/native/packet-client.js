// lib/nkn/native/packet-client.js

const nacl = require('tweetnacl')
const codec = require('../../wire/codec')
const {
  bytesToHex,
  concatBytes,
  hexToBytes,
  toBytes,
} = require('../../bytes')
const NknNativeEvents = require('./events')
const {
  NknNativeRpc,
} = require('./rpc')
const {
  NknNativeResponseTable,
} = require('./response-table')
const {
  NknNativeKey,
  exactBytes,
  sha256Bytes,
} = require('./crypto/key')
const {
  ClientMessageType,
  CompressionType,
  MESSAGE_ID_SIZE,
  NONCE_LENGTH,
  PayloadType,
  PUBLIC_KEY_LENGTH,
} = require('./protocol/constants')
const {
  decodeClientMessage,
  decodeInboundMessage,
  encodeClientMessage,
  encodeOutboundMessage,
  encodeReceipt,
} = require('./protocol/client-message')
const {
  decodeMessage,
  decodePayload,
  decodeTextData,
  encodeMessage,
  encodePayload,
  encodeTextData,
} = require('./protocol/payload')
const {
  addrToId,
  addrToPubkey,
  serializeSigChainElem,
  serializeSigChainMetadata,
  signSigChain,
} = require('./protocol/sigchain')

const ACTION = Object.freeze({
  SET_CLIENT: 'setClient',
  UPDATE_SIGCHAIN_BLOCK_HASH:
    'updateSigChainBlockHash',
  AUTH_CHALLENGE: 'authChallenge',
})

const WRONG_NODE_ERROR = 48001
const DEFAULT_RESPONSE_TIMEOUT_MS = 5000
const DEFAULT_CONNECT_TIMEOUT_MS = 10000
const DEFAULT_CHALLENGE_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 4
const DEFAULT_MAX_FRAME_BYTES = 1000000

function linkKind(value) {
  if (value === 'webrtc' || value === 'rtc')
    return 'webrtc'
  return 'websocket'
}

function waitForLinkOpen(link, timeoutMs) {
  if (link && typeof link.isOpen === 'function' &&
      link.isOpen()) {
    return Promise.resolve(link)
  }

  return new Promise((resolve, reject) => {
    let timer = null

    const done = fn => value => {
      if (timer)
        clearTimeout(timer)
      if (link && typeof link.off === 'function') {
        link.off('open', onOpen)
        link.off('error', onError)
        link.off('close', onClose)
      }
      fn(value)
    }
    const onOpen = done(() => resolve(link))
    const onError = done(reject)
    const onClose = done(() => {
      reject(
        new Error('NKN link closed before authentication'),
      )
    })

    link.on('open', onOpen)
    link.on('error', onError)
    link.on('close', onClose)

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        onError(
          new Error(
            `NKN link timeout after ${timeoutMs}ms`,
          ),
        )
      }, timeoutMs)
    }
  })
}

function normalizeNode(node = {}) {
  const value = node || {}
  return {
    addr: value.addr || value.wsAddr || null,
    rpcAddr: value.rpcAddr || null,
    pubkey:
      value.pubkey ||
      value.publicKey ||
      null,
    sdp: value.sdp || null,
  }
}

function websocketUrl(addr, tls) {
  if (!addr)
    throw new Error('NKN node websocket address is required')
  if (tls && /^ws:\/\//i.test(addr))
    throw new Error('NKN secure websocket cannot use a ws:// address')
  if (/^wss?:\/\//i.test(addr))
    return addr
  return `${tls ? 'wss' : 'ws'}://${addr}`
}

function redirectError(node) {
  const err = new Error('NKN client redirected to another node')
  err.code = 'wrong_node'
  err.redirect = normalizeNode(node)
  return err
}

class NknNativePacketClient {
  constructor(opts = {}) {
    this.opts = {
      linkKind: 'websocket',
      encrypt: true,
      responseTimeout: DEFAULT_RESPONSE_TIMEOUT_MS,
      connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
      authChallengeTimeout:
        DEFAULT_CHALLENGE_TIMEOUT_MS,
      maxRedirects: MAX_REDIRECTS,
      ...opts,
    }
    this.events = opts.events || new NknNativeEvents()
    this.identity = opts.identity || null
    this.rpc = opts.rpc || new NknNativeRpc(this.opts)
    this.createLink = opts.createLink || null
    this.randomBytesFn = opts.randomBytes || null
    this.responses =
      opts.responses ||
      new NknNativeResponseTable()
    this.onRequest = opts.onRequest || null
    this.rpcServerAddr =
      opts.rpcServerAddr || null
    this.numSubClients = 1
    this.link = null
    this.key = null
    this.node = null
    this.nodes = {}
    this.sigChainBlockHash = null
    this.connected = false
    this.ready = false
    this.closed = false
    this.challenge = null
    this.challengeResolve = null
    this.readyResolve = null
    this.readyReject = null
    this.readyTimer = null
    this.metrics = {
      packetsSent: 0,
      packetsReceived: 0,
      replies: 0,
      acks: 0,
      receipts: 0,
      redirects: 0,
    }
  }

  async init(opts = {}) {
    this.opts = {
      ...this.opts,
      ...opts,
    }
    if (opts.events)
      this.events = opts.events
    if (opts.identity)
      this.identity = opts.identity
    if (opts.rpc)
      this.rpc = opts.rpc
    else if (!this.rpc)
      this.rpc = new NknNativeRpc(this.opts)
    if (opts.createLink)
      this.createLink = opts.createLink
    if (opts.randomBytes)
      this.randomBytesFn = opts.randomBytes
    if (opts.responses)
      this.responses = opts.responses
    if (opts.onRequest)
      this.onRequest = opts.onRequest
    if (opts.rpcServerAddr !== undefined)
      this.rpcServerAddr = opts.rpcServerAddr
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

  diagnose(name, data = {}) {
    const record = {
      scope: 'nkn',
      owner: 'native-packet',
      name,
      at: Date.now(),
      ...data,
    }
    this.events.emit('diagnostic', record, this)
    return record
  }

  randomBytes(length) {
    const value = this.randomBytesFn
      ? this.randomBytesFn(length)
      : nacl.randomBytes(length)
    return exactBytes(
      value,
      length,
      'NKN random value',
    )
  }

  randomUint32() {
    const bytes = this.randomBytes(4)
    return (
      bytes[0] |
      (bytes[1] << 8) |
      (bytes[2] << 16) |
      (bytes[3] << 24)
    ) >>> 0
  }

  getSeed() {
    return this.opts.seed ||
      (this.identity && this.identity.seed) ||
      null
  }

  getIdentifier() {
    return this.opts.identifier ||
      (this.identity && this.identity.id) ||
      null
  }

  getPublicKey() {
    if (this.key)
      return this.key.publicKey
    if (this.identity &&
        typeof this.identity.getPublicHex === 'function') {
      return this.identity.getPublicHex()
    }
    return null
  }

  getAddr() {
    if (this.identity &&
        typeof this.identity.getAddr === 'function') {
      return this.identity.getAddr()
    }
    const publicKey = this.getPublicKey()
    if (!publicKey)
      return null
    const identifier = this.getIdentifier()
    return identifier
      ? `${identifier}.${publicKey}`
      : publicKey
  }

  getNodes() {
    return Object.values(this.nodes)
  }

  getReadyCount() {
    return this.ready ? 1 : 0
  }

  isReady() {
    return this.ready
  }

  resetKey() {
    if (this.key)
      this.key.close()
    const seed = this.getSeed()
    if (!seed)
      throw new Error('Native NKN client requires identity seed')
    this.key = new NknNativeKey(seed)

    const addr = this.getAddr()
    const addrPublic = addrToPubkey(addr)
    if (
      bytesToHex(addrPublic) !==
      this.key.publicKey
    ) {
      this.key.close()
      this.key = null
      throw new Error(
        'Native NKN identity address does not match seed',
      )
    }
    return this.key
  }

  noteNode(node) {
    const value = normalizeNode(node)
    const key =
      value.rpcAddr ||
      value.addr ||
      value.pubkey
    if (!key)
      return null
    const isNew = !this.nodes[key]
    this.nodes[key] = value
    this.node = value
    this.events.emit(
      'node',
      value,
      isNew,
      this,
    )
    return value
  }

  createClientLink(opts = {}) {
    if (typeof this.createLink !== 'function') {
      throw new Error(
        'Native NKN client requires a link factory',
      )
    }
    return this.createLink(opts)
  }

  bindLink(link) {
    link.on(
      'message',
      value => {
        if (this.closed || link !== this.link)
          return
        this.handleLinkMessage(value)
          .catch(err => {
            this.diagnose(
              'packet:receive-failed',
              {
                message: err.message,
              },
            )
            this.events.emit(
              'packetError',
              err,
              this,
            )
          })
      },
    )
    link.on(
      'error',
      err => {
        this.events.emit(
          'wsError',
          err,
          this,
        )
        this.diagnose(
          'link:error',
          {
            message:
              err && err.message ||
              String(err),
          },
        )
      },
    )
    link.on(
      'close',
      event => {
        if (link !== this.link)
          return
        this.ready = false
        this.connected = false
        this.rejectReady(
          new Error('NKN client link closed'),
        )
        this.events.emit(
          'disconnect',
          event,
          this,
        )
      },
    )
    return link
  }

  async closeLink() {
    const link = this.link
    this.link = null
    if (!link)
      return
    try {
      await link.close()
    } catch (err) {
      this.events.emit(
        'closeError',
        err,
        this,
      )
    }
  }

  async create(
    rpcServerAddr = this.rpcServerAddr,
    numSubClients = 1,
  ) {
    if (numSubClients > 1) {
      throw new Error(
        'Native NKN MultiClient begins in Plan 05 Phase 05',
      )
    }

    await this.close()
    this.closed = false
    this.rpcServerAddr =
      rpcServerAddr || null
    this.numSubClients = 1
    this.nodes = {}
    this.sigChainBlockHash = null
    this.resetKey()

    try {
      await this.connect()
    } catch (err) {
      this.ready = false
      this.connected = false
      this.events.emit(
        'connectFailed',
        err,
        this,
      )
      throw err
    }
    return this
  }

  async connect(redirectCount = 0) {
    if (redirectCount >
        Number(this.opts.maxRedirects)) {
      throw new Error(
        'NKN node redirect limit exceeded',
      )
    }

    const kind =
      linkKind(
        this.opts.linkKind ||
        this.opts.kind,
      )
    let node

    if (kind === 'webrtc') {
      const link = this.createClientLink({
        ...this.opts,
        kind: 'webrtc',
        label: this.getAddr(),
      })
      this.link = this.bindLink(link)
      this.challenge = null
      const offer =
        await link.offer(this.getAddr())
      node =
        await this.rpc.getPeerAddr(
          this.getAddr(),
          offer,
          this.rpcServerAddr,
        )
      this.noteNode(node)

      const open = waitForLinkOpen(
        link,
        Number(this.opts.connectTimeout),
      )
      await link.setRemoteDescription(
        node.sdp,
      )
      await open
    } else {
      const method = this.opts.tls
        ? 'getWssAddr'
        : 'getWsAddr'
      node =
        await this.rpc[method](
          this.getAddr(),
          this.rpcServerAddr,
        )
      this.noteNode(node)
      const link = this.createClientLink({
        ...this.opts,
        kind: 'websocket',
        url: websocketUrl(
          node.addr,
          !!this.opts.tls,
        ),
      })
      this.link = this.bindLink(link)
      this.challenge = null
      await link.connect(
        websocketUrl(
          node.addr,
          !!this.opts.tls,
        ),
      )
    }

    try {
      return await this.authenticate()
    } catch (err) {
      if (!err || !err.redirect)
        throw err
      this.metrics.redirects += 1
      this.diagnose(
        'connect:redirect',
        {
          rpcAddr:
            err.redirect.rpcAddr,
          addr:
            err.redirect.addr,
          redirectCount:
            redirectCount + 1,
        },
      )
      await this.closeLink()

      if (kind === 'webrtc') {
        this.rpcServerAddr =
          err.redirect.rpcAddr ||
          this.rpcServerAddr
        return this.connect(
          redirectCount + 1,
        )
      }

      this.noteNode(err.redirect)
      const link = this.createClientLink({
        ...this.opts,
        kind: 'websocket',
        url: websocketUrl(
          err.redirect.addr,
          !!this.opts.tls,
        ),
      })
      this.link = this.bindLink(link)
      this.challenge = null
      await link.connect(
        websocketUrl(
          err.redirect.addr,
          !!this.opts.tls,
        ),
      )
      return this.connectRedirected(
        redirectCount + 1,
      )
    }
  }

  async connectRedirected(redirectCount) {
    if (redirectCount >
        Number(this.opts.maxRedirects)) {
      throw new Error(
        'NKN node redirect limit exceeded',
      )
    }
    try {
      return await this.authenticate()
    } catch (err) {
      if (!err || !err.redirect)
        throw err
      this.metrics.redirects += 1
      this.noteNode(err.redirect)
      await this.closeLink()
      const link = this.createClientLink({
        ...this.opts,
        kind: 'websocket',
        url: websocketUrl(
          err.redirect.addr,
          !!this.opts.tls,
        ),
      })
      this.link = this.bindLink(link)
      this.challenge = null
      await link.connect(
        websocketUrl(
          err.redirect.addr,
          !!this.opts.tls,
        ),
      )
      return this.connectRedirected(
        redirectCount + 1,
      )
    }
  }

  waitForChallenge() {
    if (this.challenge)
      return Promise.resolve(this.challenge)

    const timeoutMs =
      Number(
        this.opts.authChallengeTimeout,
      )
    return new Promise(resolve => {
      let timer = null
      const done = value => {
        if (timer)
          clearTimeout(timer)
        if (this.challengeResolve === done)
          this.challengeResolve = null
        resolve(value)
      }
      this.challengeResolve = done

      if (timeoutMs <= 0) {
        done(null)
        return
      }
      timer = setTimeout(
        () => done(null),
        timeoutMs,
      )
    })
  }

  prepareReady() {
    this.clearReady()
    const timeoutMs =
      Number(this.opts.connectTimeout)

    return new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject

      if (timeoutMs > 0) {
        this.readyTimer = setTimeout(
          () => {
            this.rejectReady(
              new Error(
                `NKN authentication timeout after ${timeoutMs}ms`,
              ),
            )
          },
          timeoutMs,
        )
      }
    })
  }

  clearReady() {
    if (this.readyTimer)
      clearTimeout(this.readyTimer)
    this.readyTimer = null
    this.readyResolve = null
    this.readyReject = null
  }

  resolveReady(value) {
    const resolve = this.readyResolve
    this.clearReady()
    if (resolve)
      resolve(value)
  }

  rejectReady(err) {
    const reject = this.readyReject
    this.clearReady()
    if (reject)
      reject(err)
  }

  async authenticate() {
    const ready = this.prepareReady()
    const challenge =
      await this.waitForChallenge()
    const data = {
      Action: ACTION.SET_CLIENT,
      Addr: this.getAddr(),
    }

    if (challenge) {
      data.ClientSalt =
        bytesToHex(
          challenge.ClientSalt,
        )
      data.Signature =
        bytesToHex(
          challenge.Signature,
        )
    }

    this.link.send(
      JSON.stringify(data),
    )
    this.diagnose(
      'auth:set-client',
      {
        address: this.getAddr(),
        challenge:
          !!challenge,
      },
    )
    return ready
  }

  makeAuthChallenge(value) {
    const challenge =
      hexToBytes(value)
    const salt = this.randomBytes(32)
    const digest =
      sha256Bytes(
        concatBytes([
          challenge,
          salt,
        ]),
      )
    return {
      ClientSalt: salt,
      Signature:
        hexToBytes(
          this.key.signDigest(
            digest,
          ),
        ),
    }
  }

  handleControl(value) {
    let msg
    try {
      msg = JSON.parse(value)
    } catch (err) {
      throw new Error(
        'Invalid NKN control message JSON',
      )
    }

    if (
      msg.Error !== undefined &&
      Number(msg.Error) !== 0
    ) {
      if (
        Number(msg.Error) ===
          WRONG_NODE_ERROR &&
        msg.Result
      ) {
        this.rejectReady(
          redirectError(msg.Result),
        )
        return true
      }
      const err = new Error(
        msg.Message ||
        msg.Desc ||
        `NKN control error ${msg.Error}`,
      )
      err.code = msg.Error
      this.rejectReady(err)
      return true
    }

    switch (msg.Action) {
      case ACTION.AUTH_CHALLENGE: {
        this.challenge =
          this.makeAuthChallenge(
            msg.Challenge,
          )
        const resolve =
          this.challengeResolve
        this.challengeResolve = null
        if (resolve)
          resolve(this.challenge)
        this.diagnose(
          'auth:challenge',
          {
            received: true,
          },
        )
        return true
      }
      case ACTION.SET_CLIENT: {
        const result =
          msg.Result || {}
        this.sigChainBlockHash =
          result.sigChainBlockHash ||
          null
        this.ready = true
        this.connected = true
        const connect = {
          ...result,
          node: this.node,
        }
        this.resolveReady(connect)
        this.events.emit(
          'connect',
          connect,
          this,
        )
        this.diagnose(
          'connect:ready',
          {
            rpcAddr:
              this.node &&
              this.node.rpcAddr,
            addr:
              this.node &&
              this.node.addr,
          },
        )
        return true
      }
      case ACTION.UPDATE_SIGCHAIN_BLOCK_HASH:
        this.sigChainBlockHash =
          msg.Result || null
        this.events.emit(
          'sigChainBlockHash',
          this.sigChainBlockHash,
          this,
        )
        return true
      default:
        this.events.emit(
          'control',
          msg,
          this,
        )
        return false
    }
  }

  async handleLinkMessage(value) {
    if (this.closed)
      return false
    if (typeof value === 'string')
      return this.handleControl(value)
    return this.handlePacket(value)
  }

  createPayload(data, opts = {}) {
    const replyToId =
      opts.replyToId
        ? toBytes(opts.replyToId)
        : new Uint8Array(0)
    const messageId =
      replyToId.length
        ? new Uint8Array(0)
        : opts.messageId
          ? exactBytes(
            opts.messageId,
            MESSAGE_ID_SIZE,
            'NKN message id',
          )
          : this.randomBytes(
            MESSAGE_ID_SIZE,
          )
    const isText =
      typeof data === 'string'
    const payloadData =
      isText
        ? encodeTextData(data)
        : toBytes(data)

    return {
      messageId,
      replyToId,
      bytes: encodePayload({
        type: isText
          ? PayloadType.TEXT
          : PayloadType.BINARY,
        messageId,
        replyToId,
        data: payloadData,
        noReply: !!opts.noReply,
      }),
    }
  }

  encodePayloadMessage(
    payload,
    dest,
    encrypt,
  ) {
    if (!encrypt) {
      return encodeMessage({
        payload,
        encrypted: false,
      })
    }

    const encrypted =
      this.key.encrypt(
        payload,
        addrToPubkey(dest),
      )
    return encodeMessage({
      payload: encrypted.message,
      encrypted: true,
      nonce: encrypted.nonce,
    })
  }

  encodeOutbound(
    dest,
    payloadMessage,
    maxHoldingSeconds = 0,
  ) {
    if (!this.node ||
        !this.node.pubkey) {
      throw new Error(
        'NKN connected node public key is required',
      )
    }

    const nonce = this.randomUint32()
    const blockHash =
      this.sigChainBlockHash
        ? hexToBytes(
          this.sigChainBlockHash,
        )
        : new Uint8Array(0)
    const metadata =
      serializeSigChainMetadata({
        nonce,
        dataSize:
          payloadMessage.byteLength,
        blockHash,
        srcId:
          addrToId(this.getAddr()),
        srcPubkey:
          hexToBytes(
            this.getPublicKey(),
          ),
        destId:
          addrToId(dest),
        destPubkey:
          addrToPubkey(dest),
      })
    const elem =
      serializeSigChainElem({
        nextPubkey:
          exactBytes(
            this.node.pubkey,
            PUBLIC_KEY_LENGTH,
            'NKN node public key',
          ),
      })
    const signed =
      signSigChain(
        this.key,
        metadata,
        elem,
      )

    const outbound =
      encodeOutboundMessage({
        dests: [dest],
        payloads: [payloadMessage],
        maxHoldingSeconds,
        nonce,
        blockHash,
        signatures: [
          hexToBytes(
            signed.signature,
          ),
        ],
      })

    return encodeClientMessage({
      messageType:
        ClientMessageType.OUTBOUND_MESSAGE,
      message: outbound,
      compressionType:
        CompressionType.COMPRESSION_NONE,
    })
  }

  assertReady() {
    if (!this.ready ||
        !this.link ||
        typeof this.link.isOpen !== 'function' ||
        !this.link.isOpen()) {
      throw new Error(
        'Native NKN client is not ready',
      )
    }
  }

  async send(to, data, opts = {}) {
    this.assertReady()
    const authenticatedReplies =
      opts.authenticatedReplies ||
      this.opts.authenticatedReplies
    if (opts.encrypt === false ||
        (!authenticatedReplies &&
          opts.encrypt == null &&
          this.opts.encrypt === false)) {
      throw new Error(
        'Newk NKN routed messages require encryption',
      )
    }
    if (Array.isArray(to)) {
      throw new Error(
        'Native NKN multicast begins in Plan 05 Phase 05',
      )
    }

    const dest =
      typeof to === 'object' && to
        ? to.addr
        : to
    if (!dest)
      throw new Error('NKN destination is required')

    const payload =
      this.createPayload(
        data,
        opts,
      )
    const encrypt =
      authenticatedReplies ||
      (opts.encrypt == null
        ? this.opts.encrypt !== false
        : opts.encrypt !== false)
    const message =
      this.encodePayloadMessage(
        payload.bytes,
        dest,
        encrypt,
      )
    const packet =
      this.encodeOutbound(
        dest,
        message,
        opts.msgHoldingSeconds || 0,
      )
    const expectsReply =
      !opts.noReply &&
      !payload.replyToId.length
    let response = null

    if (expectsReply) {
      response =
        this.responses.wait(
          payload.messageId,
          opts.responseTimeout == null
            ? Number(
              this.opts.responseTimeout,
            )
            : Number(
              opts.responseTimeout,
            ),
          {
            source: dest,
            encrypted: true,
          },
        )
    }

    try {
      this.link.send(packet)
      this.metrics.packetsSent += 1
      this.events.emit(
        'send',
        dest,
        packet,
        opts,
        this,
      )
    } catch (err) {
      if (expectsReply)
        this.responses.reject(
          payload.messageId,
          err,
        )
      throw err
    }

    if (!expectsReply)
      return null
    return response
  }

  decryptPayloadMessage(message, src) {
    if (!message.encrypted)
      return message.payload

    const srcPubkey =
      addrToPubkey(src)
    if (message.encryptedKey &&
        message.encryptedKey.length) {
      if (
        message.nonce.length !==
        NONCE_LENGTH * 2
      ) {
        throw new Error(
          'Invalid NKN multicast nonce length',
        )
      }
      const sharedKey =
        this.key.decrypt(
          message.encryptedKey,
          message.nonce.slice(
            0,
            NONCE_LENGTH,
          ),
          srcPubkey,
        )
      try {
        const opened =
          nacl.secretbox.open(
            message.payload,
            message.nonce.slice(
              NONCE_LENGTH,
            ),
            sharedKey,
          )
        if (!opened) {
          throw new Error(
            'NKN payload authentication failed',
          )
        }
        return Uint8Array.from(opened)
      } finally {
        sharedKey.fill(0)
      }
    }

    return this.key.decrypt(
      message.payload,
      message.nonce,
      srcPubkey,
    )
  }

  async sendReceipt(
    previousRoutingProof,
  ) {
    const proof =
      toBytes(previousRoutingProof)
    if (!proof.length)
      return false

    const elem =
      serializeSigChainElem({})
    const digestOne =
      sha256Bytes(proof)
    const digestTwo =
      sha256Bytes(
        concatBytes([
          digestOne,
          elem,
        ]),
      )
    const receipt =
      encodeReceipt({
        previousRoutingProof: proof,
        signature:
          hexToBytes(
            this.key.signDigest(
              digestTwo,
            ),
          ),
      })
    const packet =
      encodeClientMessage({
        messageType:
          ClientMessageType.RECEIPT,
        message: receipt,
        compressionType:
          CompressionType.COMPRESSION_NONE,
      })
    this.link.send(packet)
    this.metrics.receipts += 1
    return true
  }

  async sendAck(
    dest,
    replyToId,
    encrypt,
  ) {
    const payload =
      encodePayload({
        type: PayloadType.ACK,
        replyToId,
      })
    const message =
      this.encodePayloadMessage(
        payload,
        dest,
        encrypt,
      )
    const packet =
      this.encodeOutbound(
        dest,
        message,
        0,
      )
    this.link.send(packet)
    this.metrics.packetsSent += 1
    this.metrics.acks += 1
    return true
  }

  async sendReply(
    dest,
    data,
    replyToId,
    encrypt,
  ) {
    await this.send(
      dest,
      toBytes(data),
      {
        encrypt,
        replyToId,
        msgHoldingSeconds: 0,
      },
    )
    this.metrics.replies += 1
    return true
  }

  decodeApplication(
    data,
    src,
    noReply = false,
  ) {
    const configuredMax = Number(
      this.opts.maxFrameBytes,
    )
    const maxFrameBytes =
      Number.isSafeInteger(configuredMax) &&
      configuredMax > 0
        ? configuredMax
        : DEFAULT_MAX_FRAME_BYTES
    if (toBytes(data).byteLength > maxFrameBytes)
      return null
    const body = codec.decode(data)
    if (!body ||
        typeof body !== 'object') {
      return {
        src,
        payload: body,
        meta: {},
        noReply: !!noReply,
      }
    }
    return {
      ...body,
      src,
      noReply: !!noReply,
    }
  }

  async handlePacket(value) {
    if (this.closed)
      return false
    const packet =
      decodeClientMessage(value)
    if (
      packet.messageType !==
      ClientMessageType.INBOUND_MESSAGE
    ) {
      return false
    }

    const inbound =
      decodeInboundMessage(
        packet.message,
      )
    this.metrics.packetsReceived += 1

    if (
      inbound.previousRoutingProof &&
      inbound.previousRoutingProof.length
    ) {
      await this.sendReceipt(
        inbound.previousRoutingProof,
      )
    }

    if (!inbound.src) {
      this.diagnose(
        'packet:invalid-source',
        { reason: 'missing source' },
      )
      return false
    }

    const message =
      decodeMessage(
        inbound.payload,
      )
    if (!message.encrypted) {
      this.diagnose(
        'packet:unencrypted-inbound',
        { source: inbound.src },
      )
      return false
    }
    const payloadBytes =
      this.decryptPayloadMessage(
        message,
        inbound.src,
      )
    const payload =
      decodePayload(payloadBytes)

    if (
      payload.type ===
      PayloadType.ACK
    ) {
      if (!payload.replyToId.length) {
        this.diagnose(
          'packet:invalid-ack',
          { reason: 'missing reply id' },
        )
        return false
      }
      const resolved =
        this.responses.resolve(
          payload.replyToId,
          null,
          {
            source: inbound.src,
            encrypted: message.encrypted,
          },
        )
      if (resolved)
        this.metrics.acks += 1
      return true
    }

    let data = payload.data
    if (
      payload.type ===
      PayloadType.TEXT
    ) {
      data =
        decodeTextData(data)
    }

    if (
      payload.replyToId &&
      payload.replyToId.length
    ) {
      const resolved =
        this.responses.resolve(
          payload.replyToId,
          data,
          {
            source: inbound.src,
            encrypted: message.encrypted,
          },
        )
      if (resolved)
        this.metrics.replies += 1
      return true
    }

    if (
      payload.type !==
        PayloadType.BINARY &&
      payload.type !==
        PayloadType.TEXT &&
      payload.type !==
        PayloadType.SESSION
    ) {
      return false
    }

    const request =
      this.decodeApplication(
        data,
        inbound.src,
        payload.noReply,
      )
    if (!request)
      return false
    let reply
    if (
      typeof this.onRequest ===
      'function'
    ) {
      reply =
        await this.onRequest(
          request,
        )
    }
    this.events.emit(
      'message',
      request,
      this,
    )

    if (payload.noReply)
      return true
    if (!payload.messageId.length) {
      this.diagnose(
        'packet:invalid-request',
        { reason: 'missing message id' },
      )
      return false
    }
    if (reply === false)
      return true

    if (
      reply === undefined ||
      reply === null
    ) {
      await this.sendAck(
        inbound.src,
        payload.messageId,
        message.encrypted,
      )
      return true
    }

    await this.sendReply(
      inbound.src,
      codec.encode(reply),
      payload.messageId,
      message.encrypted,
    )
    return true
  }

  status() {
    return {
      kind: 'native',
      address: this.getAddr(),
      publicKey: this.getPublicKey(),
      ready: this.ready,
      connected: this.connected,
      rpcServerAddr:
        this.rpcServerAddr,
      node: this.node
        ? {
          addr: this.node.addr,
          rpcAddr:
            this.node.rpcAddr,
          pubkey:
            this.node.pubkey,
        }
        : null,
      link:
        this.link &&
        typeof this.link.status ===
          'function'
          ? this.link.status()
          : null,
      sigChainBlockHash:
        this.sigChainBlockHash,
      pendingResponses:
        this.responses.status().pending,
      metrics: {
        ...this.metrics,
      },
      closed: this.closed,
    }
  }

  async close() {
    this.closed = true
    this.ready = false
    this.connected = false
    this.rejectReady(
      new Error('NKN client closed'),
    )
    this.responses.clear(
      new Error('NKN client closed'),
    )
    await this.closeLink()

    if (this.key) {
      this.key.close()
      this.key = null
    }

    this.challenge = null
    this.challengeResolve = null
    this.events.emit(
      'close',
      this,
    )
    return this
  }
}

module.exports = NknNativePacketClient
module.exports.ACTION = ACTION
module.exports.WRONG_NODE_ERROR = WRONG_NODE_ERROR
module.exports.NknNativePacketClient = NknNativePacketClient
module.exports.normalizeNode = normalizeNode
module.exports.websocketUrl = websocketUrl
