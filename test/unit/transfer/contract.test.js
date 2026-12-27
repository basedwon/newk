// test/unit/transfer/contract.test.js

const { expect } = require('chai')
const {
  TransferContract,
  ROUTE,
  normalizeCapabilities,
} = require('../../../lib/transfer/contract')

function caps(value = {}) {
  return {
    inline: true,
    session: true,
    ...value,
  }
}

describe('transfer route contract', () => {
  it('normalizes capabilities conservatively', () => {
    expect(normalizeCapabilities({})).to.deep.equal({
      inline: true,
      session: false,
      webtorrent: false,
      streaming: false,
      resume: false,
    })
  })

  it('keeps small transfers inline by default', () => {
    const contract = new TransferContract()
    expect(contract.select(
      { size: 1024 },
      caps(),
      caps(),
    )).to.include({
      route: ROUTE.INLINE,
      reason: 'small-inline',
    })
  })

  it('keeps large transfers on the private session default', () => {
    const contract = new TransferContract()
    expect(contract.select(
      { size: 2 * 1024 * 1024 },
      caps({ webtorrent: true }),
      caps({ webtorrent: true }),
    )).to.include({
      route: ROUTE.SESSION,
      reason: 'private-session-default',
    })
  })

  it('uses WebTorrent only with explicit swarm permission', () => {
    const contract = new TransferContract()
    const selected = contract.select(
      { size: 2 * 1024 * 1024 },
      caps({ webtorrent: true }),
      caps({ webtorrent: true }),
      {
        preferWebtorrent: true,
        allowSwarm: true,
      },
    )
    expect(selected).to.include({
      route: ROUTE.WEBTORRENT,
      reason: 'large-webtorrent-opt-in',
    })
  })

  it('does not swarm merely because both peers support it', () => {
    const contract = new TransferContract()
    const selected = contract.select(
      { size: 2 * 1024 * 1024 },
      caps({ webtorrent: true }),
      caps({ webtorrent: true }),
      {
        preferWebtorrent: true,
      },
    )
    expect(selected.route).to.equal(ROUTE.SESSION)
  })

  it('fails a forced WebTorrent route without peer support', () => {
    const contract = new TransferContract()
    expect(() => contract.select(
      { size: 2 * 1024 * 1024 },
      caps({ webtorrent: true }),
      caps(),
      {
        route: ROUTE.WEBTORRENT,
        allowSwarm: true,
      },
    )).to.throw('Transfer route unavailable: webtorrent')
  })

  it('allows an explicit session route for a small transfer', () => {
    const contract = new TransferContract()
    expect(contract.select(
      { size: 512 },
      caps(),
      caps(),
      {
        route: ROUTE.SESSION,
      },
    ).route).to.equal(ROUTE.SESSION)
  })

  it('fails closed when no compatible bulk route exists', () => {
    const contract = new TransferContract({
      inlineLimit: 1,
    })
    expect(() => contract.select(
      { size: 2 },
      { inline: true },
      { inline: true },
    )).to.throw('No compatible transfer route')
  })
})
