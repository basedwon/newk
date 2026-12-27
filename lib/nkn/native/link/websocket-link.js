// lib/nkn/native/link/websocket-link.js

const {
  isBytes,
  toBytes,
} = require('../../../bytes')
const NknClientLink = require('./client-link')

function addListener(target, name, fn) {
  if (target &&
      typeof target.addEventListener === 'function') {
    target.addEventListener(name, fn)
    return () => {
      if (typeof target.removeEventListener === 'function')
        target.removeEventListener(name, fn)
    }
  }

  if (target && typeof target.on === 'function') {
    target.on(name, fn)
    return () => {
      if (typeof target.off === 'function')
        target.off(name, fn)
      else if (typeof target.removeListener === 'function')
        target.removeListener(name, fn)
    }
  }

  const key = `on${name}`
  const previous = target && target[key]
  if (!target)
    throw new Error('Missing WebSocket target')
  target[key] = fn
  return () => {
    if (target[key] === fn)
      target[key] = previous || null
  }
}

function messageData(event) {
  if (event &&
      typeof event === 'object' &&
      'data' in event) {
    return event.data
  }
  return event
}

function normalizeMessage(value) {
  if (typeof value === 'string')
    return value
  if (isBytes(value))
    return toBytes(value)
  return value
}

class NknWebSocketLink extends NknClientLink {
  constructor(opts = {}) {
    super({
      kind: opts.kind || 'websocket',
    })
    this.WebSocket = opts.WebSocket || null
    this.url = opts.url || null
    this.protocols = opts.protocols
    this.binaryType = opts.binaryType || 'arraybuffer'
    this.socket = null
    this.disposers = []
    this.openPromise = null
    this.openResolve = null
    this.openReject = null
  }

  createSocket(url = this.url) {
    if (!this.WebSocket)
      throw new Error('WebSocket implementation is required')
    if (!url)
      throw new Error('WebSocket URL is required')

    if (this.protocols == null)
      return new this.WebSocket(url)
    return new this.WebSocket(
      url,
      this.protocols,
    )
  }

  bind(socket) {
    this.unbind()
    this.disposers = [
      addListener(
        socket,
        'open',
        () => this.handleOpen(socket),
      ),
      addListener(
        socket,
        'message',
        event => this.handleMessage(socket, event),
      ),
      addListener(
        socket,
        'close',
        event => this.handleClose(socket, event),
      ),
      addListener(
        socket,
        'error',
        event => this.handleError(socket, event),
      ),
    ]
    return this
  }

  unbind() {
    for (const dispose of this.disposers)
      dispose()
    this.disposers = []
    return this
  }

  connect(url = this.url) {
    if (this.state === 'connecting' && this.openPromise)
      return this.openPromise
    if (this.isOpen())
      return Promise.resolve(this)

    this.url = url || this.url
    this.transition('connecting', {
      url: this.url,
    })

    let socket
    try {
      socket = this.createSocket(this.url)
      socket.binaryType = this.binaryType
      this.socket = socket
      this.bind(socket)
    } catch (err) {
      this.transition('failed', {
        url: this.url,
      })
      return Promise.reject(err)
    }

    this.openPromise = new Promise((resolve, reject) => {
      this.openResolve = resolve
      this.openReject = reject
    })

    return this.openPromise
  }

  handleOpen(socket) {
    if (socket !== this.socket ||
        this.state !== 'connecting') {
      return
    }
    this.transition('open', {
      url: this.url,
    })
    const resolve = this.openResolve
    this.clearOpenPromise()
    if (resolve)
      resolve(this)
    this.emit('open', this)
  }

  handleMessage(socket, event) {
    if (socket !== this.socket)
      return
    const value = normalizeMessage(
      messageData(event),
    )
    this.emit('message', value, this)
  }

  handleClose(socket, event) {
    if (socket !== this.socket)
      return
    const reject = this.openReject
    this.clearOpenPromise()
    this.unbind()
    this.socket = null
    this.transition('closed', {
      url: this.url,
    })
    if (reject)
      reject(new Error('NKN WebSocket closed before open'))
    this.emit('close', event, this)
  }

  handleError(socket, event) {
    if (socket !== this.socket)
      return
    const error = event instanceof Error
      ? event
      : new Error('NKN WebSocket error')
    const reject = this.openReject
    this.clearOpenPromise()
    if (this.state === 'connecting')
      this.transition('failed', {
        url: this.url,
      })
    if (reject)
      reject(error)
    this.emit('error', error, this)
  }

  clearOpenPromise() {
    this.openPromise = null
    this.openResolve = null
    this.openReject = null
  }

  send(data) {
    this.assertOpen()
    this.socket.send(data)
    return true
  }

  close(code, reason) {
    const socket = this.socket
    const reject = this.openReject
    this.clearOpenPromise()
    if (reject) {
      reject(
        new Error('NKN WebSocket closed before open'),
      )
    }
    if (!socket) {
      this.transition('closed', {
        url: this.url,
      })
      return this
    }

    this.transition('closing', {
      url: this.url,
    })
    if (code == null)
      socket.close()
    else
      socket.close(code, reason)
    return this
  }

  status() {
    return {
      ...super.status(),
      url: this.url,
    }
  }
}

module.exports = NknWebSocketLink
