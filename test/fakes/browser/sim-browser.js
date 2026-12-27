// test/fakes/browser/sim-browser.js
class SimStorage {
  constructor() {
    this.map = new Map()
  }
  getItem(key) { return this.map.get(key) || null }
  setItem(key, value) { this.map.set(key, value) }
  removeItem(key) { this.map.delete(key) }
}

class SimBroadcastChannel {
  constructor(world, name) {
    this.world = world
    this.name = name
    this.handlers = new Set()
  }
  subscribe(fn) {
    this.handlers.add(fn)
    return () => this.handlers.delete(fn)
  }
  post(message) {
    this.world.post(this.name, message)
  }
  deliver(message) {
    for (const fn of this.handlers) fn(message)
  }
}

class SimBrowserWorld {
  constructor() {
    this.storage = new SimStorage()
    this.channels = new Map()
  }
  channel(name) {
    if (!this.channels.has(name)) this.channels.set(name, [])
    const channel = new SimBroadcastChannel(this, name)
    this.channels.get(name).push(channel)
    return channel
  }
  post(name, message) {
    const channels = this.channels.get(name) || []
    for (const channel of channels) channel.deliver(message)
  }
}

class SimTab {
  constructor(opts = {}) {
    this.world = opts.world
    this.channel = this.world.channel(opts.name || 'newk:test')
  }
}

module.exports = {
  SimBrowserWorld,
  SimBroadcastChannel,
  SimStorage,
  SimTab,
}
