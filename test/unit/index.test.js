// test/unit/index.test.js

const { expect } = require('chai')
const node = require('../../lib/index')
const browser = require('../../lib/browser')
const NknClient = require('../../lib/nkn/client')
const ConsensusHostService = require(
  '../../lib/services/consensus-service'
)
const nativeNode = require(
  '../../lib/nkn/native/runtime-node'
)
const nativeBrowser = require(
  '../../lib/nkn/native/runtime-browser'
)
const transfer = require('../../lib/transfer')

describe('package entry surfaces', () => {
  it('defaults to the Node entry', () => {
    expect(node).to.equal(require('../../lib/node'))
    expect(node.init).to.be.a('function')
    expect(node.NodeFileSystem).to.be.a('function')
  })
  it('exposes portable core on both entries', () => {
    const keys = [
      'Identity',
      'Router',
      'Store',
      'codec',
      'Chunker',
      'FileSystem',
      'BaseTransport',
      'MemTransport',
      'NknTransport',
      'ChannelTransport',
      'MemPubsub',
      'NknPubsub',
      'topic',
      'handshake',
      'SyncService',
    ]
    for (const key of keys) {
      expect(node[key], `node.${key}`).to.exist
      expect(browser[key], `browser.${key}`).to.exist
    }
  })
  it('keeps Node-only owners off browser surface', () => {
    expect(browser.NodeFileSystem).to.equal(undefined)
    expect(browser.transports).to.equal(undefined)
    expect(node.transports.TcpTransport).to.be.a('function')
    expect(node.transports.UdpTransport).to.be.a('function')
    expect(node.transports.BroadcastTransport).to.be.a('function')
    expect(node.transports.IpcTransport).to.be.a('function')
  })
  it('defaults browser Newk to direct RTC without NKN SDK WebRTC', async () => {
    const modern = await browser.init({
      autoStart: false,
    })
    const service = await browser.init({
      autoStart: false,
      webrtc: true,
      tls: true,
    })
    const nkn = new NknClient({
      ...service.opts,
      nknWebrtc: true,
    })

    expect(modern.opts.rtc).to.equal(true)
    expect(new NknClient(modern.opts).getClientOpts())
      .to.not.have.property('webrtc')
    expect(new NknClient(service.opts).getClientOpts())
      .to.not.have.property('webrtc')
    expect(nkn.getClientOpts().webrtc).to.equal(true)
    expect(service.opts.tls).to.equal(true)
  })
  it('exports consensus as an optional physical plugin', () => {
    expect(require('../../consensus'))
      .to.equal(ConsensusHostService)
    expect(node.ConsensusHostService)
      .to.equal(undefined)
    expect(browser.ConsensusHostService)
      .to.equal(undefined)
  })
  it('lazily resolves WebRTC service', () => {
    expect(node.WebrtcService).to.be.a('function')
    expect(browser.WebrtcService).to.be.a('function')
  })
  it('exposes native NKN through explicit runtime entries', () => {
    expect(nativeNode.NknNativeNodeClient).to.be.a('function')
    expect(nativeNode.NknNativeNodeMultiClient).to.be.a('function')
    expect(nativeBrowser.NknNativeBrowserClient).to.be.a('function')
    expect(nativeBrowser.NknNativeBrowserMultiClient).to.be.a('function')
  })
  it('exposes negotiated transfer ownership explicitly', () => {
    expect(transfer.TransferContract).to.be.a('function')
    expect(transfer.TransferRouter).to.be.a('function')
    expect(transfer.ContentIdentity).to.be.a('function')
    expect(transfer.WebTorrentRuntime).to.be.an('object')
  })
})
