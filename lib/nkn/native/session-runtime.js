// lib/nkn/native/session-runtime.js

const {
  bytesToHex,
  toBytes,
} = require('../../bytes')
const NknNativeEvents = require('./events')

const SESSION_VERSION = 1
const SESSION_MARKER = '__newkSession'
const DEFAULT_FRAME_CACHE_MS = 300000

function asAcceptList(value) {
  if (value == null)
    return [/.*/]
  if (Array.isArray(value))
    return value
  return [value]
}

class NknNativeSession {
  constructor(runtime, opts = {}) {
    this.runtime = runtime
    this.id = opts.id
    this.remoteAddr = opts.remoteAddr
    this.inbound = !!opts.inbound
    this.sendSeq = 0
    this.recvSeq = 0
    this.pending = new Map()
    this.readers = []
    this.closed = false
    this.remoteClosed = false
    this.writeTail = Promise.resolve()
    this.metrics = {
      bytesSent: 0,
      bytesReceived: 0,
      framesSent: 0,
      framesReceived: 0,
    }
  }
  status() {
    return {
      id: this.id,
      remoteAddr: this.remoteAddr,
      inbound: this.inbound,
      closed: this.closed,
      remoteClosed: this.remoteClosed,
      sendSeq: this.sendSeq,
      recvSeq: this.recvSeq,
      bufferedFrames: this.pending.size,
      waitingReaders: this.readers.length,
      metrics: {
        ...this.metrics,
      },
    }
  }
  assertOpen() {
    if (this.closed || this.remoteClosed)
      throw new Error('Native NKN session is closed')
  }
  queueData(seq, value) {
    if (seq <= this.recvSeq || this.pending.has(seq))
      return false
    this.pending.set(seq, toBytes(value))
    this.flushReaders()
    return true
  }
  flushReaders() {
    while (this.readers.length) {
      const nextSeq = this.recvSeq + 1
      if (!this.pending.has(nextSeq))
        break
      const value = this.pending.get(nextSeq)
      this.pending.delete(nextSeq)
      this.recvSeq = nextSeq
      this.readers.shift().resolve(value)
    }
  }
  receive(seq, value) {
    const bytes = toBytes(value)
    const added = this.queueData(seq, bytes)
    if (!added)
      return false
    this.metrics.framesReceived += 1
    this.metrics.bytesReceived += bytes.byteLength
    return true
  }
  async write(value) {
    const bytes = toBytes(value)
    const run = async () => {
      this.assertOpen()
      const seq = this.sendSeq + 1
      await this.runtime.sendFrame(
        this,
        'data',
        {
          seq,
          data: bytes,
        },
      )
      this.sendSeq = seq
      this.metrics.framesSent += 1
      this.metrics.bytesSent += bytes.byteLength
      return true
    }
    this.writeTail = this.writeTail.then(run, run)
    return this.writeTail
  }
  read() {
    const nextSeq = this.recvSeq + 1
    if (this.pending.has(nextSeq)) {
      const value = this.pending.get(nextSeq)
      this.pending.delete(nextSeq)
      this.recvSeq = nextSeq
      return Promise.resolve(value)
    }
    if (this.remoteClosed || this.closed) {
      return Promise.reject(
        new Error('Native NKN session is closed'),
      )
    }
    return new Promise((resolve, reject) => {
      this.readers.push({ resolve, reject })
    })
  }
  finishRemote() {
    if (this.remoteClosed)
      return false
    this.remoteClosed = true
    const err = new Error('Native NKN session is closed')
    while (this.readers.length)
      this.readers.shift().reject(err)
    return true
  }
  async close(opts = {}) {
    if (this.closed)
      return this
    try {
      await this.writeTail.catch(() => {})
      if (!this.remoteClosed && opts.remote !== false) {
        await this.runtime.sendFrame(
          this,
          'close',
        )
      }
    } finally {
      this.closed = true
      this.runtime.forget(this.id)
      const err = new Error('Native NKN session is closed')
      while (this.readers.length)
        this.readers.shift().reject(err)
    }
    return this
  }
}

