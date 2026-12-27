// test/unit/services/request-result.test.js

const { expect } = require('chai')
const {
  isTransportResult,
  request,
  unwrap,
} = require(
  '../../../lib/services/request-result'
)

describe('services / request result', () => {
  it('leaves ordinary handler results unchanged', () => {
    const value = {
      ok: true,
      data: 'application-data',
      meta: {},
    }

    expect(isTransportResult(value)).to.equal(false)
    expect(unwrap(value)).to.equal(value)
  })
  it('unwraps a transport success envelope', () => {
    const value = {
      ok: true,
      data: {
        pong: true,
      },
      meta: {
        msgId: 'transport-1',
      },
    }

    expect(isTransportResult(value)).to.equal(true)
    expect(unwrap(value)).to.deep.equal({
      pong: true,
    })
  })
  it('throws the transport failure with its code', () => {
    const cause = new Error('offline')
    const value = {
      ok: false,
      error: cause,
      code: 'send_failed',
      meta: {
        msgId: 'transport-2',
      },
    }

    expect(() => {
      unwrap(value)
    }).to.throw('offline')
    expect(cause.code).to.equal('send_failed')
  })
  it('requests through Newk and returns routed data', async () => {
    const calls = []
    const newk = {
      async send(...args) {
        calls.push(args)
        return {
          ok: true,
          data: {
            value: 7,
          },
          meta: {
            msgId: 'transport-3',
          },
        }
      },
    }

    const out = await request(
      newk,
      'peer-a',
      'test/read',
      {
        id: 7,
      },
      {
        timeout: 10,
      },
    )

    expect(out).to.deep.equal({
      value: 7,
    })
    expect(calls).to.deep.equal([[
      'peer-a',
      'test/read',
      {
        id: 7,
      },
      {
        timeout: 10,
      },
    ]])
  })
})
