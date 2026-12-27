// test/fakes/turn-tcp.js

// Bounded RFC 5389/5766 loopback fixture, not a deployed TURN service. Chromium
// managed policy may prohibit host UDP candidates; this fixture accepts TCP
// clients and relays only between UDP allocations owned by this same server.
const net = require('net')
const dgram = require('dgram')
const { createHash, createHmac, timingSafeEqual } = require('crypto')

const COOKIE = 0x2112a442
const REALM = 'newk-cloud-fixture'
const NONCE = 'newk-loopback-tcp-v1'
const USER = 'fixture'
const PASSWORD = 'fixture-only-turn-password'
const ADDRESS = 0x0012
const MAPPED = 0x0020
const PEER = 0x0012
const DATA = 0x0013

function attribute(type, value) {
  const result = Buffer.alloc(4 + ((value.length + 3) & ~3))

  result.writeUInt16BE(type)
  result.writeUInt16BE(value.length, 2)
  value.copy(result, 4)
  return result
}

function address(type, port) {
  const bytes = Buffer.alloc(8)

  bytes[1] = 1
  bytes.writeUInt16BE(port ^ (COOKIE >>> 16), 2)
  bytes.writeUInt32BE((0x7f000001 ^ COOKIE) >>> 0, 4)
  return attribute(type, bytes)
}

function readAddress(value) {
  if (!value || value.length !== 8 || value[1] !== 1 ||
      (value.readUInt32BE(4) ^ COOKIE) >>> 0 !== 0x7f000001) {
    throw new Error('TURN fixture accepts loopback allocations only')
  }
  return value.readUInt16BE(2) ^ (COOKIE >>> 16)
}

function integer(type, value) {
  const bytes = Buffer.alloc(4)

  bytes.writeUInt32BE(value)
  return attribute(type, bytes)
}

function attributes(message) {
  const result = new Map()

  for (let offset = 20; offset + 4 <= message.length;) {
    const length = message.readUInt16BE(offset + 2)
    const end = offset + 4 + length

    if (end > message.length) throw new Error('Truncated TURN attribute')
    result.set(message.readUInt16BE(offset), {
      offset, value: message.subarray(offset + 4, end),
    })
    offset += 4 + ((length + 3) & ~3)
  }
  return result
}

function integrityKey() {
  return createHash('md5').update(USER + ':' + REALM + ':' + PASSWORD).digest()
}

function packet(type, transaction, items, authenticated = false) {
  const header = Buffer.alloc(20)
  const body = Buffer.concat(items)

  header.writeUInt16BE(type)
  header.writeUInt16BE(body.length + (authenticated ? 24 : 0), 2)
  header.writeUInt32BE(COOKIE, 4)
  transaction.copy(header, 8)
  const unsigned = Buffer.concat([header, body])

  return authenticated ? Buffer.concat([unsigned,
    attribute(0x0008, createHmac('sha1', integrityKey())
      .update(unsigned).digest())]) : unsigned
}

function authenticated(message, fields) {
  const digest = fields.get(0x0008)

  if (fields.get(0x0006)?.value.toString() !== USER ||
      fields.get(0x0014)?.value.toString() !== REALM ||
      fields.get(0x0015)?.value.toString() !== NONCE ||
      digest?.value.length !== 20) return false
  const prefix = Buffer.from(message.subarray(0, digest.offset))

  prefix.writeUInt16BE(digest.offset + 24 - 20, 2)
  const expected = createHmac('sha1', integrityKey()).update(prefix).digest()

  return timingSafeEqual(expected, digest.value)
}

