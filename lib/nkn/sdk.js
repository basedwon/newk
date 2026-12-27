// lib/nkn/sdk.js

let cached = null

function getNknSdk(opts = {}) {
  if (opts.nkn)
    return opts.nkn
  if (opts.nknSdk)
    return opts.nknSdk
  if (!cached)
    cached = require('nkn-sdk')
  return cached
}

module.exports = getNknSdk
