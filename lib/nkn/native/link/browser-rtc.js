// lib/nkn/native/link/browser-rtc.js

const {
  bytesToBase64,
  bytesToText,
  isBytes,
  toBytes,
  utf8ToBytes,
  base64ToBytes,
} = require('../../../bytes')
const NknClientLink = require('./client-link')

const PING = 'ping'
const PONG = 'pong'

function browserPeerConnection(opts = {}) {
  if (opts.RTCPeerConnection)
    return opts.RTCPeerConnection
  if (typeof globalThis !== 'undefined')
    return globalThis.RTCPeerConnection || null
  return null
}

function encodeDescription(description) {
  return bytesToBase64(
    utf8ToBytes(
      JSON.stringify(description),
    ),
  )
}

function decodeDescription(value) {
  if (typeof value !== 'string' || !value)
    throw new Error('Remote RTC description is required')
  return JSON.parse(
    bytesToText(
      base64ToBytes(value),
    ),
  )
}

function normalizeRtcMessage(value) {
  if (typeof value === 'string')
    return value
  if (isBytes(value))
    return toBytes(value)
  return value
}

class NknBrowserRtcLink extends NknClientLink {
  constructor(opts = {}) {
    super({
      kind: 'browser-webrtc',
    })
    this.RTCPeerConnection =
      browserPeerConnection(opts)
    this.stunServerAddr =
      opts.stunServerAddr || null
    this.iceServers =
      opts.iceServers || null
    this.label = opts.label || null
    this.iceGatherTimeoutMs = Number(opts.iceGatherTimeoutMs) || 0
    this.finishGather = null
    this.pc = null
    this.channel = null
  }

  getConfig() {
    if (this.iceServers) {
      return {
        iceServers: this.iceServers,
      }
    }
    if (!this.stunServerAddr) {
      return {
        iceServers: [],
      }
    }
    return {
      iceServers: [
        {
          urls: this.stunServerAddr,
        },
      ],
    }
  }

  createPeer() {
    if (!this.RTCPeerConnection) {
      throw new Error(
        'RTCPeerConnection implementation is required',
      )
    }
    const pc = new this.RTCPeerConnection(
      this.getConfig(),
    )
    this.pc = pc
    this.bindPeer(pc)
    return pc
  }

  bindPeer(pc) {
    pc.oniceconnectionstatechange = () => {
      if (pc !== this.pc)
        return
      const state = pc.iceConnectionState
      this.emit('iceState', state, this)
      if (state === 'failed' &&
          typeof pc.restartIce === 'function') {
        pc.restartIce()
        this.emit('iceRestart', this)
      }
    }
    return this
  }

  bindChannel(channel) {
    this.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.addEventListener(
      'open',
      () => this.handleOpen(channel),
    )
    channel.addEventListener(
      'message',
      event => this.handleMessage(channel, event),
    )
    channel.addEventListener(
      'close',
      event => this.handleClose(channel, event),
    )
    channel.addEventListener(
      'error',
      event => this.handleError(channel, event),
    )
    return this
  }

  waitForIce(pc) {
    if (this.iceGatherTimeoutMs <= 0 || pc.iceGatheringState === 'complete')
      return Promise.resolve()

    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        pc.removeEventListener('icegatheringstatechange', changed)
        this.finishGather = null
        resolve()
      }
      const changed = () => {
        if (pc.iceGatheringState === 'complete') done()
      }
      const timer = setTimeout(done, this.iceGatherTimeoutMs)
      this.finishGather = done
      pc.addEventListener('icegatheringstatechange', changed)
    })
  }

  async offer(label = this.label) {
    if (!label)
      throw new Error('RTC data-channel label is required')
    if (this.pc &&
        this.pc.signalingState !== 'closed') {
      throw new Error('RTC offer already created')
    }

    this.label = label
    this.transition('connecting')
    const pc = this.createPeer()
    const channel = pc.createDataChannel(label)
    this.bindChannel(channel)

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    if (pc !== this.pc) throw new Error('NKN RTC offer closed')
    await this.waitForIce(pc)
    if (pc !== this.pc) throw new Error('NKN RTC offer closed')
    const local =
      pc.localDescription || offer
    return encodeDescription(local)
  }

  async setRemoteDescription(value) {
    if (!this.pc)
      throw new Error('RTC offer has not been created')
    const description =
      decodeDescription(value)
    await this.pc.setRemoteDescription(
      description,
    )
    return this
  }

  handleOpen(channel) {
    if (channel !== this.channel)
      return
    this.transition('open')
    this.emit('open', this)
  }

  handleMessage(channel, event) {
    if (channel !== this.channel)
      return
    const value = event &&
      typeof event === 'object' &&
      'data' in event
      ? event.data
      : event

    if (value === PING) {
      channel.send(PONG)
      this.emit('ping', this)
      return
    }
    if (value === PONG) {
      this.emit('pong', this)
      return
    }

    this.emit(
      'message',
      normalizeRtcMessage(value),
      this,
    )
  }

  handleClose(channel, event) {
    if (channel !== this.channel)
      return
    const pc = this.pc
    if (this.finishGather) this.finishGather()
    this.channel = null
    this.pc = null
    if (pc && typeof pc.close === 'function')
      pc.close()
    this.transition('closed')
    this.emit('close', event, this)
  }

  handleError(channel, event) {
    if (channel !== this.channel)
      return
    const error = event instanceof Error
      ? event
      : new Error('NKN WebRTC data-channel error')
    this.emit('error', error, this)
  }

  send(data) {
    this.assertOpen()
    this.channel.send(data)
    return true
  }

  ping() {
    this.assertOpen()
    this.channel.send(PING)
    return true
  }

  close() {
    const channel = this.channel
    const pc = this.pc
    if (this.finishGather) this.finishGather()
    this.channel = null
    this.pc = null

    if (channel &&
        typeof channel.close === 'function') {
      channel.close()
    }
    if (pc && typeof pc.close === 'function')
      pc.close()

    this.transition('closed')
    return this
  }

  status() {
    return {
      ...super.status(),
      label: this.label,
      iceConnectionState:
        this.pc
          ? this.pc.iceConnectionState || null
          : null,
      signalingState:
        this.pc
          ? this.pc.signalingState || null
          : null,
    }
  }
}

module.exports = {
  PING,
  PONG,
  encodeDescription,
  decodeDescription,
  NknBrowserRtcLink,
}
