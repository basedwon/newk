// lib/nkn/native/chain-registry.js

let NativeChainType = null

function registerNativeChainType(Type) {
  if (typeof Type !== 'function')
    throw new TypeError('Native NKN chain type must be a constructor')
  NativeChainType = Type
  return Type
}

function getNativeChainType() {
  return NativeChainType
}

module.exports = {
  registerNativeChainType,
  getNativeChainType,
}
