// lib/nkn/native/response-table.js

const {
  bytesToHex,
  toBytes,
} = require('../../bytes')

function responseKey(value) {
  const bytes = toBytes(value)
  if (!bytes.length)
    throw new Error('NKN response id is required')
  return bytesToHex(bytes)
}

class NknNativeResponseTable {
  constructor() {
    this.entries = new Map()
  }

  wait(messageId, timeoutMs = 0, opts = {}) {
    const key = responseKey(messageId)
    if (this.entries.has(key))
      throw new Error(`NKN response id already pending: ${key}`)

    let timer = null
    const promise = new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: null,
        source: opts.source || null,
        encrypted: opts.encrypted === true,
      }

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.entries.get(key) !== entry)
            return
          this.entries.delete(key)
          const err = new Error(
            `NKN response timeout after ${timeoutMs}ms`,
          )
          err.code = 'response_timeout'
          reject(err)
        }, timeoutMs)
        entry.timer = timer
      }

      this.entries.set(key, entry)
    })

    return promise
  }

  resolve(messageId, value, opts = {}) {
    const key = responseKey(messageId)
    const entry = this.entries.get(key)
    if (!entry)
      return false
    if (entry.source && entry.source !== opts.source)
      return false
    if (entry.encrypted && opts.encrypted !== true)
      return false
    this.entries.delete(key)
    if (entry.timer)
      clearTimeout(entry.timer)
    entry.resolve(value)
    return true
  }

  reject(messageId, error) {
    const key = responseKey(messageId)
    const entry = this.entries.get(key)
    if (!entry)
      return false
    this.entries.delete(key)
    if (entry.timer)
      clearTimeout(entry.timer)
    entry.reject(error)
    return true
  }

  clear(error = new Error('NKN client closed')) {
    const entries = [...this.entries.values()]
    this.entries.clear()
    for (const entry of entries) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    return entries.length
  }

  status() {
    return {
      pending: this.entries.size,
    }
  }
}

module.exports = {
  responseKey,
  NknNativeResponseTable,
}
