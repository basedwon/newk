// lib/nkn/native/node-client.js

const NknNativePacketClient = require('./packet-client')
const {
  createNodeLink,
} = require('./node')

class NknNativeNodeClient extends NknNativePacketClient {
  constructor(opts = {}) {
    super({
      ...opts,
      createLink:
        opts.createLink ||
        createNodeLink,
    })
  }
}

module.exports = NknNativeNodeClient
