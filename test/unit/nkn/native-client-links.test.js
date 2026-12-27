// test/unit/nkn/native-client-links.test.js

const { expect } = require('chai')
const {
  NknBrowserWebSocketLink,
  NknBrowserRtcLink,
  createBrowserLink,
} = require(
  '../../../lib/nkn/native/browser'
)
const {
  NknNodeWebSocketLink,
  createNodeLink,
} = require(
  '../../../lib/nkn/native/node'
)
const {
  decodeDescription,
} = require(
  '../../../lib/nkn/native/link/browser-rtc'
)

class BrowserSocketFake {
  constructor(url, protocols) {
    this.url = url
    this.protocols = protocols
    this.binaryType = null
    this.listeners = new Map()
    this.sent = []
    this.closed = false
    BrowserSocketFake.instances.push(this)
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name))
      this.listeners.set(name, new Set())
    this.listeners.get(name).add(fn)
  }

  removeEventListener(name, fn) {
    const listeners = this.listeners.get(name)
    if (listeners)
      listeners.delete(fn)
  }

  emit(name, value = {}) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return
    for (const fn of [...listeners])
      fn(value)
  }

  send(value) {
    this.sent.push(value)
  }

  close(code, reason) {
    this.closed = true
    this.closeCode = code
    this.closeReason = reason
    this.emit('close', {
      code,
      reason,
    })
  }
}

BrowserSocketFake.instances = []

class NodeSocketFake {
  constructor(url, protocols) {
    this.url = url
    this.protocols = protocols
    this.binaryType = null
    this.listeners = new Map()
    this.sent = []
    this.closed = false
    NodeSocketFake.instances.push(this)
  }

  on(name, fn) {
    if (!this.listeners.has(name))
      this.listeners.set(name, new Set())
    this.listeners.get(name).add(fn)
  }

  off(name, fn) {
    const listeners = this.listeners.get(name)
    if (listeners)
      listeners.delete(fn)
  }

  emit(name, ...args) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return
    for (const fn of [...listeners])
      fn(...args)
  }

  send(value) {
    this.sent.push(value)
  }

  close(code, reason) {
    this.closed = true
    this.closeCode = code
    this.closeReason = reason
    this.emit('close', code, reason)
  }
}

NodeSocketFake.instances = []

class DataChannelFake {
  constructor(label) {
    this.label = label
    this.binaryType = null
    this.listeners = new Map()
    this.sent = []
    this.closed = false
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name))
      this.listeners.set(name, new Set())
    this.listeners.get(name).add(fn)
  }

  emit(name, value = {}) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return
    for (const fn of [...listeners])
      fn(value)
  }

  send(value) {
    this.sent.push(value)
  }

  close() {
    this.closed = true
    this.emit('close', {})
  }
}

class PeerConnectionFake {
  constructor(config) {
    this.config = config
    this.signalingState = 'stable'
    this.iceConnectionState = 'new'
    this.localDescription = null
    this.remoteDescription = null
    this.restartCount = 0
    this.closed = false
    this.channel = null
    PeerConnectionFake.instances.push(this)
  }

  createDataChannel(label) {
    this.channel = new DataChannelFake(label)
    return this.channel
  }

  async createOffer() {
    return {
      type: 'offer',
      sdp: 'native-offer',
    }
  }

  async setLocalDescription(value) {
    this.localDescription = value
  }

  async setRemoteDescription(value) {
    this.remoteDescription = value
  }

  restartIce() {
    this.restartCount += 1
  }

  close() {
    this.closed = true
    this.signalingState = 'closed'
  }
}

PeerConnectionFake.instances = []

function resetFakes() {
  BrowserSocketFake.instances = []
  NodeSocketFake.instances = []
  PeerConnectionFake.instances = []
}

