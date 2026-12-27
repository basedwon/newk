// test/unit/nkn/connector.test.js
const { expect } = require('chai')
const Identity = require('../../../lib/core/identity')
const Store = require('../../../lib/core/store')
const NknConnector = require('../../../lib/nkn/connector')
const { Events } = require('../../../lib/utils')
const { SimClock, SimNetwork, SimRpcNode, SimClient } = require('../../fakes/nkn/sim-network')

class DisconnectingClient {
  constructor() {
    this.events = new Events()
    this.ready = false
    this.creates = 0
    this.closes = 0
  }
  async init() {
    return this
  }
  async create() {
    this.creates += 1
    if (this.createGate)
      await this.createGate
    this.ready = true
    this.events.emit('connect', {}, this)
    return this
  }
  async close() {
    this.closes += 1
    this.ready = false
    return this
  }
  getReadyCount() {
    return this.ready ? 1 : 0
  }
  dropAllLinks() {
    this.ready = false
    this.events.emit('disconnect', {
      allLinks: true,
    }, this)
  }
}

class NeverReadySdkClient {
  constructor() {
    this.closed = false
  }
  onMessage(fn) {
    this.onMessageHandler = fn
  }
  onConnect(fn) {
    this.onConnectHandler = fn
  }
  async close() {
    this.closed = true
  }
}

