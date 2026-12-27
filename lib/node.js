// lib/node.js

if (typeof Blob === 'undefined')
  globalThis.Blob = require('buffer').Blob

const Newk = require('./newk')
const attach = require('./surface')
const { lazy } = attach
const NodeFileSystem = require('./fs/node-filesystem')

class NodeNewk extends Newk {
  getWebrtcServiceOpts(opts = {}) {
    if (opts.createPeer || opts.Peer)
      return { ...opts }

    return {
      ...opts,
      createPeer: require(
        './services/webrtc-peer-node',
      ),
    }
  }
  getSyncServiceOpts(opts = {}) {
    if (opts.fs || opts.filesystem)
      return { ...opts }
    return {
      ...opts,
      root: '',
      fs: new NodeFileSystem({ root: opts.root }),
    }
  }
}

attach(NodeNewk)
NodeNewk.NodeFileSystem = NodeFileSystem
lazy(NodeNewk, 'transports', () => require('./transport/socket-transports'))

module.exports = NodeNewk
