// lib/browser.js

const Newk = require('./newk')
const attach = require('./surface')

class BrowserNewk extends Newk {
  constructor(opts = {}) {
    super({
      rtc: true,
      ...opts,
    })
  }
}

module.exports = attach(BrowserNewk)
