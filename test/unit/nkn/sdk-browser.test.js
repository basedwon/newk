// test/unit/nkn/sdk-browser.test.js

const { expect } = require('chai')
const getNknSdk = require(
  '../../../lib/nkn/sdk-browser',
)

describe('browser NKN SDK boundary', () => {
  let prior

  beforeEach(() => {
    prior = globalThis.nkn
    delete globalThis.nkn
  })

  afterEach(() => {
    if (prior === undefined)
      delete globalThis.nkn
    else
      globalThis.nkn = prior
  })

  it('prefers an explicitly injected SDK', () => {
    const injected = { Client: function Client() {} }
    expect(
      getNknSdk({ nkn: injected }),
    ).to.equal(injected)
  })

  it('uses the prebuilt browser global', () => {
    const browserSdk = {
      MultiClient: function MultiClient() {},
    }
    globalThis.nkn = browserSdk

    expect(getNknSdk()).to.equal(browserSdk)
  })

  it('fails clearly when the browser SDK is absent', () => {
    expect(() => getNknSdk()).to.throw(
      'prebuilt NKN browser SDK',
    )
  })
})
