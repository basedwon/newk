// test/unit/nkn/node-memory.test.js
const { expect } = require('chai')
const Store = require('../../../lib/core/store')
const Identity = require('../../../lib/core/identity')
const NknConnector = require('../../../lib/nkn/connector')
const { SimClock, SimNetwork, SimRpcNode, SimClient } = require('../../fakes/nkn/sim-network')

async function makeConnector(opts = {}) {
  const clock = opts.clock || new SimClock()
  const store = opts.store || await new Store().init()
  const identity = await new Identity({ id: opts.id || 'alice' }).init()
  const network = opts.network || new SimNetwork({ clock })
  const connector = await new NknConnector({
    store,
    identity,
    clock,
    rpcServers: opts.rpcServers || ['rpc://a'],
    minReady: 1,
    numSubClients: 1,
    connectTimeout: 50,
    retryDelay: 1,
    forever: false,
    maxConnectRounds: 3,
    ClientType: SimClient,
    MultiClientType: SimClient,
    simNetwork: network,
  }).init()
  connector.sleep = async ms => clock.tick(ms)
  return { connector, clock, store, identity, network }
}

describe('NKN node memory persistence', () => {
  it('remembers the connected node and persists it to the store', async () => {
    const { connector, store, network } = await makeConnector()
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://a', addr: 'node-a', readyPlan: [0] }))
    await connector.start()
    const nodes = connector.getNodes()
    expect(nodes.map(n => n.rpcAddr)).to.include('rpc://a')
    const persisted = await store.sub('nkn').sub('connect').sub('nodes').get('rpc://a')
    expect(persisted).to.be.an('object')
    expect(persisted.rpcAddr).to.equal('rpc://a')
  })
  it('reloads a remembered node as bootstrap in a fresh connector sharing the store', async () => {
    const store = await new Store().init()
    const first = await makeConnector({ store })
    first.network.addNode(new SimRpcNode({ rpcAddr: 'rpc://a', addr: 'node-a', readyPlan: [0] }))
    await first.connector.start()

    // a second connector with no configured rpc servers but the same store
    const second = await makeConnector({ store, rpcServers: [] })
    await second.connector.loadBootstrap()
    expect(second.connector.getBootstrap()).to.include('rpc://a')
  })
  it('emits a mode event on the transport across connect/stop', async () => {
    const NknTransport = require('../../../lib/transport/nkn-transport')
    const network = new SimNetwork({ clock: new SimClock() })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://a', addr: 'node-a', readyPlan: [0] }))
    const transport = await new NknTransport({
      identity: await new Identity({ id: 'alice' }).init(),
      store: await new Store().init(),
      rpcServers: ['rpc://a'],
      minReady: 1, numSubClients: 1, connectTimeout: 50, retryDelay: 1,
      forever: false, maxConnectRounds: 3,
      ClientType: SimClient, MultiClientType: SimClient, simNetwork: network,
    }).init()
    const modes = []
    transport.events.on('mode', m => modes.push(m))
    transport.connector.sleep = async ms => network.clock.tick(ms)
    await transport.start()
    await transport.stop()
    expect(modes).to.include('connecting')
    expect(modes).to.include('connected')
    expect(modes).to.include('stopped')
  })
  it('re-remembers the node across a reconnect', async () => {
    const { connector, network } = await makeConnector()
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://a', addr: 'node-a', readyPlan: [0] }))
    await connector.start()
    let nodeEvents = 0
    connector.on('rememberNode', () => { nodeEvents += 1 })
    await connector.reconnect('test')
    expect(connector.getNodes().map(n => n.rpcAddr)).to.include('rpc://a')
    expect(nodeEvents).to.be.greaterThan(0)
  })
})
