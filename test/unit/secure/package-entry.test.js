// test/unit/secure/package-entry.test.js

const { expect } = require('chai')
const path = require('path')

const ROOT = path.resolve(
  __dirname,
  '../../..',
)
const pkg = require(
  path.join(ROOT, 'package.json'),
)
const Newk = require(
  path.join(ROOT, 'lib/newk'),
)
const SecureMessagingService = require(
  path.join(ROOT, 'secure'),
)

describe('secure / package plugin entry', () => {
  it('exports the secure plugin from a physical package subpath', () => {
    expect(SecureMessagingService).to.be.a(
      'function',
    )
    expect(
      pkg.exports['./secure'],
    ).to.equal('./secure.js')
  })
  it('keeps the secure plugin off the normal Newk facade', () => {
    expect(Newk.SecureMessagingService).to.equal(
      undefined,
    )
    const app = new Newk()
    expect(app.secure).to.equal(undefined)
  })
  it('includes secure entry in the public file contract', () => {
    if (!Array.isArray(pkg.files))
      return

    expect(pkg.files).to.include(
      'secure.js',
    )
  })
})
