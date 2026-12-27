// test/helpers/nkn-official-corpus.js

const fs = require('fs')
const path = require('path')

function hex(bytes) {
  return Buffer.from(bytes || []).toString('hex')
}

function keyMaterial(offset) {
  return Buffer.from(
    Array.from(
      { length: 32 },
      (_, index) => offset + index,
    ),
  ).toString('hex')
}

function findPackage(entry) {
  let current = path.dirname(entry)

  while (current !== path.dirname(current)) {
    const candidate = path.join(
      current,
      'package.json',
    )

    if (fs.existsSync(candidate)) {
      const pkg = JSON.parse(
        fs.readFileSync(candidate, 'utf8'),
      )

      if (pkg.name === 'nkn-sdk')
        return pkg
    }

    current = path.dirname(current)
  }

  throw new Error(
    'Unable to locate installed nkn-sdk package.json',
  )
}

async function captureOfficialCorpus() {
  const sdk = require('nkn-sdk')
  const nkn = sdk.default || sdk
  const message = require('nkn-sdk/client/message')
  const multi = require('nkn-sdk/multiclient/util')
  const transaction = require(
    'nkn-sdk/wallet/transaction',
  )
  const pkg = findPackage(
    require.resolve('nkn-sdk'),
  )

  nkn.setDisableWASM(true)

  const materialA = keyMaterial(0)
  const materialB = keyMaterial(32)
  const keyA = new nkn.Key(materialA, {
    worker: false,
  })
  const keyB = new nkn.Key(materialB, {
    worker: false,
  })
  const messageId = Buffer.from(
    '0102030405060708',
    'hex',
  )
  const binary = Buffer.from(
    '000102ff',
    'hex',
  )
  const binaryPayload =
    message.newBinaryPayload(
      binary,
      null,
      messageId,
    )
  const textPayload =
    message.newTextPayload(
      'hello nkn',
      null,
      messageId,
    )
  const ackPayload =
    message.newAckPayload(messageId)
  const envelope = message.newMessage(
    binaryPayload.serializeBinary(),
    false,
  )
  const signDigest =
    nkn.hash.sha256Hex(
      Buffer.from(
        'newk-native-corpus',
        'utf8',
      ).toString('hex'),
    )
  const signature =
    await keyA.sign(signDigest)
  const nonce = Buffer.from(
    Array.from(
      { length: 24 },
      (_, index) => 64 + index,
    ),
  )
  const plaintext = Buffer.from(
    '00010203040506070809',
    'hex',
  )
  const encrypted = await keyA.encrypt(
    plaintext,
    keyB.publicKey,
    {
      nonce,
    },
  )
  const decrypted = await keyB.decrypt(
    encrypted.message,
    encrypted.nonce,
    keyA.publicKey,
  )
  const subscriber = keyA.publicKey
  const subscribe =
    transaction.newSubscribePayload(
      subscriber,
      'alice',
      'newk-native-corpus',
      1000,
      'role=test',
    )
  const unsubscribe =
    transaction.newUnsubscribePayload(
      subscriber,
      'alice',
      'newk-native-corpus',
    )
  const srcAddr =
    'alice.' + keyA.publicKey
  const destAddr =
    'bob.' + keyB.publicKey
  const sigChain =
    new nkn.pb.sigchain.SigChain()
  const elem =
    new nkn.pb.sigchain.SigChainElem()

  sigChain.setNonce(0x01020304)
  sigChain.setDataSize(
    binaryPayload.serializeBinary().length,
  )
  sigChain.setBlockHash(
    Buffer.from('11'.repeat(32), 'hex'),
  )
  sigChain.setSrcId(
    Buffer.from(
      message.addrToID(srcAddr),
      'hex',
    ),
  )
  sigChain.setSrcPubkey(
    Buffer.from(keyA.publicKey, 'hex'),
  )
  sigChain.setDestId(
    Buffer.from(
      message.addrToID(destAddr),
      'hex',
    ),
  )
  sigChain.setDestPubkey(
    Buffer.from(keyB.publicKey, 'hex'),
  )
  elem.setNextPubkey(
    Buffer.from('22'.repeat(32), 'hex'),
  )

  const sigMetadata =
    message.serializeSigChainMetadata(
      sigChain,
    )
  const sigElem =
    message.serializeSigChainElem(elem)
  const sigDigestOne =
    nkn.hash.sha256Hex(sigMetadata)
  const sigDigestTwo =
    nkn.hash.sha256Hex(
      sigDigestOne + sigElem,
    )
  const sigSignature =
    await keyA.sign(sigDigestTwo)
  const baseAddr = srcAddr
  const prefixed =
    multi.addIdentifier(baseAddr, 0)
  const removed =
    multi.removeIdentifier(prefixed)

  return {
    sdk: {
      version: pkg.version,
      directDependencies:
        Object.keys(pkg.dependencies || {})
          .sort(),
    },
    constants: {
      messageIdSize:
        message.messageIdSize,
      maxClientMessageSize:
        message.maxClientMessageSize,
    },
    crypto: {
      publicKeyA: keyA.publicKey,
      publicKeyB: keyB.publicKey,
      signDigest,
      signature,
      nonce: hex(encrypted.nonce),
      plaintext: hex(plaintext),
      ciphertext: hex(encrypted.message),
      decrypted: hex(decrypted),
    },
    protobuf: {
      binaryPayload:
        hex(binaryPayload.serializeBinary()),
      textPayload:
        hex(textPayload.serializeBinary()),
      ackPayload:
        hex(ackPayload.serializeBinary()),
      unencryptedMessage:
        hex(envelope.serializeBinary()),
      subscribePayload:
        hex(subscribe.serializeBinary()),
      unsubscribePayload:
        hex(unsubscribe.serializeBinary()),
    },
    sigchain: {
      metadata: sigMetadata,
      elem: sigElem,
      digestOne: sigDigestOne,
      digestTwo: sigDigestTwo,
      signature: sigSignature,
    },
    multiclient: {
      baseAddr,
      prefixed,
      removed,
    },
  }
}

module.exports = {
  captureOfficialCorpus,
}
