// lib/nkn/native/runtime-node.js

const core = require('./node')
const NknNativePacketClient = require('./packet-client')
const NknNativeMultiClient = require('./multiclient')
const NknNativeNodeClient = require('./node-client')
const NknNativeNodeMultiClient = require('./node-multiclient')

module.exports = {
  ...core,
  NknNativePacketClient,
  NknNativeMultiClient,
  NknNativeNodeClient,
  NknNativeNodeMultiClient,
}
