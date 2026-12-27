// test/fakes/fs/memory-fs.js

const {
  concatBytes,
  normalizePath,
  toBytes,
} = require('../../../lib/fs/filesystem')

class MemoryFileSystem {
  constructor() {
    this.data = new Map()
    this.meta = new Map()
  }
  async getMeta(path) {
    return this.meta.get(normalizePath(path)) || null
  }
  async manifest() {
    return Array.from(this.meta.entries())
      .filter(([, meta]) => meta.type === 'file')
      .map(([path, meta]) => ({
        ...meta,
        path,
      }))
  }
  async read(path) {
    path = normalizePath(path)
    if (!this.data.has(path))
      throw new Error(`Missing virtual file: ${path}`)
    return Uint8Array.from(this.data.get(path))
  }
  async write(path, value, opts = {}) {
    path = normalizePath(path)
    const bytes = Uint8Array.from(toBytes(value))
    const old = this.meta.get(path) || {}
    const mtimeMs = Number(
      opts.mtimeMs || opts.mtime || opts.modified || Date.now(),
    )
    this.data.set(path, bytes)
    this.meta.set(path, {
      ...old,
      type: 'file',
      size: bytes.byteLength,
      mtimeMs,
      hash: opts.hash || old.hash || '',
    })
    return true
  }
  async delete(path) {
    path = normalizePath(path)
    const existed = this.data.delete(path)
    this.meta.delete(path)
    return existed
  }
  async createWriter(path, opts = {}) {
    const chunks = []
    let closed = false
    return {
      write: async value => {
        if (closed)
          throw new Error('Virtual writer is closed')
        chunks.push(Uint8Array.from(toBytes(value)))
      },
      close: async () => {
        if (closed)
          return
        closed = true
        await this.write(path, concatBytes(chunks), opts)
      },
      abort: async () => {
        closed = true
        chunks.length = 0
      },
    }
  }
}

module.exports = MemoryFileSystem