class NknNativeSessionRuntime {
  constructor(opts = {}) {
    this.owner = opts.owner || null
    this.events = opts.events || new NknNativeEvents()
    this.sessions = new Map()
    this.accept = []
    this.frameCache = new Map()
    this.frameCacheMs =
      Number(opts.frameCacheMs) ||
      DEFAULT_FRAME_CACHE_MS
    this.metrics = {
      opened: 0,
      accepted: 0,
      closed: 0,
      duplicateFrames: 0,
      framesSent: 0,
      framesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
    }
  }
  setOwner(owner) {
    this.owner = owner
    return this
  }
  status() {
    return {
      listening: this.accept.length > 0,
      active: this.sessions.size,
      metrics: {
        ...this.metrics,
      },
      sessions: Array.from(this.sessions.values())
        .map(session => session.status()),
    }
  }
  cleanupFrames(now = Date.now()) {
    for (const [key, expiresAt] of this.frameCache) {
      if (expiresAt <= now)
        this.frameCache.delete(key)
    }
  }
  seenFrame(frameId) {
    if (!frameId)
      return false
    const now = Date.now()
    this.cleanupFrames(now)
    if (this.frameCache.has(frameId)) {
      this.metrics.duplicateFrames += 1
      return true
    }
    this.frameCache.set(
      frameId,
      now + this.frameCacheMs,
    )
    return false
  }
  randomHex(length) {
    if (!this.owner ||
        typeof this.owner.randomBytes !== 'function') {
      throw new Error(
        'Native NKN session requires owner entropy',
      )
    }
    return bytesToHex(
      this.owner.randomBytes(length),
    )
  }
  allowed(addr) {
    if (!this.accept.length)
      return false
    for (const rule of this.accept) {
      if (rule instanceof RegExp) {
        rule.lastIndex = 0
        if (rule.test(addr))
          return true
        continue
      }
      if (typeof rule === 'string' && rule === addr)
        return true
      if (typeof rule === 'function' && rule(addr))
        return true
    }
    return false
  }
  async listen(accept = [/.*/]) {
    this.accept = asAcceptList(accept)
    return this
  }
  onSession(handler) {
    this.events.on('session', handler)
    return this
  }
  createSession(opts = {}) {
    const session = new NknNativeSession(
      this,
      opts,
    )
    this.sessions.set(session.id, session)
    return session
  }
  forget(id) {
    this.sessions.delete(id)
    return this
  }
  async dial(addr, opts = {}) {
    if (!addr)
      throw new Error(
        'Native NKN session destination is required',
      )
    const id = opts.sessionId || this.randomHex(16)
    if (this.sessions.has(id)) {
      throw new Error(
        `Native NKN session already exists: ${id}`,
      )
    }
    const session = this.createSession({
      id,
      remoteAddr: addr,
      inbound: false,
    })
    try {
      await this.sendFrame(
        session,
        'open',
      )
      this.metrics.opened += 1
      this.events.emit('open', session, this)
      return session
    } catch (err) {
      this.sessions.delete(id)
      throw err
    }
  }
  async sendFrame(session, type, data = {}) {
    if (!this.owner ||
        typeof this.owner.sendSessionFrame !== 'function') {
      throw new Error(
        'Native NKN session owner cannot send frames',
      )
    }
    const frame = {
      version: SESSION_VERSION,
      sessionId: session.id,
      frameId: this.randomHex(12),
      type,
      ...data,
    }
    const result = await this.owner.sendSessionFrame(
      session.remoteAddr,
      {
        [SESSION_MARKER]: frame,
      },
    )
    this.metrics.framesSent += 1
    if (type === 'data') {
      this.metrics.bytesSent +=
        toBytes(data.data).byteLength
    }
    return result
  }
  parseFrame(msg = {}) {
    const frame = msg && msg[SESSION_MARKER]
    if (!frame || typeof frame !== 'object')
      return null
    if (frame.version !== SESSION_VERSION) {
      throw new Error(
        'Unsupported native NKN session version',
      )
    }
    if (!frame.sessionId || !frame.frameId || !frame.type) {
      throw new Error(
        'Malformed native NKN session frame',
      )
    }
    return frame
  }
  async receive(src, msg) {
    const frame = this.parseFrame(msg)
    if (!frame)
      return false
    this.metrics.framesReceived += 1
    if (this.seenFrame(frame.frameId))
      return true

    let session = this.sessions.get(frame.sessionId)
    if (frame.type === 'open') {
      if (session)
        return true
      if (!this.allowed(src)) {
        const err = new Error(
          `Native NKN session address not allowed: ${src}`,
        )
        err.code = 'addr_not_allowed'
        throw err
      }
      session = this.createSession({
        id: frame.sessionId,
        remoteAddr: src,
        inbound: true,
      })
      this.metrics.accepted += 1
      this.events.emit('session', session, this)
      return true
    }
    if (!session) {
      const err = new Error(
        `Unknown native NKN session: ${frame.sessionId}`,
      )
      err.code = 'session_not_found'
      throw err
    }
    if (frame.type === 'data') {
      if (!Number.isInteger(frame.seq) || frame.seq <= 0) {
        throw new Error(
          'Invalid native NKN session sequence',
        )
      }
      const added = session.receive(
        frame.seq,
        frame.data,
      )
      if (added) {
        this.metrics.bytesReceived +=
          toBytes(frame.data).byteLength
      }
      return true
    }
    if (frame.type === 'close') {
      session.finishRemote()
      this.sessions.delete(frame.sessionId)
      this.metrics.closed += 1
      this.events.emit('close', session, this)
      return true
    }
    throw new Error(
      `Unknown native NKN session frame: ${frame.type}`,
    )
  }
  async close(opts = {}) {
    const sessions = Array.from(this.sessions.values())
    this.sessions.clear()
    for (const session of sessions) {
      session.closed = true
      session.finishRemote()
    }
    if (opts.preserveListen !== true)
      this.accept = []
    this.frameCache.clear()
    return this
  }
}

module.exports = {
  SESSION_MARKER,
  SESSION_VERSION,
  NknNativeSession,
  NknNativeSessionRuntime,
}
