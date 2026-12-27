// lib/nkn/native/browser.js

const core = require('./index')
const NknBrowserWebSocketLink =
  require('./link/browser-websocket')
const {
  NknBrowserRtcLink,
} = require('./link/browser-rtc')

function createBrowserLink(opts = {}) {
  const kind = opts.kind

  if (kind === 'websocket' || kind === 'ws')
    return new NknBrowserWebSocketLink(opts)
  if (kind === 'webrtc' || kind === 'rtc')
    return new NknBrowserRtcLink(opts)

  throw new Error(
    'Browser NKN link kind must be websocket or webrtc',
  )
}

module.exports = {
  ...core,
  NknBrowserWebSocketLink,
  NknBrowserRtcLink,
  createBrowserLink,
}
