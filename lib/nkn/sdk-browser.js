// lib/nkn/sdk-browser.js

function getGlobalNkn() {
  if (typeof globalThis !== 'undefined' &&
      globalThis.nkn) {
    return globalThis.nkn
  }
  if (typeof window !== 'undefined' &&
      window.nkn) {
    return window.nkn
  }
  return null
}

function getNknSdk(opts = {}) {
  const sdk = opts.nkn ||
    opts.nknSdk ||
    getGlobalNkn()

  if (!sdk) {
    throw new Error(
      'Newk browser NKN requires the prebuilt NKN browser SDK. ' +
      'Load dist/nkn.min.js before Newk or inject { nkn }.',
    )
  }

  return sdk
}

module.exports = getNknSdk
