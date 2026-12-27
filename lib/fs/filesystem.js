// lib/fs/filesystem.js

function normalizePath(value = '') {
  const parts = String(value || '')
    .replace(/\\/g, '/')
    .split('/')
  const out = []

  for (const part of parts) {
    if (!part || part === '.')
      continue
    if (part === '..')
      throw new Error(`Unsafe filesystem path: ${value}`)
    out.push(part)
  }

  return out.join('/')
}

function joinPath(...values) {
  const out = []

  for (const value of values) {
    const part = normalizePath(value)
    if (part)
      out.push(part)
  }

  return out.join('/')
}

function dirname(value = '') {
  const parts = normalizePath(value).split('/').filter(Boolean)
  parts.pop()
  return parts.join('/')
}

const {
  isBytes,
  toBytes,
  concatBytes,
} = require('../bytes')

function mtimeValue(meta = {}) {
  for (const value of [meta.mtimeMs, meta.mtime, meta.modified]) {
    const number = Number(value)
    if (Number.isFinite(number))
      return number
  }

  if (meta.modifiedAt) {
    const parsed = Date.parse(meta.modifiedAt)
    if (Number.isFinite(parsed))
      return parsed
  }

  return 0
}

function normalizeMeta(path, meta = {}) {
  return {
    ...meta,
    path: normalizePath(path),
    type: meta.type || meta.kind || 'file',
    size: Number(meta.size || 0),
    mtimeMs: mtimeValue(meta),
  }
}

function manifestEntries(value) {
  if (Array.isArray(value))
    return value
  if (!value || typeof value !== 'object')
    return []

  return Object.entries(value).map(([path, meta]) => ({
    ...(meta || {}),
    path,
  }))
}

class FileSystem {
  constructor(opts = {}) {
    this.provider = opts.provider || opts.fs || null
    this.root = normalizePath(opts.root || '')
  }
  setProvider(provider) {
    this.provider = provider || null
    return this
  }
  requireMethod(name) {
    if (!this.provider || typeof this.provider[name] !== 'function')
      throw new Error(`Filesystem provider requires ${name}()`)
    return this.provider[name].bind(this.provider)
  }
  resolve(path = '', dir = '') {
    return joinPath(this.root, dir, path)
  }
  relative(path, dir = '') {
    const full = normalizePath(path)
    const base = this.resolve('', dir)

    if (!base)
      return full
    if (full === base)
      return ''
    if (!full.startsWith(`${base}/`))
      return null

    return full.slice(base.length + 1)
  }
  async manifest(dir = '.', opts = {}) {
    const read = this.requireMethod('manifest')
    const raw = await read(opts)
    const out = {}

    for (const item of manifestEntries(raw)) {
      if (!item || !item.path)
        continue

      const rel = this.relative(item.path, dir)
      if (!rel)
        continue

      out[rel] = normalizeMeta(rel, item)
    }

    return out
  }
  async stat(path, opts = {}) {
    const full = this.resolve(path, opts.dir || '')
    let meta = null

    if (this.provider && typeof this.provider.stat === 'function')
      meta = await this.provider.stat(full, opts)
    else if (this.provider && typeof this.provider.getMeta === 'function')
      meta = await this.provider.getMeta(full, opts)

    if (meta)
      return normalizeMeta(normalizePath(path), meta)

    const dir = dirname(path)
    const name = normalizePath(path).slice(dir ? dir.length + 1 : 0)
    const files = await this.manifest(dir || '.', opts)
    return files[name] || null
  }
  async read(path, opts = {}) {
    const full = this.resolve(path, opts.dir || '')
    let value

    if (this.provider && typeof this.provider.read === 'function')
      value = await this.provider.read(full, opts)
    else if (this.provider && typeof this.provider.readFile === 'function')
      value = await this.provider.readFile(full, opts)
    else
      throw new Error('Filesystem provider requires read()')

    return toBytes(value)
  }
  async write(path, value, opts = {}) {
    const full = this.resolve(path, opts.dir || '')
    const bytes = toBytes(value)

    if (this.provider && typeof this.provider.write === 'function') {
      await this.provider.write(full, bytes, opts)
      return normalizeMeta(path, { ...opts, size: bytes.byteLength })
    }

    if (this.provider && typeof this.provider.createWriter === 'function') {
      const writer = await this.provider.createWriter(full, opts)
      try {
        await writer.write(bytes)
        await writer.close()
      } catch (err) {
        if (writer && typeof writer.abort === 'function')
          await writer.abort()
        throw err
      }
      return normalizeMeta(path, { ...opts, size: bytes.byteLength })
    }

    if (this.provider && typeof this.provider.writeFile === 'function') {
      await this.provider.writeFile(full, bytes, opts)
      return normalizeMeta(path, { ...opts, size: bytes.byteLength })
    }

    throw new Error('Filesystem provider requires write() or createWriter()')
  }
  async delete(path, opts = {}) {
    const full = this.resolve(path, opts.dir || '')

    if (this.provider && typeof this.provider.delete === 'function')
      return this.provider.delete(full, opts)
    if (this.provider && typeof this.provider.rm === 'function')
      return this.provider.rm(full, opts)

    throw new Error('Filesystem provider requires delete()')
  }
  async createReader(path, opts = {}) {
    const full = this.resolve(path, opts.dir || '')
    const chunkSize = opts.chunkSize || 64 * 1024

    if (this.provider &&
        typeof this.provider.createReader === 'function') {
      return this.provider.createReader(full, opts)
    }

    if (this.provider &&
        typeof this.provider.readStream === 'function') {
      return this.provider.readStream(full, opts)
    }

    const bytes = await this.read(path, opts)
    return (async function* () {
      for (let offset = 0;
        offset < bytes.byteLength;
        offset += chunkSize) {
        yield bytes.subarray(
          offset,
          Math.min(
            offset + chunkSize,
            bytes.byteLength,
          ),
        )
      }
    })()
  }
  async createWriter(path, opts = {}) {
    const full = this.resolve(path, opts.dir || '')

    if (this.provider && typeof this.provider.createWriter === 'function')
      return this.provider.createWriter(full, opts)

    const chunks = []
    let closed = false

    return {
      write: async value => {
        if (closed)
          throw new Error('Filesystem writer is closed')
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

module.exports = FileSystem
module.exports.normalizePath = normalizePath
module.exports.joinPath = joinPath
module.exports.dirname = dirname
module.exports.isBytes = isBytes
module.exports.toBytes = toBytes
module.exports.concatBytes = concatBytes
module.exports.normalizeMeta = normalizeMeta
