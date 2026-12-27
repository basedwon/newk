// lib/nkn/native/browser-client.js

const NknNativePacketClient = require('./packet-client')
const {
  createBrowserLink,
} = require('./browser')

class NknNativeBrowserClient extends NknNativePacketClient {
  constructor(opts = {}) {
    super({
      ...opts,
      createLink:
        opts.createLink ||
        createBrowserLink,
    })
  }
}

module.exports = NknNativeBrowserClient
