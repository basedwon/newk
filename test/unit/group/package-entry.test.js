// test/unit/group/package-entry.test.js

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
const GroupMessagingService = require(
  path.join(ROOT, 'group'),
)

describe('group / package plugin entry', () => {
  it('exports the MLS plugin from a physical subpath', () => {
    expect(GroupMessagingService).to.be.a(
      'function',
    )
    expect(
      pkg.exports['./group'],
    ).to.equal('./group.js')
  })
  it('keeps MLS off the normal Newk facade', () => {
    expect(Newk.GroupMessagingService).to.equal(
      undefined,
    )
    const app = new Newk()
    expect(app.group).to.equal(undefined)
  })
  it('pins the optional RFC 9420 peers exactly', () => {
    expect(pkg.peerDependencies['ts-mls']).to.equal(
      '1.6.4',
    )
    expect(
      pkg.peerDependencies['@noble/ciphers'],
    ).to.equal('2.1.1')
    expect(
      pkg.peerDependenciesMeta['ts-mls']
        .optional,
    ).to.equal(true)
    expect(
      pkg.peerDependenciesMeta[
        '@noble/ciphers'
      ].optional,
    ).to.equal(true)
  })
  it('keeps pairwise Noble v1 under its own alias', () => {
    expect(
      pkg.dependencies[
        'newk-noble-ciphers-v1'
      ],
    ).to.equal(
      'npm:@noble/ciphers@1.3.0',
    )
  })
  it('publishes the physical group entry when files are listed', () => {
    if (!Array.isArray(pkg.files))
      return
    expect(pkg.files).to.include(
      'group.js',
    )
  })
})
