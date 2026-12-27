<!-- projects/newk/test/nuxt2/pages/index.vue -->
<template>
  <main>
    <h1>Newk Nuxt 2 browser fixture</h1>
    <p data-test="status">
      {{ status }}
    </p>
    <button
      data-test="run"
      :disabled="running"
      @click="run"
    >
      Run two-peer NKN fixture
    </button>
    <pre data-test="result">{{ resultText }}</pre>
  </main>
</template>

<script>
const MemoryFileSystem = require(
  '../lib/memory-filesystem',
)
const SecureMessagingService = require(
  'newk/secure',
)

function sleep(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

const BOOTSTRAP_CANDIDATES = [
  'https://mainnet-rpc-node-0001.nkn.org/mainnet/api/wallet',
  'http://seed.nkn.org:30003',
  'http://mainnet-seed-0001.nkn.org:30003',
  'http://mainnet-seed-0002.nkn.org:30003',
]

async function probeBootstrap(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, 5000)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: 'newk-browser-probe',
        jsonrpc: '2.0',
        method: 'getnodestate',
        params: {},
      }),
      signal: controller.signal,
    })
    const text = await response.text()
    let data = null
    try {
      data = JSON.parse(text)
    } catch (err) {}

    return {
      url,
      ok: response.ok &&
        !!data &&
        data.result !== undefined,
      status: response.status,
      contentType:
        response.headers.get('content-type') || '',
      body: text.slice(0, 240),
    }
  } catch (err) {
    return {
      url,
      ok: false,
      error:
        err && err.message ||
        String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

export default {
  data () {
    return {
      running: false,
      status: 'ready',
      result: null,
      peers: [],
      bootstrap: null,
    }
  },
  computed: {
    resultText () {
      return this.result
        ? JSON.stringify(
            this.result,
            null,
            2,
          )
        : ''
    },
  },
  beforeDestroy () {
    this.closePeers()
  },
  methods: {
    setStatus (status) {
      this.status = status
      console.log(
        '[newk-fixture]',
        status,
      )
    },
    async chooseBootstrap () {
      this.setStatus('bootstrap:probe')
      const probes = await Promise.all(
        BOOTSTRAP_CANDIDATES.map(
          probeBootstrap,
        ),
      )

      for (const probe of probes) {
        console.log(
          '[newk-bootstrap]',
          JSON.stringify(probe),
        )
      }

      const selected = probes.find(
        probe => probe.ok,
      )
      if (!selected) {
        const err = new Error(
          'No browser-accessible NKN bootstrap RPC',
        )
        err.probes = probes
        throw err
      }

      this.bootstrap = selected.url
      this.setStatus('bootstrap:ready')
      console.log(
        '[newk-bootstrap] selected',
        this.bootstrap,
      )
      return this.bootstrap
    },
    async makePeer (id, fs) {
      const Newk = this.$Newk
      const app = await Newk.init({
        id,
        nkn: window.nkn,
        transport: Newk.NknTransport,
        pubsub: false,
        numSubClients: 3,
        minReady: 1,
        rpcServers: [
          this.bootstrap,
        ],
        forever: false,
        maxConnectRounds: 3,
        connectTimeout: 15000,
        autoStart: false,
        sync: {
          fs,
          inlineLimit: 1024,
          chunkSize: 512,
        },
      })

      app.route(
        'fixture/ping',
        async data => ({
          pong: true,
          from: id,
          value: data.value,
        }),
      )
      app.route(
        'fixture/cast',
        async data => {
          app.fixtureCast = data.value
          return true
        },
      )
      await app.use(
        SecureMessagingService,
        {
          name: 'secure',
          prekeyCount: 4,
        },
      )
      app.secure.route(
        'fixture/secure-ping',
        async (data, msg, ctx) => ({
          secure: ctx.secure === true,
          peer: ctx.securePeer,
          from: id,
          value: data.value,
        }),
      )
      app.secure.route(
        'fixture/secure-cast',
        async data => {
          app.fixtureSecureCast = data.value
          return true
        },
      )
      app.on('diagnostic', record => {
        const error =
          record &&
          (record.error || record.err)
        console.log(
          '[newk-diagnostic]',
          JSON.stringify({
            name: record && record.name,
            rpcServerAddr:
              record && record.rpcServerAddr,
            round: record && record.round,
            message:
              error &&
              (error.message || String(error)),
          }),
        )
      })

      this.setStatus(`peer:${id}:connecting`)
      await app.start()
      this.setStatus(`peer:${id}:connected`)
      this.peers.push(app)
      return app
    },
    async closePeers () {
      const peers = this.peers.splice(0)
      for (const peer of peers) {
        try {
          await peer.stop()
        } catch (err) {}
      }
    },
    async run () {
      this.running = true
      this.setStatus('starting')
      this.result = null

      try {
        if (!window.nkn) {
          throw new Error(
            'NKN browser SDK did not load',
          )
        }

        await this.closePeers()
        await this.chooseBootstrap()
        const fsA = new MemoryFileSystem()
        const fsB = new MemoryFileSystem()
        const alice = await this.makePeer(
          'fixture-alice',
          fsA,
        )
        const bob = await this.makePeer(
          'fixture-bob',
          fsB,
        )
        const bobAddr =
          bob.identity.getAddr()

        this.setStatus('request-reply')
        const reply = await alice.send(
          bobAddr,
          'fixture/ping',
          {
            value: 'hello',
          },
        )
        if (!reply || reply.ok !== true) {
          throw new Error(
            'request/reply send failed: ' +
            (
              reply &&
              reply.error &&
              reply.error.message ||
              reply &&
              reply.code ||
              'unknown'
            ),
          )
        }

        this.setStatus('cast')
        const castResult = await alice.cast(
          bobAddr,
          'fixture/cast',
          {
            value: 'cast-ok',
          },
        )
        if (!castResult ||
            castResult.ok !== true) {
          throw new Error(
            'cast send failed: ' +
            (
              castResult &&
              castResult.error &&
              castResult.error.message ||
              castResult &&
              castResult.code ||
              'unknown'
            ),
          )
        }
        await sleep(100)

        this.setStatus('secure-connect')
        const secureSession =
          await alice.secure.connect(
            bobAddr,
          )
        this.setStatus('secure-request-reply')
        const secureReply =
          await alice.secure.send(
            bobAddr,
            'fixture/secure-ping',
            {
              value: 'classified',
            },
          )
        this.setStatus('secure-cast')
        await alice.secure.cast(
          bobAddr,
          'fixture/secure-cast',
          {
            value: 'secure-cast-ok',
          },
        )
        await sleep(100)
        const secureBefore =
          alice.secure.status(bobAddr)

        this.setStatus('session-sync')
        const large = new Uint8Array(
          32 * 1024,
        )
        large.fill(7)
        await fsA.write(
          'large.bin',
          large,
          {
            mtimeMs: 100,
          },
        )
        const pushed = await alice.sync.push(
          bobAddr,
          '.',
        )
        const received =
          await fsB.read('large.bin')

        this.setStatus('reconnect')
        const before =
          alice.transport.getStatus()
        await alice.transport.reconnect(
          'nuxt-fixture',
        )
        const after =
          alice.transport.getStatus()

        this.setStatus('secure-after-reconnect')
        const secureAfterReply =
          await alice.secure.send(
            bobAddr,
            'fixture/secure-ping',
            {
              value: 'after-reconnect',
            },
            {
              autoConnect: false,
            },
          )
        const secureAfter =
          alice.secure.status(bobAddr)

        this.result = {
          bootstrap: this.bootstrap,
          bobAddr,
          reply: reply.data,
          cast: bob.fixtureCast,
          sync: {
            session:
              pushed[0] &&
              pushed[0].result &&
              pushed[0].result.session,
            size: received.byteLength,
          },
          secure: {
            sessionId:
              secureSession.sessionId,
            reply: secureReply,
            cast: bob.fixtureSecureCast,
            afterReconnect:
              secureAfterReply,
            sameSession:
              !!secureBefore &&
              !!secureAfter &&
              secureBefore.sessionId ===
                secureSession.sessionId &&
              secureAfter.sessionId ===
                secureSession.sessionId,
          },
          status: {
            before: before.state,
            after: after.state,
            reconnects:
              after.metrics &&
              after.metrics.reconnects,
          },
        }

        if (!reply ||
            reply.ok !== true ||
            !reply.data ||
            reply.data.pong !== true ||
            bob.fixtureCast !== 'cast-ok' ||
            !secureReply ||
            secureReply.secure !== true ||
            secureReply.peer !==
              alice.identity.getAddr() ||
            secureReply.value !==
              'classified' ||
            bob.fixtureSecureCast !==
              'secure-cast-ok' ||
            !secureAfterReply ||
            secureAfterReply.value !==
              'after-reconnect' ||
            !secureBefore ||
            !secureAfter ||
            secureBefore.sessionId !==
              secureSession.sessionId ||
            secureAfter.sessionId !==
              secureSession.sessionId ||
            received.byteLength !==
              large.byteLength) {
          throw new Error(
            'Nuxt fixture acceptance failed',
          )
        }

        this.setStatus('passed')
      } catch (err) {
        this.setStatus('failed')
        this.result = {
          error:
            err.stack ||
            err.message ||
            String(err),
          probes:
            err.probes ||
            undefined,
        }
        throw err
      } finally {
        this.running = false
      }
    },
  },
}
</script>
