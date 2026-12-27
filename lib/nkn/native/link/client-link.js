// lib/nkn/native/link/client-link.js

class NknClientLink {
  constructor(opts = {}) {
    this.kind = opts.kind || 'link'
    this.state = 'idle'
    this.listeners = new Map()
  }

  on(name, fn) {
    if (typeof fn !== 'function')
      throw new TypeError('Link listener must be a function')
    if (!this.listeners.has(name))
      this.listeners.set(name, new Set())
    this.listeners.get(name).add(fn)
    return this
  }

  off(name, fn) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return this
    listeners.delete(fn)
    if (!listeners.size)
      this.listeners.delete(name)
    return this
  }

  emit(name, ...args) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return this
    for (const fn of [...listeners])
      fn(...args)
    return this
  }

  transition(state, data = {}) {
    this.state = state
    this.emit('state', {
      kind: this.kind,
      state,
      ...data,
    })
    return this
  }

  isOpen() {
    return this.state === 'open'
  }

  assertOpen() {
    if (!this.isOpen())
      throw new Error(`NKN ${this.kind} link is not open`)
  }

  status() {
    return {
      kind: this.kind,
      state: this.state,
      open: this.isOpen(),
    }
  }
}

module.exports = NknClientLink
