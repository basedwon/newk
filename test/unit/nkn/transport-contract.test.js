// test/unit/nkn/transport-contract.test.js
const { expect } = require('chai')
const Identity = require('../../../lib/core/identity')
const Store = require('../../../lib/core/store')
const Router = require('../../../lib/core/router')
const NknConnector = require('../../../lib/nkn/connector')
const NknTransport = require('../../../lib/transport/nkn-transport')
const NknDedupeCache = require('../../../lib/nkn/dedupe-cache')
const { SimClock, SimNetwork, SimRpcNode, SimPeer, SimClient } = require('../../fakes/nkn/sim-network')

describe('TransportContractSuite', () => {
  async function makeConnector(opts = {}) {
    const clock = opts.clock || new SimClock()
    const store = await new Store().init()
    const identity = await new Identity({ id: opts.id || 'alice' }).init()
    const network = opts.network || new SimNetwork({ clock })
    const connector = await new NknConnector({
      store,
      identity,
      clock,
      rpcServers: opts.rpcServers || ['rpc://a', 'rpc://b'],
      minReady: opts.minReady || 1,
      numSubClients: opts.numSubClients || 1,
      subClientStep: opts.subClientStep || 1,
      maxSubClients: opts.maxSubClients || 3,
      connectTimeout: opts.connectTimeout || 50,
      retryDelay: 1,
      forever: opts.forever != null ? opts.forever : false,
      maxConnectRounds: opts.maxConnectRounds || 3,
      ClientType: SimClient,
      MultiClientType: SimClient,
      simNetwork: network,
    }).init()
    connector.sleep = async ms => clock.tick(ms)
    return { connector, clock, store, identity, network }
  }

  it('boots from empty store and saves profile', async () => {
    const { connector, clock, store, network } = await makeConnector()
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://a', readyPlan: [0] }))
    await connector.start()
    expect(connector.status().state).to.equal('connected')
    const profile = await store.sub('nkn').sub('connect').sub('profile').get('node:node')
    expect(profile.rpcServerAddr).to.equal('rpc://a')
    await clock.flush()
  })

  it('boots from saved profile before default rpc list', async () => {
    const { connector, store, network } = await makeConnector({ rpcServers: ['rpc://b'] })
    await store.sub('nkn').sub('connect').sub('profile').put('node:node', {
      rpcServerAddr: 'rpc://saved',
      numSubClients: 2,
    })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://saved', readyPlan: [0, 0] }))
    await connector.start()
    expect(connector.profile.rpcServerAddr).to.equal('rpc://saved')
    expect(connector.numSubClients).to.equal(2)
  })

  it('falls back from stale remembered node to healthy rpc', async () => {
    const { connector, store, network } = await makeConnector({ rpcServers: ['rpc://healthy'] })
    await store.sub('nkn').sub('connect').sub('nodes').put('rpc://stale', { rpcAddr: 'rpc://stale', updatedAt: 1 })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://stale', failConnect: true }))
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://healthy', readyPlan: [0] }))
    await connector.start()
    expect(connector.profile.rpcServerAddr).to.equal('rpc://healthy')
  })

  it('handles delayed readiness and escalates sub-client count', async () => {
    const { connector, network } = await makeConnector({ minReady: 2, numSubClients: 1, maxSubClients: 3, rpcServers: ['rpc://b'] })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://b', readyPlan: [0, 0, 0] }))
    await connector.start()
    expect(connector.numSubClients).to.equal(2)
    expect(connector.profile.rpcServerAddr).to.equal('rpc://b')
  })
  it('reconnects once and stops non-sendable', async () => {
    const {
      connector,
      network,
    } = await makeConnector({
      rpcServers: ['rpc://a'],
    })
    network.addNode(new SimRpcNode({
      rpcAddr: 'rpc://a',
      readyPlan: [0],
    }))

    await connector.start()
    expect(connector.status().sendable).to.equal(true)

    await connector.reconnect('test')
    expect(connector.status().metrics.reconnects)
      .to.equal(1)
    expect(connector.status().sendable).to.equal(true)

    await connector.stop()
    expect(connector.status()).to.include({
      state: 'stopped',
      connected: false,
      ready: false,
      sendable: false,
      stopped: true,
    })
    expect(network.clients.size).to.equal(0)
  })

  it('dedupes duplicate handler execution', async () => {
    const router = new Router()
    const clock = new SimClock()
    const identity = await new Identity({ id: 'alice' }).init()
    const transport = await new NknTransport({
      identity,
      router,
      store: await new Store().init(),
      clock,
      dedupe: new NknDedupeCache({ clock, ttlMs: 1000 }),
    }).init()
    let count = 0
    router.route('chat/ping', async () => { count += 1; return { ok: true } })
    await transport.inbound({
      src: 'peer',
      payload: { action: 'chat/ping', data: {} },
      meta: { msgId: 'same' },
    })
    transport.onMessage({
      src: 'peer',
      payload: { action: 'chat/ping', data: {} },
      meta: { msgId: 'same' },
    })
    expect(count).to.equal(1)
  })
})
