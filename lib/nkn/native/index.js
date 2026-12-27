// lib/nkn/native/index.js

const constants =
  require('./protocol/constants')
const protobuf =
  require('./protocol/protobuf')
const payload =
  require('./protocol/payload')
const clientMessage =
  require('./protocol/client-message')
const transactionPayload =
  require('./protocol/transaction-payload')
const sigchain =
  require('./protocol/sigchain')
const crypto =
  require('./crypto/key')

module.exports = {
  ...constants,
  ...protobuf,
  ...payload,
  ...clientMessage,
  ...transactionPayload,
  ...sigchain,
  ...crypto,
}
