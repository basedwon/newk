// lib/nkn/native/events.js

class NknNativeEvents {
  constructor() {
    this.listeners = new Map()
  }

  on(name, fn) {
    if (typeof fn !== 'function')
      throw new TypeError('NKN native listener must be a function')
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

  once(name, fn) {
    const wrapped = (...args) => {
      this.off(name, wrapped)
      fn(...args)
    }
    return this.on(name, wrapped)
  }

  emit(name, ...args) {
    const listeners = this.listeners.get(name)
    if (!listeners)
      return false
    for (const fn of [...listeners])
      fn(...args)
    return listeners.size > 0
  }

  listenerCount(name) {
    const listeners = this.listeners.get(name)
    return listeners ? listeners.size : 0
  }

  removeAllListeners(name) {
    if (name == null)
      this.listeners.clear()
    else
      this.listeners.delete(name)
    return this
  }
}

module.exports = NknNativeEvents
