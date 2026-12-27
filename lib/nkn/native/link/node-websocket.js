// lib/nkn/native/link/node-websocket.js

const NknWebSocketLink = require('./websocket-link')

class NknNodeWebSocketLink extends NknWebSocketLink {
  constructor(opts = {}) {
    if (!opts.WebSocket) {
      throw new Error(
        'Node WebSocket implementation must be injected',
      )
    }

    super({
      ...opts,
      kind: 'node-websocket',
      WebSocket: opts.WebSocket,
    })
  }
}

module.exports = NknNodeWebSocketLink
