// lib/fs/node-filesystem.js

const fs = require('fs')
const path = require('path')
const { joinPath, normalizePath, toBytes } = require('./filesystem')

const fsp = fs.promises

class NodeFileSystem {
  constructor(opts = {}) {
    this.root = path.resolve(opts.root || process.cwd())
  }
  resolve(value = '') {
    const rel = normalizePath(value)
    const abs = path.resolve(this.root, rel)
    const check = path.relative(this.root, abs)

    if (check.startsWith('..') || path.isAbsolute(check))
      throw new Error(`Path escapes filesystem root: ${value}`)

    return abs
  }
  async manifest() {
    const out = []
    await this.walk('', out)
    return out
  }
  async walk(dir = '', out = []) {
    let items

    try {
      items = await fsp.readdir(this.resolve(dir), { withFileTypes: true })
    } catch (err) {
      if (err && err.code === 'ENOENT')
        return out
      throw err
    }

    for (const item of items) {
      const rel = joinPath(dir, item.name)
      if (item.isDirectory()) {
        await this.walk(rel, out)
        continue
      }
      if (!item.isFile())
        continue
      out.push(await this.stat(rel))
    }

    return out
  }
  async stat(value) {
    try {
      const stat = await fsp.stat(this.resolve(value))
      return {
        path: normalizePath(value),
        type: stat.isDirectory() ? 'dir' : 'file',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
    } catch (err) {
      if (err && err.code === 'ENOENT')
        return null
      throw err
    }
  }
  async read(value) {
    return toBytes(await fsp.readFile(this.resolve(value)))
  }
  async write(value, data, opts = {}) {
    const abs = this.resolve(value)
    const bytes = toBytes(data)
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    await fsp.mkdir(path.dirname(abs), { recursive: true })
    await fsp.writeFile(abs, buf)
    if (opts.mtimeMs) {
      const time = new Date(opts.mtimeMs)
      await fsp.utimes(abs, time, time)
    }
    return true
  }
  async delete(value) {
    await fsp.rm(this.resolve(value), { recursive: true, force: true })
    return true
  }
  async createReader(value, opts = {}) {
    const stream = fs.createReadStream(
      this.resolve(value),
      {
        highWaterMark:
          opts.chunkSize || 64 * 1024,
      },
    )

    return (async function* () {
      for await (const chunk of stream) {
        yield toBytes(chunk)
      }
    })()
  }
  async createWriter(value, opts = {}) {
    const abs = this.resolve(value)
    await fsp.mkdir(path.dirname(abs), { recursive: true })
    const handle = await fsp.open(abs, 'w')
    let position = 0
    let closed = false

    return {
      write: async data => {
        if (closed)
          throw new Error('Filesystem writer is closed')
        const bytes = toBytes(data)
        const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        await handle.write(buf, 0, buf.length, position)
        position += buf.length
      },
      close: async () => {
        if (closed)
          return
        closed = true
        await handle.close()
        if (opts.mtimeMs) {
          const time = new Date(opts.mtimeMs)
          await fsp.utimes(abs, time, time)
        }
      },
      abort: async () => {
        if (!closed) {
          closed = true
          await handle.close()
        }
        await fsp.rm(abs, { force: true })
      },
    }
  }
}

module.exports = NodeFileSystem
