// lib/nkn/native/runtime-browser.js

const core = require('./browser')
const NknNativePacketClient = require('./packet-client')
const NknNativeMultiClient = require('./multiclient')
const NknNativeBrowserClient = require('./browser-client')
const NknNativeBrowserMultiClient = require('./browser-multiclient')

module.exports = {
  ...core,
  NknNativePacketClient,
  NknNativeMultiClient,
  NknNativeBrowserClient,
  NknNativeBrowserMultiClient,
}
