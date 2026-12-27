// lib/services/webrtc-peer-node.js

function createPeer(opts = {}) {
  let SimplePeer
  try {
    SimplePeer = require('simple-peer')
  } catch (err) {
    throw new Error(
      'Node WebRTC requires the optional simple-peer dependency',
    )
  }
  return new SimplePeer(opts)
}

module.exports = createPeer
