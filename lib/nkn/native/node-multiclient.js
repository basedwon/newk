// lib/nkn/native/node-multiclient.js

const NknNativeMultiClient = require('./multiclient')
const NknNativeNodeClient = require('./node-client')

class NknNativeNodeMultiClient extends NknNativeMultiClient {
  constructor(opts = {}) {
    super({
      ...opts,
      ClientType:
        opts.ClientType ||
        NknNativeNodeClient,
    })
  }
}

module.exports = NknNativeNodeMultiClient
