// lib/nkn/native/chain.js

const NknNativeChain = require('./chain-impl')
const {
  registerNativeChainType,
} = require('./chain-registry')

module.exports = registerNativeChainType(NknNativeChain)
