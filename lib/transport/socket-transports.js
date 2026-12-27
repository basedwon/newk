// lib/transport/socket-transports.js
// Thin ChannelTransport subclasses, one per channel medium. Each just builds
// its channel from opts; all the wire semantics live in ChannelTransport.
const ChannelTransport = require('./channel-transport')
const MemoryChannel = require('./channels/memory-channel')
const TcpChannel = require('./channels/tcp-channel')
const UdpChannel = require('./channels/udp-channel')
const BroadcastChannelChannel = require('./channels/broadcast-channel')
const IpcChannel = require('./channels/ipc-channel')

function channelOpts(self, opts) {
  return { ...opts, addr: self.getSelfAddr() }
}

class MemoryChannelTransport extends ChannelTransport {
  createChannel(opts = {}) { return new MemoryChannel(channelOpts(this, opts)) }
}
class TcpTransport extends ChannelTransport {
  createChannel(opts = {}) { return new TcpChannel(channelOpts(this, opts)) }
}
class UdpTransport extends ChannelTransport {
  createChannel(opts = {}) { return new UdpChannel(channelOpts(this, opts)) }
}
class BroadcastTransport extends ChannelTransport {
  createChannel(opts = {}) { return new BroadcastChannelChannel(channelOpts(this, opts)) }
}
class IpcTransport extends ChannelTransport {
  createChannel(opts = {}) { return new IpcChannel(channelOpts(this, opts)) }
}

module.exports = {
  MemoryChannelTransport,
  TcpTransport,
  UdpTransport,
  BroadcastTransport,
  IpcTransport,
}
