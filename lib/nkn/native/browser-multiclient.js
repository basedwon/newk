// lib/nkn/native/browser-multiclient.js

const NknNativeMultiClient = require('./multiclient')
const NknNativeBrowserClient = require('./browser-client')

class NknNativeBrowserMultiClient extends NknNativeMultiClient {
  constructor(opts = {}) {
    super({
      ...opts,
      ClientType:
        opts.ClientType ||
        NknNativeBrowserClient,
    })
  }
}

module.exports = NknNativeBrowserMultiClient
