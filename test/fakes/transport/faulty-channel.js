// test/fakes/transport/faulty-channel.js
// Wraps any byte channel to inject faults on delivery: drop, duplicate, or
// delay frames. Used to prove the ChannelTransport's retry/dedupe/timeout under
// adverse conditions. `plan` is a per-call array of behaviors consumed in order
// (default 'pass'); behaviors: 'pass' | 'drop' | 'dupe' | { delay: ms }.
class FaultyChannel {
  constructor(channel, opts = {}) {
    this.channel = channel
    this.plan = (opts.plan || []).slice()
    this.onFrame = null
  }
  getSelfAddr() { return this.channel.getSelfAddr ? this.channel.getSelfAddr() : this.channel.addr }
  async start() {
    this.channel.onFrame = (bytes, from) => { if (this.onFrame) this.onFrame(bytes, from) }
    return this.channel.start()
  }
  async stop() { return this.channel.stop() }
  _next() { return this.plan.length ? this.plan.shift() : 'pass' }
  async deliver(to, bytes) {
    const behavior = this._next()
    if (behavior === 'drop') return true // silently swallow
    if (behavior === 'dupe') {
      await this.channel.deliver(to, bytes)
      return this.channel.deliver(to, bytes)
    }
    if (behavior && behavior.delay) {
      await new Promise(r => setTimeout(r, behavior.delay))
      return this.channel.deliver(to, bytes)
    }
    return this.channel.deliver(to, bytes)
  }
}

module.exports = FaultyChannel
