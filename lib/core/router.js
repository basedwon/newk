// lib/core/router.js
const { _, Events, normalizeAction } = require('../utils')
const { isBytes } = require('../bytes')

class Router {
  constructor(opts = {}) {
    this.opts = opts
    this.events = opts.events || new Events(opts)
    this.routes = {}
    this.encoder = opts.encoder || null
    this.validator = opts.validator || null
  }
  normalize(action) {
    return normalizeAction(action)
  }
  route(action, fn, schema = null) {
    if (_.isObject(fn) && !_.isFunction(fn)) {
      schema = fn.schema || null
      fn = fn.fn || fn.handler
    }
    action = this.normalize(action)
    const route = { action, fn, schema }
    this.routes[action] = route
    return () => {
      if (this.routes[action] === route)
        this.unroute(action)
    }
  }
  unroute(action) {
    delete this.routes[this.normalize(action)]
    return this
  }
  on(name, fn) {
    this.events.on(name, fn)
    return this
  }
  off(name, fn) {
    this.events.off(name, fn)
    return this
  }
  get(action) {
    return this.routes[this.normalize(action)] || null
  }
  has(action) {
    return !!this.get(action)
  }
  encode(action, data, opts = {}) {
    action = this.normalize(action)
    const route = this.get(action)
    const body = {
      action,
      data,
      meta: _.isObject(opts.meta) ? opts.meta : {},
    }
    this.validateEnvelope(body)
    if (route && route.schema) this.validateData(body.data, route.schema, body)
    return this.encoder ? this.encoder.encode(body) : body
  }
  decode(payload) {
    const body = this.encoder ? this.encoder.decode(payload) : payload
    this.validateEnvelope(body)
    return body
  }
  validateEnvelope(body) {
    if (!_.isObject(body))
      throw new Error('Invalid message envelope')
    if (!body.action || !_.isString(body.action))
      throw new Error('Invalid message action')
    return body
  }
  validateData(data, schema, body = null) {
    if (!schema) return true
    if (_.isFunction(schema)) {
      const out = schema(data, body, this)
      if (out === false) throw new Error('Schema validation failed')
      if (_.isString(out)) throw new Error(out)
      return true
    }
    if (_.isFunction(schema.validate)) {
      const out = schema.validate(data, body, this)
      if (out === false) throw new Error('Schema validation failed')
      if (_.isString(out)) throw new Error(out)
      return true
    }
    if (this.validator)
      return this.validator(data, schema, body, this)
    if (!_.isObject(schema)) return true
    for (const key of Object.keys(schema)) {
      const rule = schema[key]
      const value = data ? data[key] : undefined
      this.validateField(key, value, rule, data, body)
    }
    return true
  }
  validateField(key, value, rule, data, body) {
    if (_.isString(rule)) {
      if (rule.endsWith('?')) {
        if (value == null) return true
        rule = rule.slice(0, -1)
      } else if (value == null) {
        throw new Error(`Missing required field: ${key}`)
      }
      if (!this.checkType(value, rule))
        throw new Error(`Invalid field type for ${key}: expected ${rule}`)
      return true
    }
    if (_.isFunction(rule)) {
      const out = rule(value, data, body, this)
      if (out === false) throw new Error(`Schema validation failed for ${key}`)
      if (_.isString(out)) throw new Error(out)
      return true
    }
    if (_.isObject(rule)) {
      if (rule.required && value == null)
        throw new Error(`Missing required field: ${key}`)
      if (value == null) return true
      if (rule.type && !this.checkType(value, rule.type))
        throw new Error(`Invalid field type for ${key}: expected ${rule.type}`)
      if (_.isFunction(rule.validate)) {
        const out = rule.validate(value, data, body, this)
        if (out === false) throw new Error(`Schema validation failed for ${key}`)
        if (_.isString(out)) throw new Error(out)
      }
      return true
    }
    return true
  }
  checkType(value, type) {
    if (type === 'array') return _.isArray(value)
    if (type === 'object') return _.isObject(value) && !_.isArray(value)
    if (type === 'null') return value == null
    if (type === 'buffer' || type === 'bytes') return isBytes(value)
    return typeof value === type
  }
  async handleMessage(msg, ctx = {}) {
    const body = this.decode(msg && msg.payload != null ? msg.payload : msg)
    const route = this.get(body.action)
    this.events.emit('message', body, msg, ctx)
    if (!route || !_.isFunction(route.fn))
      throw new Error(`No route for ${body.action}`)
    if (route.schema) this.validateData(body.data, route.schema, body)
    const result = await route.fn(body.data, msg, ctx)
    this.events.emit('route', body.action, body.data, result, msg, ctx)
    return result
  }
}

module.exports = Router
