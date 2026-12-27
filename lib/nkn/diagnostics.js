// lib/nkn/diagnostics.js

const { _ } = require('../utils')

class NknDiagnostics {
  constructor(opts = {}) {
    this.events = opts.events || null
    this.logger = opts.logger || null
    this.debug = opts.debug || false
  }
  enabled(name) {
    if (this.debug === true)
      return true
    if (_.isFunction(this.debug))
      return !!this.debug(name)
    if (_.isArray(this.debug))
      return this.debug.includes(name)
    if (_.isString(this.debug))
      return this.debug === '*' || this.debug === name
    if (_.isObject(this.debug))
      return !!(this.debug[name] || this.debug.nkn)
    return false
  }
  write(record) {
    if (!this.logger)
      return
    const fn = _.isFunction(this.logger.debug)
      ? this.logger.debug
      : this.logger.log
    if (_.isFunction(fn))
      fn.call(this.logger, record)
  }
  emit(name, data = {}) {
    const record = {
      scope: 'nkn',
      name,
      at: Date.now(),
      ...data,
    }

    if (this.events &&
        _.isFunction(this.events.emit)) {
      this.events.emit(
        'diagnostic',
        record,
      )
    }

    if (this.enabled(name))
      this.write(record)

    return record
  }
}

module.exports = NknDiagnostics
