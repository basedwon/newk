// lib/nkn/native/link/browser-websocket.js

const NknWebSocketLink = require('./websocket-link')

function browserWebSocket(opts = {}) {
  if (opts.WebSocket)
    return opts.WebSocket
  if (typeof globalThis !== 'undefined')
    return globalThis.WebSocket || null
  return null
}

class NknBrowserWebSocketLink extends NknWebSocketLink {
  constructor(opts = {}) {
    super({
      ...opts,
      kind: 'browser-websocket',
      WebSocket: browserWebSocket(opts),
    })
  }
}

module.exports = NknBrowserWebSocketLink
