// test/unit/nkn/client-dataplane.test.js
const { expect } = require('chai')
const NknClient = require('../../../lib/nkn/client')
const codec = require('../../../lib/wire/codec')

// Minimal stand-in for an nkn-sdk client: captures the onMessage handler so the
// test can deliver a MessagePack frame and inspect what gets returned to the SDK
// (which is what nkn-sdk ships back as the reply).
function fakeSdkClient() {
  return {
    addr: 'me.pub',
    handlers: {},
    onMessage(fn) { this.handlers.message = fn },
    onConnect() {}, onConnectFailed() {}, onWsError() {},
    clients: {},
  }
}

describe('NknClient data plane (decode + onRequest reply)', () => {
  it('normalizes outbound data to Uint8Array', async () => {
    const client = new NknClient({})
    let sent = null

    client.client = {
      async send(addr, data) {
        sent = data
        return null
      },
    }

    await client.send(
      'peer',
      {
        data: [1, 2, 3],
      },
    )

    expect(sent).to.be.instanceOf(Uint8Array)
    expect(Array.from(sent)).to.deep.equal([
      1,
      2,
      3,
    ])
  })

  it('keeps Newk RTC separate from nkn-sdk WebRTC', () => {
    const client = new NknClient({
      webrtc: true,
      nknWebrtc: true,
      tls: false,
      connectTimeout: 4321,
      stunServerAddr: [
        'stun:example.test:3478',
      ],
    })

    expect(client.getClientOpts()).to.include({
      webrtc: true,
      tls: false,
      connectTimeout: 4321,
    })
    expect(
      client.getClientOpts().stunServerAddr,
    ).to.deep.equal([
      'stun:example.test:3478',
    ])

    const serviceOnly = new NknClient({
      webrtc: true,
    })
    expect(
      serviceOnly.getClientOpts(),
    ).to.not.have.property('webrtc')
  })

  it('decodes an inbound frame, routes via onRequest, and returns an encoded reply', async () => {
    const client = new NknClient({})
    const sdk = fakeSdkClient()
    client.bind(sdk)
    let seen = null
    client.onRequest = async msg => { seen = msg; return { ok: true, echo: msg.payload } }

    const frame = { src: 'peer.pub', dst: 'me.pub', payload: { action: 'chat/ping', data: { t: 1 } }, meta: { msgId: 'm1' } }
    const reply = await sdk.handlers.message({
      src: 'peer.pub',
      isEncrypted: true,
      payload: codec.encode(frame),
    })

    expect(seen.payload).to.deep.equal({ action: 'chat/ping', data: { t: 1 } })
    expect(codec.isBinary(reply)).to.equal(true)
    expect(codec.decode(reply)).to.deep.equal({ ok: true, echo: { action: 'chat/ping', data: { t: 1 } } })
  })
  it('returns no reply for a noReply frame', async () => {
    const client = new NknClient({})
    const sdk = fakeSdkClient()
    client.bind(sdk)
    let ran = false
    let noReply = null
    client.onRequest = async msg => {
      ran = true
      noReply = msg.noReply
      return { ok: true }
    }
    const frame = { src: 'p', payload: { action: 'x', data: {} }, meta: {}, noReply: false }
    const reply = await sdk.handlers.message({
      src: 'p',
      isEncrypted: true,
      noReply: true,
      payload: codec.encode(frame),
    })
    expect(ran).to.equal(true)
    expect(noReply).to.equal(true)
    expect(reply).to.equal(undefined)
  })
})
