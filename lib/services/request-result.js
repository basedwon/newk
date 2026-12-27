// lib/services/request-result.js

const {
  isTransportResult,
  unwrap,
} = require('../transport/result')

async function request(
  newk,
  peer,
  action,
  data,
  opts = {},
) {
  return unwrap(
    await newk.send(
      peer,
      action,
      data,
      opts,
    ),
  )
}

module.exports = {
  isTransportResult,
  request,
  unwrap,
}
