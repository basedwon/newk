// test/unit/nkn/session.test.js

const { expect } = require('chai')
const { bytesToText } = require('../../../lib/bytes')
const {
  SessionStream,
} = require('../../../lib/nkn/session')

describe('NKN SessionStream portable framing', () => {
  it('writes and reads framed Uint8Array payloads', async () => {
    let wire = null
    const writer = new SessionStream({
      async write(value) {
        wire = Uint8Array.from(value)
      },
    })

    await writer.writeMessage(
      new TextEncoder().encode('session bytes'),
    )
    expect(wire).to.be.instanceof(Uint8Array)

    const reader = new SessionStream({
      async read() {
        return wire
      },
    })
    const out = await reader.readMessage()

    expect(out).to.be.instanceof(Uint8Array)
    expect(bytesToText(out)).to.equal('session bytes')
  })
})
