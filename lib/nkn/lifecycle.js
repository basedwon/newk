// lib/nkn/lifecycle.js

function lifecycleError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function stoppedError() {
  return lifecycleError('nkn_stopped', 'NKN transport is stopped')
}

function onAbort(signal, cancel) {
  const abort = () => cancel(signal.reason || stoppedError())
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted)
    abort()
  return () => signal.removeEventListener('abort', abort)
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      dispose()
      resolve()
    }, ms)
    const dispose = onAbort(signal, err => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

module.exports = { lifecycleError, stoppedError, onAbort, delay }
