// lib/services/session-file-transfer.js

const { Events, Crypto } = require('../utils')
const codec = require('../wire/codec')
const {
  toBytes,
} = require('../bytes')

class SessionFileTransfer {
  constructor(opts = {}) {
    this.events = opts.events || new Events(opts)
    this.session = opts.session || null
    this.fs = opts.fs || opts.filesystem || null
    this.chunkSize = opts.chunkSize || 64 * 1024
    this.started = false
  }
  setFileSystem(fs) {
    this.fs = fs
    return this
  }
  requireFileSystem() {
    if (!this.fs)
      throw new Error(
        'SessionFileTransfer requires filesystem',
      )
    return this.fs
  }
  requireSession() {
    if (!this.session)
      throw new Error(
        'SessionFileTransfer requires session runtime',
      )
    return this.session
  }
  async start() {
    if (this.started)
      return this

    const session = this.requireSession()
    await session.listen(async stream => {
      await this.handle(stream)
    })
    this.started = true
    return this
  }
  async stop() {
    this.started = false
    return this
  }
  async writePacket(stream, value) {
    return stream.writeMessage(
      codec.encode(value),
    )
  }
  async readPacket(stream) {
    return codec.decode(
      await stream.readMessage(),
    )
  }
  async open(peer, action, data = {}) {
    const stream = await this.requireSession()
      .dial(peer)
    await this.writePacket(stream, {
      action,
      data,
    })
    return stream
  }
  async verify(path, meta = {}, opts = {}) {
    const fs = this.requireFileSystem()
    const stat = await fs.stat(path, opts) || {}

    if (meta.size != null &&
        Number(meta.size) !== Number(stat.size)) {
      throw new Error(
        `Transferred size mismatch: ${path}`,
      )
    }

    if (meta.hash) {
      const bytes = await fs.read(path, opts)
      if (Crypto.hash(bytes) !== meta.hash) {
        throw new Error(
          `Transferred hash mismatch: ${path}`,
        )
      }
    }

    return stat
  }
  async sendChunks(stream, path, opts = {}) {
    const fs = this.requireFileSystem()
    const reader = await fs.createReader(
      path,
      {
        ...opts,
        chunkSize: this.chunkSize,
      },
    )

    let size = 0
    for await (const value of reader) {
      const chunk = toBytes(value)
      size += chunk.byteLength
      await stream.writeMessage(chunk)
    }

    await stream.writeMessage(
      new Uint8Array(0),
    )
    return size
  }
  async receiveChunks(stream, path, meta, opts = {}) {
    const fs = this.requireFileSystem()
    const writer = await fs.createWriter(
      path,
      {
        ...opts,
        mtimeMs: meta.mtimeMs,
        hash: meta.hash,
      },
    )
    let size = 0

    try {
      while (true) {
        const chunk = toBytes(
          await stream.readMessage(),
        )
        if (!chunk.byteLength)
          break
        size += chunk.byteLength
        await writer.write(chunk)
      }
      await writer.close()
    } catch (err) {
      if (writer &&
          typeof writer.abort === 'function') {
        await writer.abort()
      }
      throw err
    }

    if (meta.size != null &&
        Number(meta.size) !== size) {
      throw new Error(
        `Transferred size mismatch: ${path}`,
      )
    }

    await this.verify(path, meta, opts)
    return size
  }
  async put(peer, path, meta = {}, opts = {}) {
    if (!this.started)
      await this.start()
    const fs = this.requireFileSystem()
    const stat = await fs.stat(path, opts) || {}
    const file = {
      path,
      size:
        meta.size != null
          ? meta.size
          : stat.size,
      mtimeMs:
        meta.mtimeMs != null
          ? meta.mtimeMs
          : stat.mtimeMs,
      hash: meta.hash || stat.hash || '',
    }
    const stream = await this.open(
      peer,
      'sync/file/put',
      {
        file,
        dir: opts.dir || '.',
      },
    )

    try {
      await this.sendChunks(
        stream,
        path,
        opts,
      )
      const reply = await this.readPacket(stream)
      if (!reply || reply.ok !== true) {
        throw new Error(
          reply && reply.error ||
          'Session file put failed',
        )
      }
      return reply
    } finally {
      await stream.close()
    }
  }
  async get(peer, path, meta = {}, opts = {}) {
    if (!this.started)
      await this.start()
    const stream = await this.open(
      peer,
      'sync/file/get',
      {
        path,
        dir: opts.dir || '.',
      },
    )

    try {
      const reply = await this.readPacket(stream)
      if (!reply || reply.ok !== true) {
        throw new Error(
          reply && reply.error ||
          'Session file get failed',
        )
      }

      const file = {
        ...(reply.file || {}),
        ...meta,
        path,
      }
      const size = await this.receiveChunks(
        stream,
        path,
        file,
        opts,
      )

      return {
        ok: true,
        path,
        size,
        mtimeMs: file.mtimeMs || 0,
        hash: file.hash || '',
        session: true,
      }
    } finally {
      await stream.close()
    }
  }
  async handle(stream) {
    try {
      const request = await this.readPacket(stream)
      const action = request && request.action
      const data = request && request.data || {}

      if (action === 'sync/file/put')
        return this.handlePut(stream, data)
      if (action === 'sync/file/get')
        return this.handleGet(stream, data)

      await this.writePacket(stream, {
        ok: false,
        error: `Unknown session action: ${action}`,
      })
    } catch (err) {
      this.events.emit(
        'error',
        err,
        this,
      )
      try {
        await this.writePacket(stream, {
          ok: false,
          error: err.message,
        })
      } catch (writeErr) {}
    }
  }
  async handlePut(stream, data = {}) {
    const file = data.file || {}
    const opts = {
      dir: data.dir || '.',
    }
    const size = await this.receiveChunks(
      stream,
      file.path,
      file,
      opts,
    )
    const reply = {
      ok: true,
      path: file.path,
      size,
      mtimeMs: file.mtimeMs || 0,
      hash: file.hash || '',
      session: true,
    }
    await this.writePacket(stream, reply)
    this.events.emit(
      'put',
      reply,
      this,
    )
    return reply
  }
  async handleGet(stream, data = {}) {
    const fs = this.requireFileSystem()
    const path = data.path
    const opts = {
      dir: data.dir || '.',
    }
    const stat = await fs.stat(path, opts)
    if (!stat) {
      await this.writePacket(stream, {
        ok: false,
        error: `Missing file: ${path}`,
      })
      return null
    }

    const file = {
      path,
      size: stat.size,
      mtimeMs: stat.mtimeMs || 0,
      hash: stat.hash || '',
    }
    await this.writePacket(stream, {
      ok: true,
      file,
    })
    const size = await this.sendChunks(
      stream,
      path,
      opts,
    )
    const out = {
      ...file,
      size,
      session: true,
    }
    this.events.emit(
      'get',
      out,
      this,
    )
    return out
  }
}

module.exports = SessionFileTransfer
