// test/unit/facade/browser.test.js

const { expect } = require('chai')
const BrowserNewk = require('../../../lib/browser')

describe('BrowserNewk facade', () => {
  it(
    'enables Newk RTC without forcing nkn-sdk WebRTC',
    () => {
      const app = new BrowserNewk()

      expect(app.opts.rtc).to.equal(true)
      expect(app.opts).to.not.have.property(
        'webrtc',
      )
    },
  )
})