async function makeConnector(opts = {}) {
  const clock = opts.clock || new SimClock()
  const store = await new Store().init()
  const identity = await new Identity({ id: opts.id || 'alice' }).init()
  const network = opts.network || new SimNetwork({ clock })
  const connector = await new NknConnector({
    store,
    identity,
    clock,
    rpcServers: opts.rpcServers || ['rpc://a'],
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

describe('NknConnector (scenarios)', () => {
  it('fails after max rounds when every bootstrap node fails', async () => {
    const { connector, network } = await makeConnector({ forever: false, maxConnectRounds: 2, rpcServers: ['rpc://dead'] })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://dead', failConnect: true }))
    let err = null
    try { await connector.start() } catch (e) { err = e }
    expect(err).to.be.an('error')
    expect(connector.status().state).to.equal('failed')
  })

  it('stops cleanly and reports the stopped state', async () => {
    const { connector, network, clock } = await makeConnector({ rpcServers: ['rpc://ok'] })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://ok', readyPlan: [0] }))
    await connector.start()
    expect(connector.status().state).to.equal('connected')
    await connector.stop()
    expect(connector.status().state).to.equal('stopped')
    expect(connector.connected).to.equal(false)
    await clock.flush()
  })

  it('escalates sub-clients across rounds toward minReady', async () => {
    const { connector, network } = await makeConnector({
      minReady: 2, numSubClients: 1, maxSubClients: 4, subClientStep: 1, rpcServers: ['rpc://x'],
    })
    network.addNode(new SimRpcNode({ rpcAddr: 'rpc://x', readyPlan: [0, 0, 0, 0] }))
    await connector.start()
    expect(connector.numSubClients).to.be.greaterThan(1)
    expect(connector.status().state).to.equal('connected')
  })

  it('recovers after a native client loses every link', async () => {
    const client = new DisconnectingClient()
    const connector = await new NknConnector({
      client,
      rpcServers: ['rpc://a'],
      forever: false,
      maxConnectRounds: 1,
    }).init()

    await connector.start()
    client.dropAllLinks()
    await connector.reconnectTask

    expect(client.creates).to.equal(2)
    expect(connector.status()).to.include({
      state: 'connected',
      sendable: true,
    })
    expect(connector.status().metrics.reconnects).to.equal(1)
    await connector.stop()
  })

  it('shares one create across concurrent starts and reconnect', async () => {
    const client = new DisconnectingClient()
    const connector = await new NknConnector({ client }).init()
    let release
    client.createGate = new Promise(resolve => { release = resolve })
    const a = connector.start()
    const b = connector.start()
    const c = connector.reconnect('join_start')
    release()
    const clients = await Promise.all([a, b, c])
    expect(clients).to.deep.equal([client, client, client])
    expect(client.creates).to.equal(1)
    await connector.stop()
  })

  it('joins automatic recovery instead of starting another client', async () => {
    const client = new DisconnectingClient()
    const connector = await new NknConnector({ client }).init()
    await connector.start()
    client.dropAllLinks()
    const clients = await Promise.all([
      connector.start(), connector.reconnectTask,
    ])
    expect(clients).to.deep.equal([client, client])
    expect(client.creates).to.equal(2)
    await connector.stop()
  })

  it('does not revive after stop races a native link-loss recovery', async () => {
    const client = new DisconnectingClient()
    const connector = await new NknConnector({
      client,
      rpcServers: ['rpc://a'],
      forever: false,
      maxConnectRounds: 1,
    }).init()

    await connector.start()
    client.dropAllLinks()
    const recovery = connector.reconnectTask
    await connector.stop()
    await recovery

    expect(client.creates).to.equal(1)
    expect(connector.status().state).to.equal('stopped')
  })

  it('does not revive when stop interrupts an active recovery', async () => {
    const client = new DisconnectingClient()
    const connector = await new NknConnector({
      client,
      rpcServers: ['rpc://a'],
      forever: false,
      maxConnectRounds: 1,
    }).init()

    await connector.start()
    let releaseCreate
    client.createGate = new Promise(resolve => {
      releaseCreate = resolve
    })
    client.dropAllLinks()
    const recovery = connector.reconnectTask
    while (client.creates < 2)
      await Promise.resolve()
    await connector.stop()
    releaseCreate()
    await recovery

    expect(connector.status()).to.include({
      state: 'stopped',
      connected: false,
      sendable: false,
    })
  })

  it('closes a provisional client after readiness fails', async () => {
    let now = 0
    const rawClients = []
    class TrackedNeverReadySdkClient extends NeverReadySdkClient {
      constructor() {
        super()
        rawClients.push(this)
      }
    }
    const connector = await new NknConnector({
      rpcServers: ['rpc://a'],
      ClientType: TrackedNeverReadySdkClient,
      MultiClientType: TrackedNeverReadySdkClient,
      connectTimeout: 1,
      forever: false,
      maxConnectRounds: 1,
      clock: {
        now: () => now,
      },
    }).init()
    connector.sleep = async ms => {
      now += ms
    }

    let error = null
    try {
      await connector.start()
    } catch (err) {
      error = err
    }

    expect(error).to.be.an('error')
    expect(rawClients).to.have.length(1)
    expect(rawClients[0].closed).to.equal(true)
  })

  describe('bootstrap and persistence (no network)', () => {
    it('orders bootstrap: saved profile, remembered nodes, then configured rpc', async () => {
      const { connector } = await makeConnector({ rpcServers: ['rpc://cfg'] })
      connector.profile = { rpcServerAddr: 'rpc://profile' }
      connector.nodes = { 'rpc://remembered': { rpcAddr: 'rpc://remembered', updatedAt: 5 } }
      const list = connector.getBootstrap()
      expect(list[0]).to.equal('rpc://profile')
      expect(list).to.include('rpc://remembered')
      expect(list).to.include('rpc://cfg')
      expect(list).to.deep.equal([...new Set(list)])
    })

    it('allows the NKN SDK default bootstrap when none is configured', async () => {
      const {
        connector,
      } = await makeConnector({
        rpcServers: [],
      })

      connector.profile = null
      connector.nodes = {}
      connector.bootstrap = []

      expect(
        connector.getBootstrap(),
      ).to.deep.equal([
        null,
      ])
    })

    it('rememberNode persists into the node store and prepends bootstrap', async () => {
      const { connector, store } = await makeConnector()
      await connector.rememberNode({ rpcAddr: 'rpc://new', wsAddr: 'ws://new' })
      expect(connector.bootstrap[0]).to.equal('rpc://new')
      const saved = await store.sub('nkn').sub('connect').sub('nodes').get('rpc://new')
      expect(saved.rpcAddr).to.equal('rpc://new')
    })

    it('saveConnectProfile persists the profile under the env key', async () => {
      const { connector, store } = await makeConnector()
      await connector.saveConnectProfile({ rpcServerAddr: 'rpc://p', numSubClients: 3 })
      const saved = await store.sub('nkn').sub('connect').sub('profile').get('node:node')
      expect(saved.rpcServerAddr).to.equal('rpc://p')
      expect(saved.numSubClients).to.equal(3)
    })

    it('loadBootstrap reads a saved profile and remembered nodes from the store', async () => {
      const { connector, store } = await makeConnector({ rpcServers: ['rpc://cfg'] })
      await store.sub('nkn').sub('connect').sub('profile').put('node:node', { rpcServerAddr: 'rpc://saved', numSubClients: 2 })
      await store.sub('nkn').sub('connect').sub('nodes').put('rpc://known', { rpcAddr: 'rpc://known', updatedAt: 9 })
      await connector.loadBootstrap()
      expect(connector.profile.rpcServerAddr).to.equal('rpc://saved')
      expect(connector.numSubClients).to.equal(2)
      expect(connector.bootstrap).to.include('rpc://known')
    })
  })
})
