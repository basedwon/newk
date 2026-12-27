// lib/surface.js

function lazy(target, name, load) {
  Object.defineProperty(target, name, {
    enumerable: true,
    configurable: true,
    get: load,
  })
}

function attach(Newk) {
  Newk.Newk = Newk
  Newk.Identity = require('./core/identity')
  Newk.Router = require('./core/router')
  Newk.Store = require('./core/store')
  Newk.codec = require('./wire/codec')
  Newk.Chunker = require('./wire/chunker')
  Newk.FileSystem = require('./fs/filesystem')
  Newk.BaseTransport = require('./transport/base-transport')
  Newk.MemTransport = require('./transport/mem-transport')
  Newk.NknTransport = require('./transport/nkn-transport')
  Newk.ChannelTransport = require('./transport/channel-transport')
  Newk.MemPubsub = require('./pubsub/mem-pubsub')
  Newk.NknPubsub = require('./pubsub/nkn-pubsub')
  Newk.topic = require('./pubsub/topic')
  Newk.handshake = require('./services/handshake')

  lazy(
    Newk,
    'SyncService',
    () => require('./services/sync-service'),
  )
  lazy(
    Newk,
    'WebrtcService',
    () => require('./services/webrtc-service'),
  )
  return Newk
}

module.exports = attach
module.exports.lazy = lazy
