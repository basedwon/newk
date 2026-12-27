// test/unit/nkn/native-response-trust.test.js
const { expect } = require('chai')
const {
  NknNativeResponseTable,
} = require('../../../lib/nkn/native/response-table')
const NknNativeMultiClient = require(
  '../../../lib/nkn/native/multiclient',
)
const NknNativeEvents = require(
  '../../../lib/nkn/native/events',
)

function nativeSubClient() {
  return {
    ready: false,
    events: new NknNativeEvents(),
    getReadyCount() {
      return this.ready ? 1 : 0
    },
  }
}

describe('native NKN response trust', () => {
  it('resolves only an encrypted reply from the addressed peer', async () => {
    const responses = new NknNativeResponseTable()
    const messageId = Uint8Array.of(1, 2, 3)
    const waiting = responses.wait(messageId, 100, {
      source: 'alice.public-key',
      encrypted: true,
    })

    expect(responses.resolve(messageId, 'forged', {
      source: 'mallory.public-key',
      encrypted: true,
    })).to.equal(false)
    expect(responses.resolve(messageId, 'plaintext', {
      source: 'alice.public-key',
      encrypted: false,
    })).to.equal(false)
    expect(responses.status().pending).to.equal(1)
    expect(responses.resolve(messageId, 'accepted', {
      source: 'alice.public-key',
      encrypted: true,
    })).to.equal(true)
    expect(await waiting).to.equal('accepted')
  })

  it('disconnects native MultiClient below minReady', () => {
    const client = new NknNativeMultiClient({ minReady: 2 })
    const first = nativeSubClient()
    const second = nativeSubClient()
    client.clients = {
      first,
      second,
    }
    client.bindClient('first', first)
    client.bindClient('second', second)
    let connects = 0
    let disconnects = 0
    client.events.on('connect', () => { connects += 1 })
    client.events.on('disconnect', () => { disconnects += 1 })

    first.ready = true
    first.events.emit('connect', {})
    second.ready = true
    second.events.emit('connect', {})
    first.ready = false
    first.events.emit('disconnect', {})

    expect(connects).to.equal(1)
    expect(disconnects).to.equal(1)
    expect(client.getReadyCount()).to.equal(1)
  })

  it('scopes duplicate request IDs to source and drops conflicts', async () => {
    let calls = 0
    const client = new NknNativeMultiClient({
      onRequest: async msg => {
        calls += 1
        return { source: msg.src }
      },
    })
    const message = {
      payload: { action: 'ping' },
      meta: { msgId: 'shared-id' },
    }

    expect(await client.handleInbound('__0__', {
      ...message,
      src: 'alice.public-key',
    })).to.deep.equal({ source: 'alice.public-key' })
    expect(await client.handleInbound('__1__', {
      ...message,
      src: 'mallory.public-key',
    })).to.deep.equal({ source: 'mallory.public-key' })
    expect(await client.handleInbound('__2__', {
      ...message,
      src: 'alice.public-key',
      payload: { action: 'conflict' },
    })).to.equal(false)
    expect(calls).to.equal(2)
  })
})
