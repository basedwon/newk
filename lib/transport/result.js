// lib/transport/result.js

function isTransportResult(value) {
  return !!value &&
    typeof value === 'object' &&
    typeof value.ok === 'boolean' &&
    !!value.meta &&
    typeof value.meta === 'object' &&
    typeof value.meta.msgId === 'string'
}

function resultError(value) {
  const cause = value && value.error

  if (cause instanceof Error) {
    if (!cause.code && value.code)
      cause.code = value.code
    return cause
  }

  const message =
    cause &&
    typeof cause.message === 'string'
      ? cause.message
      : value && value.code
        ? `Newk transport request failed: ${value.code}`
        : 'Newk transport request failed'
  const err = new Error(message)

  if (value && value.code)
    err.code = value.code
  return err
}

function unwrap(value) {
  if (!isTransportResult(value))
    return value
  if (value.ok)
    return value.data
  throw resultError(value)
}

module.exports = {
  isTransportResult,
  resultError,
  unwrap,
}