describe('native NKN client links', () => {
  beforeEach(() => {
    resetFakes()
  })

  it('opens browser WebSocket explicitly and sends bytes', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'wss://node.example:30003',
    })
    const pending = link.connect()
    const socket = BrowserSocketFake.instances[0]

    expect(socket.binaryType)
      .to.equal('arraybuffer')
    expect(link.status().state)
      .to.equal('connecting')

    socket.emit('open')
    await pending

    const payload = Uint8Array.from([
      1,
      2,
      3,
    ])
    expect(link.send(payload))
      .to.equal(true)
    expect(socket.sent[0])
      .to.equal(payload)
    expect(link.status())
      .to.include({
        kind: 'browser-websocket',
        state: 'open',
        open: true,
        url: 'wss://node.example:30003',
      })
  })

  it('normalizes browser binary messages to Uint8Array', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'ws://node.example:30002',
    })
    const seen = []
    link.on('message', value => {
      seen.push(value)
    })

    const pending = link.connect()
    const socket = BrowserSocketFake.instances[0]
    socket.emit('open')
    await pending

    const source = Uint8Array.from([
      4,
      5,
      6,
    ])
    socket.emit('message', {
      data: source.buffer,
    })

    expect(seen)
      .to.have.length(1)
    expect(seen[0])
      .to.be.instanceOf(Uint8Array)
    expect([...seen[0]])
      .to.deep.equal([4, 5, 6])
  })

  it('keeps WebSocket control text as text', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'ws://node.example:30002',
    })
    let seen = null
    link.on('message', value => {
      seen = value
    })

    const pending = link.connect()
    const socket = BrowserSocketFake.instances[0]
    socket.emit('open')
    await pending
    socket.emit('message', {
      data: '{"Action":"setClient"}',
    })

    expect(seen)
      .to.equal('{"Action":"setClient"}')
  })

  it('rejects a browser WebSocket failure before open', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'ws://node.example:30002',
    })
    const pending = link.connect()
    const socket = BrowserSocketFake.instances[0]

    socket.emit(
      'error',
      new Error('dial failed'),
    )

    let error = null
    try {
      await pending
    } catch (err) {
      error = err
    }

    expect(error)
      .to.be.instanceOf(Error)
    expect(error.message)
      .to.equal('dial failed')
    expect(link.status().state)
      .to.equal('failed')
  })

  it('closes browser WebSocket without owning reconnect policy', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'ws://node.example:30002',
    })
    const pending = link.connect()
    const socket = BrowserSocketFake.instances[0]
    socket.emit('open')
    await pending

    link.close(1000, 'done')

    expect(socket.closed)
      .to.equal(true)
    expect(socket.closeCode)
      .to.equal(1000)
    expect(link.status().state)
      .to.equal('closed')
  })

  it('settles a pending WebSocket connect when closed', async () => {
    const link = new NknBrowserWebSocketLink({
      WebSocket: BrowserSocketFake,
      url: 'ws://node.example:30002',
    })
    const pending = link.connect()

    link.close()

    let error = null
    try {
      await pending
    } catch (err) {
      error = err
    }

    expect(error)
      .to.be.instanceOf(Error)
    expect(error.message)
      .to.equal('NKN WebSocket closed before open')
    expect(link.status().state)
      .to.equal('closed')
  })

  it('requires an explicit Node WebSocket implementation', () => {
    expect(() => {
      return new NknNodeWebSocketLink()
    }).to.throw(
      'Node WebSocket implementation must be injected',
    )
  })

  it('uses EventEmitter-style Node WebSocket events', async () => {
    const link = new NknNodeWebSocketLink({
      WebSocket: NodeSocketFake,
      url: 'ws://127.0.0.1:30002',
    })
    const seen = []
    link.on('message', value => {
      seen.push(value)
    })

    const pending = link.connect()
    const socket = NodeSocketFake.instances[0]
    socket.emit('open')
    await pending

    const bytes = Uint8Array.from([
      7,
      8,
      9,
    ])
    socket.emit(
      'message',
      bytes,
      true,
    )

    expect([...seen[0]])
      .to.deep.equal([7, 8, 9])
    expect(link.send('control'))
      .to.equal(true)
    expect(socket.sent)
      .to.deep.equal(['control'])
  })

  it('creates an NKN-compatible browser RTC offer', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
      stunServerAddr: 'stun:node.example:3478',
    })

    const encoded = await link.offer(
      'alice.public-key',
    )
    const pc = PeerConnectionFake.instances[0]

    expect(pc.config)
      .to.deep.equal({
        iceServers: [
          {
            urls: 'stun:node.example:3478',
          },
        ],
      })
    expect(pc.channel.label)
      .to.equal('alice.public-key')
    expect(pc.channel.binaryType)
      .to.equal('arraybuffer')
    expect(decodeDescription(encoded))
      .to.deep.equal({
        type: 'offer',
        sdp: 'native-offer',
      })
    expect(link.status().state)
      .to.equal('connecting')
  })

  it('accepts the base64 JSON RTC answer returned by NKN RPC', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    await link.offer('alice.public-key')
    const pc = PeerConnectionFake.instances[0]
    const answer = Buffer.from(
      JSON.stringify({
        type: 'answer',
        sdp: 'node-answer',
      }),
      'utf8',
    ).toString('base64')

    await link.setRemoteDescription(answer)

    expect(pc.remoteDescription)
      .to.deep.equal({
        type: 'answer',
        sdp: 'node-answer',
      })
  })

  it('becomes open only when the RTC data channel opens', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    let opened = 0
    link.on('open', () => {
      opened += 1
    })

    await link.offer('alice.public-key')
    const channel =
      PeerConnectionFake.instances[0].channel

    expect(link.isOpen())
      .to.equal(false)
    channel.emit('open')

    expect(link.isOpen())
      .to.equal(true)
    expect(opened)
      .to.equal(1)
  })

  it('handles NKN RTC ping and pong without console policy', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    let pong = 0
    let messages = 0
    link.on('pong', () => {
      pong += 1
    })
    link.on('message', () => {
      messages += 1
    })

    await link.offer('alice.public-key')
    const channel =
      PeerConnectionFake.instances[0].channel
    channel.emit('open')

    channel.emit('message', {
      data: 'ping',
    })
    channel.emit('message', {
      data: 'pong',
    })

    expect(channel.sent)
      .to.deep.equal(['pong'])
    expect(pong)
      .to.equal(1)
    expect(messages)
      .to.equal(0)
  })

  it('normalizes RTC binary messages and sends when open', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    const seen = []
    link.on('message', value => {
      seen.push(value)
    })

    await link.offer('alice.public-key')
    const channel =
      PeerConnectionFake.instances[0].channel
    channel.emit('open')

    const bytes = Uint8Array.from([
      10,
      11,
    ])
    channel.emit('message', {
      data: bytes.buffer,
    })

    expect([...seen[0]])
      .to.deep.equal([10, 11])
    expect(link.send(bytes))
      .to.equal(true)
    expect(channel.sent[0])
      .to.equal(bytes)
  })

  it('restarts browser RTC ICE after a failed ICE state', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    let restarts = 0
    link.on('iceRestart', () => {
      restarts += 1
    })

    await link.offer('alice.public-key')
    const pc = PeerConnectionFake.instances[0]
    pc.iceConnectionState = 'failed'
    pc.oniceconnectionstatechange()

    expect(pc.restartCount)
      .to.equal(1)
    expect(restarts)
      .to.equal(1)
  })

  it('closes both RTC owners', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerConnectionFake,
    })
    await link.offer('alice.public-key')
    const pc = PeerConnectionFake.instances[0]
    const channel = pc.channel

    link.close()

    expect(channel.closed)
      .to.equal(true)
    expect(pc.closed)
      .to.equal(true)
    expect(link.status().state)
      .to.equal('closed')
  })

  it('requires explicit browser link selection', () => {
    expect(() => {
      return createBrowserLink({
        WebSocket: BrowserSocketFake,
      })
    }).to.throw(
      'Browser NKN link kind must be websocket or webrtc',
    )

    expect(
      createBrowserLink({
        kind: 'ws',
        WebSocket: BrowserSocketFake,
      }),
    ).to.be.instanceOf(NknBrowserWebSocketLink)
    expect(
      createBrowserLink({
        kind: 'rtc',
        RTCPeerConnection: PeerConnectionFake,
      }),
    ).to.be.instanceOf(NknBrowserRtcLink)
  })

  it('keeps Node link selection separate from browser RTC', () => {
    expect(
      createNodeLink({
        WebSocket: NodeSocketFake,
      }),
    ).to.be.instanceOf(NknNodeWebSocketLink)

    expect(() => {
      return createNodeLink({
        kind: 'rtc',
        WebSocket: NodeSocketFake,
      })
    }).to.throw(
      'Node NKN link kind must be websocket',
    )
  })

  it('keeps browser native entry free of Node and SDK owners', () => {
    const fs = require('fs')
    const path = require('path')
    const root = path.join(
      __dirname,
      '../../../lib/nkn/native',
    )
    const files = [
      'browser.js',
      'link/client-link.js',
      'link/websocket-link.js',
      'link/browser-websocket.js',
      'link/browser-rtc.js',
    ]
    const forbidden = [
      "require('nkn-sdk')",
      'require("nkn-sdk")',
      "require('ws')",
      'require("ws")',
      'libsodium',
      'google-protobuf',
      'console.',
    ]

    for (const name of files) {
      const source = fs.readFileSync(
        path.join(root, name),
        'utf8',
      )
      for (const token of forbidden)
        expect(source).not.to.include(token)
    }
  })
})
