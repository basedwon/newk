// lib/secure/persistent-ratchet.js

class PersistentRatchet {
  constructor(opts = {}) {
    if (!opts.ratchet)
      throw new Error('PersistentRatchet requires ratchet')
    if (!opts.stateStore)
      throw new Error(
        'PersistentRatchet requires stateStore',
      )

    this.hooks = opts.hooks || {}
    this.reopenRequired = false
    this.closed = false

    Object.defineProperty(this, '_ratchet', {
      value: opts.ratchet,
      enumerable: false,
      writable: true,
    })
    Object.defineProperty(this, '_stateStore', {
      value: opts.stateStore,
      enumerable: false,
      writable: false,
    })
  }
  static async create(opts = {}) {
    const ratchet = opts.ratchet
    const stateStore = opts.stateStore
    if (!ratchet || !stateStore) {
      throw new Error(
        'PersistentRatchet.create needs ratchet and stateStore',
      )
    }

    try {
      await stateStore.save(ratchet)
      return new this(opts)
    } catch (err) {
      ratchet.close()
      throw err
    }
  }
  static async open(opts = {}) {
    const stateStore = opts.stateStore
    if (!stateStore) {
      throw new Error(
        'PersistentRatchet.open needs stateStore',
      )
    }

    const ratchet = await stateStore.load(
      opts.sessionId,
      {
        generateKeyPair:
          opts.generateKeyPair,
      },
    )
    if (!ratchet)
      throw new Error('Ratchet state not found')

    return new this({
      ...opts,
      ratchet,
    })
  }
  assertReady() {
    if (this.closed)
      throw new Error('PersistentRatchet is closed')
    if (this.reopenRequired || !this._ratchet) {
      throw new Error(
        'Ratchet reopen required',
      )
    }
  }
  async callHook(name, context) {
    const hook = this.hooks &&
      this.hooks[name]
    if (typeof hook === 'function')
      await hook(context)
  }
  failClosed() {
    if (this._ratchet) {
      this._ratchet.close()
      this._ratchet = null
    }
    this.reopenRequired = true
  }
  async transition(kind, work) {
    this.assertReady()

    const candidate = this._ratchet.fork()
    let result
    let saveStarted = false

    try {
      result = work(candidate)

      const context = {
        kind,
        state: candidate.publicState(),
      }
      await this.callHook(
        'afterCandidate',
        context,
      )
      await this.callHook(
        'beforePersist',
        context,
      )

      saveStarted = true
      try {
        await this._stateStore.save(
          candidate,
        )
      } catch (cause) {
        this.failClosed()
        const err = new Error(
          'Ratchet persistence outcome uncertain; reopen required',
        )
        err.cause = cause
        throw err
      }

      try {
        await this.callHook(
          'afterPersist',
          context,
        )
      } catch (err) {
        this.failClosed()
        throw err
      }

      const previous = this._ratchet
      this._ratchet = candidate
      previous.close()
      return result
    } catch (err) {
      if (
        candidate &&
        candidate !== this._ratchet
      ) {
        candidate.close()
      }
      if (
        saveStarted &&
        this.reopenRequired
      ) {
        this._ratchet = null
      }
      throw err
    }
  }
  async encrypt(plaintext) {
    return this.transition(
      'send',
      ratchet => ratchet.encrypt(plaintext),
    )
  }
  async decrypt(message) {
    return this.transition(
      'receive',
      ratchet => ratchet.decrypt(message),
    )
  }
  publicState() {
    this.assertReady()
    return this._ratchet.publicState()
  }
  status() {
    return {
      open: !this.closed &&
        !this.reopenRequired &&
        !!this._ratchet,
      reopenRequired: this.reopenRequired,
      closed: this.closed,
      state: (
        !this.closed &&
        !this.reopenRequired &&
        this._ratchet
      )
        ? this._ratchet.publicState()
        : null,
    }
  }
  close() {
    if (this.closed)
      return true
    if (this._ratchet)
      this._ratchet.close()
    this._ratchet = null
    this.closed = true
    return true
  }
}

module.exports = PersistentRatchet