class LoopbackTurnServer {
  constructor() {
    this.clients = new Set()
    this.allocations = new Map()
    this.trace = { allocations: 0, datagrams: 0, channelFrames: 0 }
    this.server = net.createServer(socket => this.accept(socket))
  }
  async open() {
    await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve))
    this.port = this.server.address().port
    return this
  }
  iceServers() {
    return [{ urls: 'turn:127.0.0.1:' + this.port + '?transport=tcp',
      username: USER, credential: PASSWORD }]
  }
  accept(socket) {
    if (this.clients.size >= 8) return socket.destroy()
    const client = { socket, buffer: Buffer.alloc(0), udp: null,
      channels: new Map(), permissions: new Set(), queue: Promise.resolve() }

    this.clients.add(client)
    socket.setTimeout(60000, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('close', () => {
      if (client.udp) {
        this.allocations.delete(client.port)
        client.udp.close()
        client.udp = null
      }
      this.clients.delete(client)
    })
    socket.on('data', bytes => {
      client.buffer = Buffer.concat([client.buffer, bytes])
      if (client.buffer.length > 131072) return socket.destroy()
      while (client.buffer.length >= 4) {
        const channel = client.buffer.readUInt16BE()
        const length = client.buffer.readUInt16BE(2)
        const channelData = channel >= 0x4000 && channel <= 0x7fff
        const total = channelData ? 4 + ((length + 3) & ~3) : 20 + length

        if (client.buffer.length < total) break
        const message = Buffer.from(client.buffer.subarray(0, total))

        client.buffer = client.buffer.subarray(total)
        if (channelData) {
          this.trace.channelFrames += 1
          this.send(client, client.channels.get(channel),
            message.subarray(4, 4 + length))
        }
        else {
          client.queue = client.queue.then(() => this.control(client, message))
            .catch(() => socket.destroy())
        }
      }
    })
  }
  send(client, port, bytes) {
    if (!client.udp || !this.allocations.has(port) || bytes.length > 65507) return
    client.permissions.add(port)
    this.trace.datagrams += 1
    client.udp.send(bytes, port, '127.0.0.1', () => {})
  }
  async allocate(client) {
    if (client.udp) return
    const udp = dgram.createSocket('udp4')

    udp.on('error', () => {})
    await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve))
    client.udp = udp
    client.port = udp.address().port
    this.allocations.set(client.port, client)
    this.trace.allocations += 1
    udp.on('message', (bytes, source) => {
      if (source.address !== '127.0.0.1' ||
          !this.allocations.has(source.port) || client.socket.destroyed) return
      const channel = [...client.channels].find(([, port]) =>
        port === source.port)?.[0]

      if (channel) {
        const header = Buffer.alloc(4)

        header.writeUInt16BE(channel)
        header.writeUInt16BE(bytes.length, 2)
        client.socket.write(Buffer.concat([header, bytes,
          Buffer.alloc((4 - bytes.length % 4) % 4)]))
      }
      else {
        client.socket.write(packet(0x0017, Buffer.alloc(12), [
          address(PEER, source.port), attribute(DATA, bytes),
        ]))
      }
    })
  }
  async control(client, message) {
    if (message.length < 20 || message.readUInt32BE(4) !== COOKIE) {
      throw new Error('Invalid TURN framing')
    }
    const type = message.readUInt16BE()
    const transaction = message.subarray(8, 20)
    const fields = attributes(message)

    if (type === 0x0016) {
      const port = readAddress(fields.get(PEER)?.value)

      return this.send(client, port, fields.get(DATA)?.value || Buffer.alloc(0))
    }
    if (!authenticated(message, fields)) {
      const code = Buffer.from([0, 0, 4, 1])

      client.socket.write(packet(type | 0x0110, transaction, [
        attribute(0x0009, Buffer.concat([code, Buffer.from('Unauthorized')])),
        attribute(0x0014, Buffer.from(REALM)),
        attribute(0x0015, Buffer.from(NONCE)),
      ]))
      return
    }
    const items = []

    if (type === 0x0003) {
      await this.allocate(client)
      items.push(address(0x0016, client.port),
        address(MAPPED, client.socket.remotePort), integer(0x000d, 600))
    }
    else if (type === 0x0009 || type === 0x0008) {
      const port = readAddress(fields.get(ADDRESS)?.value)

      if (!this.allocations.has(port)) throw new Error('Unknown allocation')
      client.permissions.add(port)
      if (type === 0x0009) {
        const channel = fields.get(0x000c)?.value.readUInt16BE()

        if (channel < 0x4000 || channel > 0x7fff) {
          throw new Error('Invalid TURN channel')
        }
        client.channels.set(channel, port)
      }
    }
    else if (type === 0x0004) items.push(integer(0x000d, 600))
    else throw new Error('Unsupported TURN fixture method')
    client.socket.write(packet(type | 0x0100, transaction, items, true))
  }
  async close() {
    for (const client of this.clients) client.socket.destroy()
    await new Promise(resolve => this.server.close(resolve))
  }
}

module.exports = { LoopbackTurnServer }
