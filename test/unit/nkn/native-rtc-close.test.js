// test/unit/nkn/native-rtc-close.test.js

const { expect } = require('chai')
const {
  NknBrowserRtcLink,
} = require(
  '../../../lib/nkn/native/browser'
)

class ChannelFake {
  constructor() {
    this.listeners = new Map()
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name))
      this.listeners.set(name, new Set())
    this.listeners.get(name).add(fn)
  }

  removeEventListener(name, fn) {
    this.listeners.get(name)?.delete(fn)
  }

  emit(name, value = {}) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return
    for (const fn of [...listeners])
      fn(value)
  }

  close() {}
}

class PeerFake extends ChannelFake {
  constructor() {
    super()
    this.iceGatheringState = 'gathering'
    this.signalingState = 'stable'
    this.iceConnectionState = 'new'
    this.closed = false
  }

  createDataChannel() {
    this.channel = new ChannelFake()
    return this.channel
  }

  async createOffer() {
    return {
      type: 'offer',
      sdp: 'offer',
    }
  }

  async setLocalDescription(value) {
    this.localDescription = value
  }

  close() {
    this.closed = true
    this.signalingState = 'closed'
  }
}

describe('native NKN RTC close ownership', () => {
  for (const closed of [false, true]) {
    it(`settles ICE gathering on ${closed ? 'close' : 'completion'}`, async () => {
      const link = new NknBrowserRtcLink({
        RTCPeerConnection: PeerFake, iceGatherTimeoutMs: 1000,
      })
      const outcome = link.offer('alice').catch(err => err)
      const pc = link.pc
      await Promise.resolve()
      await Promise.resolve()
      expect(pc.listeners.get('icegatheringstatechange').size).to.equal(1)
      if (closed) {
        link.close()
        expect(await outcome).to.be.instanceOf(Error)
      } else {
        pc.iceGatheringState = 'complete'
        pc.emit('icegatheringstatechange')
        expect(await outcome).to.be.a('string')
        link.close()
      }
      expect(pc.listeners.get('icegatheringstatechange').size).to.equal(0)
    })
  }

  it('releases the peer when the data channel closes remotely', async () => {
    const link = new NknBrowserRtcLink({
      RTCPeerConnection: PeerFake,
    })

    await link.offer('alice.public-key')
    const pc = link.pc
    const channel = link.channel
    channel.emit('open')

    channel.emit('close')

    expect(pc.closed)
      .to.equal(true)
    expect(link.pc)
      .to.equal(null)
    expect(link.channel)
      .to.equal(null)
    expect(link.status().state)
      .to.equal('closed')
  })
})
