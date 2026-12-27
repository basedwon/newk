// lib/nkn/native/node.js

const core = require('./index')
const NknNodeWebSocketLink =
  require('./link/node-websocket')

function createNodeLink(opts = {}) {
  const kind = opts.kind || 'websocket'
  if (kind !== 'websocket' && kind !== 'ws') {
    throw new Error(
      'Node NKN link kind must be websocket',
    )
  }
  return new NknNodeWebSocketLink(opts)
}

module.exports = {
  ...core,
  NknNodeWebSocketLink,
  createNodeLink,
}
