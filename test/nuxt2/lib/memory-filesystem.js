// test/nuxt2/lib/memory-filesystem.js

function bytes(value) {
  if (value instanceof Uint8Array)
    return Uint8Array.from(value)
  return new TextEncoder().encode(
    String(value),
  )
}

class MemoryFileSystem {
  constructor() {
    this.data = new Map()
    this.meta = new Map()
  }
  async manifest() {
    return Array.from(this.meta.entries())
      .map(([path, meta]) => ({
        ...meta,
        path,
      }))
  }
  async getMeta(path) {
    return this.meta.get(path) || null
  }
  async read(path) {
    const value = this.data.get(path)
    if (!value)
      throw new Error(
        `Missing fixture file: ${path}`,
      )
    return Uint8Array.from(value)
  }
  async write(path, value, opts = {}) {
    const data = bytes(value)
    this.data.set(
      path,
      data,
    )
    this.meta.set(path, {
      type: 'file',
      size: data.byteLength,
      mtimeMs:
        opts.mtimeMs || Date.now(),
      hash: opts.hash || '',
    })
    return true
  }
  async createWriter(path, opts = {}) {
    const chunks = []
    return {
      write: async value => {
        chunks.push(
          bytes(value),
        )
      },
      close: async () => {
        const size = chunks.reduce(
          (sum, chunk) => {
            return sum + chunk.byteLength
          },
          0,
        )
        const data = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          data.set(chunk, offset)
          offset += chunk.byteLength
        }
        await this.write(
          path,
          data,
          opts,
        )
      },
      abort: async () => {
        chunks.length = 0
      },
    }
  }
}

module.exports = MemoryFileSystem
