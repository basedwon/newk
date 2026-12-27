// lib/nkn/node-memory.js
class NknNodeMemory {
  constructor(opts = {}) {
    this.rpcAddr = opts.rpcAddr || null
    this.wsAddr = opts.wsAddr || null
    this.addr = opts.addr || null
    this.clientID = opts.clientID || null
    this.updatedAt = opts.updatedAt || Date.now()
  }
  static from(value) {
    if (!value || !value.rpcAddr) return null
    return new this(value)
  }
  score(now = Date.now()) {
    return now - this.updatedAt
  }
  toJSON() {
    return {
      rpcAddr: this.rpcAddr,
      wsAddr: this.wsAddr,
      addr: this.addr,
      clientID: this.clientID,
      updatedAt: this.updatedAt,
    }
  }
  static merge(list = []) {
    const map = new Map()
    for (const item of list) {
      const node = this.from(item)
      if (!node) continue
      const prev = map.get(node.rpcAddr)
      if (!prev || prev.updatedAt < node.updatedAt)
        map.set(node.rpcAddr, node)
    }
    return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  }
}

module.exports = NknNodeMemory
