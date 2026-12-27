// test/unit/nkn/native-wire-crypto.test.js

const fs = require('fs')
const path = require('path')
const { expect } = require('chai')
const {
  bytesToHex,
  hexToBytes,
} = require('../../../lib/bytes')
const native =
  require('../../../lib/nkn/native')
const corpus =
  require('../../fixtures/nkn-native/corpus.json')

function material(offset) {
  return Uint8Array.from(
    Array.from(
      { length: 32 },
      (_, index) => offset + index,
    ),
  )
}

function hex(value) {
  return bytesToHex(value)
}

describe('native NKN wire + crypto', () => {
  it(
    'encodes protobuf varints at canonical boundaries',
    () => {
      for (const value of [
        0,
        1,
        127,
        128,
        255,
        16384,
        0xffffffff,
      ]) {
        const encoded =
          native.encodeVarint(value)
        const decoded =
          native.readVarint(encoded)
        expect(decoded.value)
          .to.equal(value)
        expect(decoded.offset)
          .to.equal(encoded.length)
      }
    },
  )

  it(
    'skips unknown protobuf fields without losing known data',
    () => {
      const writer =
        new native.ProtoWriter()
      writer.uint32(1, 7)
      writer.bytes(
        9,
        Uint8Array.of(1, 2, 3),
      )
      writer.string(2, 'known')

      const reader =
        new native.ProtoReader(
          writer.finish(),
        )
      const found = []
      while (!reader.done()) {
        const tag = reader.tag()
        if (tag.field === 1) {
          found.push(
            reader.uint32(),
          )
        } else if (tag.field === 2) {
          found.push(
            reader.string(),
          )
        } else {
          reader.skip(tag.wireType)
        }
      }

      expect(found).to.deep.equal([
        7,
        'known',
      ])
    },
  )

  it(
    'matches official binary text and ACK payload bytes',
    () => {
      const id =
        hexToBytes(
          '0102030405060708',
        )

      expect(
        hex(
          native.binaryPayload(
            hexToBytes('000102ff'),
            id,
          ),
        ),
      ).to.equal(
        corpus.vectors.protobuf
          .binaryPayload,
      )

      expect(
        hex(
          native.textPayload(
            'hello nkn',
            id,
          ),
        ),
      ).to.equal(
        corpus.vectors.protobuf
          .textPayload,
      )

      expect(
        hex(
          native.ackPayload(id),
        ),
      ).to.equal(
        corpus.vectors.protobuf
          .ackPayload,
      )
    },
  )

  it(
    'decodes official payload bytes',
    () => {
      const payload =
        native.decodePayload(
          hexToBytes(
            corpus.vectors.protobuf
              .textPayload,
          ),
        )

      expect(payload.type)
        .to.equal(
          native.PayloadType.TEXT,
        )
      expect(hex(payload.messageId))
        .to.equal(
          '0102030405060708',
        )
      expect(
        native.decodeTextData(
          payload.data,
        ),
      ).to.equal('hello nkn')
    },
  )

  it(
    'matches the official unencrypted message wrapper',
    () => {
      const bytes =
        native.encodeMessage({
          payload:
            hexToBytes(
              corpus.vectors.protobuf
                .binaryPayload,
            ),
          encrypted: false,
        })

      expect(hex(bytes))
        .to.equal(
          corpus.vectors.protobuf
            .unencryptedMessage,
        )

      const decoded =
        native.decodeMessage(bytes)
      expect(decoded.encrypted)
        .to.equal(false)
      expect(hex(decoded.payload))
        .to.equal(
          corpus.vectors.protobuf
            .binaryPayload,
        )
    },
  )

  it(
    'matches narrow subscribe and unsubscribe payload bytes',
    () => {
      const subscriber =
        hexToBytes(
          corpus.vectors.crypto
            .publicKeyA,
        )
      const opts = {
        subscriber,
        identifier: 'alice',
        topic: 'newk-native-corpus',
      }

      expect(
        hex(
          native.encodeSubscribePayload({
            ...opts,
            duration: 1000,
            meta: 'role=test',
          }),
        ),
      ).to.equal(
        corpus.vectors.protobuf
          .subscribePayload,
      )

      expect(
        hex(
          native.encodeUnsubscribePayload(
            opts,
          ),
        ),
      ).to.equal(
        corpus.vectors.protobuf
          .unsubscribePayload,
      )
    },
  )

  it(
    'derives the official Ed25519 public keys',
    () => {
      const keyA =
        new native.NknNativeKey(
          material(0),
        )
      const keyB =
        new native.NknNativeKey(
          material(32),
        )

      expect(keyA.publicKey)
        .to.equal(
          corpus.vectors.crypto
            .publicKeyA,
        )
      expect(keyB.publicKey)
        .to.equal(
          corpus.vectors.crypto
            .publicKeyB,
        )

      keyA.close()
      keyB.close()
    },
  )

  it(
    'matches the official detached signature exactly',
    () => {
      const key =
        new native.NknNativeKey(
          material(0),
        )
      const digest =
        hexToBytes(
          corpus.vectors.crypto
            .signDigest,
        )
      const signature =
        key.signDigest(digest)

      expect(signature)
        .to.equal(
          corpus.vectors.crypto
            .signature,
        )
      expect(
        key.verifyDigest(
          digest,
          signature,
        ),
      ).to.equal(true)

      const mutated =
        hexToBytes(signature)
      mutated[0] ^= 1
      expect(
        key.verifyDigest(
          digest,
          mutated,
        ),
      ).to.equal(false)

      key.close()
    },
  )

  it(
    'matches official fixed-nonce payload encryption exactly',
    () => {
      const keyA =
        new native.NknNativeKey(
          material(0),
        )
      const keyB =
        new native.NknNativeKey(
          material(32),
        )
      const encrypted =
        keyA.encrypt(
          hexToBytes(
            corpus.vectors.crypto
              .plaintext,
          ),
          keyB.publicKey,
          {
            nonce:
              hexToBytes(
                corpus.vectors.crypto
                  .nonce,
              ),
          },
        )

      expect(hex(encrypted.nonce))
        .to.equal(
          corpus.vectors.crypto
            .nonce,
        )
      expect(hex(encrypted.message))
        .to.equal(
          corpus.vectors.crypto
            .ciphertext,
        )

      const opened =
        keyB.decrypt(
          encrypted.message,
          encrypted.nonce,
          keyA.publicKey,
        )
      expect(hex(opened))
        .to.equal(
          corpus.vectors.crypto
            .plaintext,
        )

      keyA.close()
      keyB.close()
    },
  )

  it(
    'rejects ciphertext mutation without returning plaintext',
    () => {
      const keyA =
        new native.NknNativeKey(
          material(0),
        )
      const keyB =
        new native.NknNativeKey(
          material(32),
        )
      const encrypted =
        keyA.encrypt(
          Uint8Array.of(1, 2, 3),
          keyB.publicKey,
          {
            nonce:
              hexToBytes(
                corpus.vectors.crypto
                  .nonce,
              ),
          },
        )
      const mutated =
        Uint8Array.from(
          encrypted.message,
        )
      mutated[0] ^= 1

      expect(() => {
        keyB.decrypt(
          mutated,
          encrypted.nonce,
          keyA.publicKey,
        )
      }).to.throw(
        'NKN payload authentication failed',
      )

      keyA.close()
      keyB.close()
    },
  )

  it(
    'matches official sigchain metadata and element bytes',
    () => {
      const keyA =
        new native.NknNativeKey(
          material(0),
        )
      const keyB =
        new native.NknNativeKey(
          material(32),
        )
      const src =
        'alice.' + keyA.publicKey
      const dest =
        'bob.' + keyB.publicKey

      const metadata =
        native.serializeSigChainMetadata({
          nonce: 0x01020304,
          dataSize:
            hexToBytes(
              corpus.vectors.protobuf
                .binaryPayload,
            ).length,
          blockHash:
            hexToBytes(
              '11'.repeat(32),
            ),
          srcId:
            native.addrToId(src),
          srcPubkey:
            hexToBytes(keyA.publicKey),
          destId:
            native.addrToId(dest),
          destPubkey:
            native.addrToPubkey(dest),
        })
      const elem =
        native.serializeSigChainElem({
          nextPubkey:
            hexToBytes(
              '22'.repeat(32),
            ),
        })

      expect(hex(metadata))
        .to.equal(
          corpus.vectors.sigchain
            .metadata,
        )
      expect(hex(elem))
        .to.equal(
          corpus.vectors.sigchain
            .elem,
        )

      keyA.close()
      keyB.close()
    },
  )

  it(
    'matches both sigchain digests and signature',
    () => {
      const key =
        new native.NknNativeKey(
          material(0),
        )
      const signed =
        native.signSigChain(
          key,
          hexToBytes(
            corpus.vectors.sigchain
              .metadata,
          ),
          hexToBytes(
            corpus.vectors.sigchain
              .elem,
          ),
        )

      expect(signed.digestOneHex)
        .to.equal(
          corpus.vectors.sigchain
            .digestOne,
        )
      expect(signed.digestTwoHex)
        .to.equal(
          corpus.vectors.sigchain
            .digestTwo,
        )
      expect(signed.signature)
        .to.equal(
          corpus.vectors.sigchain
            .signature,
        )

      key.close()
    },
  )

  it(
    'round-trips client outbound inbound and receipt messages',
    () => {
      const outbound =
        native.encodeOutboundMessage({
          dests: ['alice', 'bob'],
          payloads: [
            Uint8Array.of(1),
            Uint8Array.of(2),
          ],
          maxHoldingSeconds: 5,
          nonce: 7,
          blockHash:
            Uint8Array.of(3, 4),
          signatures: [
            Uint8Array.of(5),
            Uint8Array.of(6),
          ],
        })
      const decodedOutbound =
        native.decodeOutboundMessage(
          outbound,
        )

      expect(decodedOutbound.dests)
        .to.deep.equal([
          'alice',
          'bob',
        ])
      expect(
        decodedOutbound.payloads
          .map(hex),
      ).to.deep.equal([
        '01',
        '02',
      ])

      const inbound =
        native.decodeInboundMessage(
          native.encodeInboundMessage({
            src: 'alice',
            payload:
              Uint8Array.of(7),
            previousRoutingProof:
              Uint8Array.of(8),
          }),
        )
      expect(inbound.src)
        .to.equal('alice')
      expect(hex(inbound.payload))
        .to.equal('07')

      const receipt =
        native.decodeReceipt(
          native.encodeReceipt({
            previousRoutingProof:
              Uint8Array.of(9),
            signature:
              Uint8Array.of(10),
          }),
        )
      expect(
        hex(
          receipt.previousRoutingProof,
        ),
      ).to.equal('09')
      expect(hex(receipt.signature))
        .to.equal('0a')
    },
  )

  it(
    'round-trips the client message envelope',
    () => {
      const encoded =
        native.encodeClientMessage({
          messageType:
            native.ClientMessageType
              .INBOUND_MESSAGE,
          message:
            Uint8Array.of(1, 2, 3),
          compressionType:
            native.CompressionType
              .COMPRESSION_ZLIB,
        })
      const decoded =
        native.decodeClientMessage(
          encoded,
        )

      expect(decoded.messageType)
        .to.equal(
          native.ClientMessageType
            .INBOUND_MESSAGE,
        )
      expect(hex(decoded.message))
        .to.equal('010203')
      expect(decoded.compressionType)
        .to.equal(
          native.CompressionType
            .COMPRESSION_ZLIB,
        )
    },
  )

  it(
    'fails closed on malformed key nonce and message limits',
    () => {
      expect(() => {
        return new native.NknNativeKey(
          new Uint8Array(31),
        )
      }).to.throw(
        'NKN seed must be 32 bytes',
      )

      const key =
        new native.NknNativeKey(
          material(0),
        )
      expect(() => {
        key.encrypt(
          Uint8Array.of(1),
          corpus.vectors.crypto
            .publicKeyB,
          {
            nonce:
              new Uint8Array(23),
          },
        )
      }).to.throw(
        'NKN nonce must be 24 bytes',
      )

      expect(() => {
        native.encodeClientMessage({
          message:
            new Uint8Array(
              native
                .MAX_CLIENT_MESSAGE_SIZE,
            ),
        })
      }).to.throw(
        'exceeds maximum size',
      )
      key.close()
    },
  )

  it(
    'wipes owned secret arrays and refuses secret work after close',
    () => {
      const key =
        new native.NknNativeKey(
          material(0),
        )
      key.close()

      expect(
        Array.from(
          key.signingSecret,
        ).every(value => value === 0),
      ).to.equal(true)
      expect(
        Array.from(
          key.curveSecret,
        ).every(value => value === 0),
      ).to.equal(true)
      expect(key.snapshot())
        .to.deep.equal({
          publicKey:
            corpus.vectors.crypto
              .publicKeyA,
          closed: true,
        })
      expect(() => {
        key.signDigest(
          corpus.vectors.crypto
            .signDigest,
        )
      }).to.throw('NKN key is closed')
    },
  )

  it(
    'keeps native production graph free of SDK and heavy crypto runtime',
    () => {
      const root = path.join(
        __dirname,
        '../../../lib/nkn/native',
      )
      const queue = [root]
      const source = []

      while (queue.length) {
        const current = queue.pop()
        for (
          const entry of
          fs.readdirSync(
            current,
            {
              withFileTypes: true,
            },
          )
        ) {
          const target =
            path.join(
              current,
              entry.name,
            )
          if (entry.isDirectory()) {
            queue.push(target)
          } else if (
            entry.name.endsWith('.js')
          ) {
            source.push(
              fs.readFileSync(
                target,
                'utf8',
              ),
            )
          }
        }
      }

      const joined =
        source.join('\n')
      for (const forbidden of [
        "require('nkn-sdk",
        'libsodium',
        'google-protobuf',
        'console.',
        'Buffer.',
        'Buffer(',
      ]) {
        expect(joined)
          .to.not.include(forbidden)
      }
    },
  )
})
