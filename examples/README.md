# Newk examples

Run these from the installed package (or a Newk source checkout) with Node 16 or later. These three run without a network, account, or Forge:

```bash
node node_modules/newk/examples/memory.js
node node_modules/newk/examples/handshake.js
node node_modules/newk/examples/node-persistence.js
```

- **Memory** routes a validated request and performs reply-producing pubsub between two local peers.
- **Handshake** demonstrates an in-memory address exchange. The short shared code is only a demo and provides no meaningful authentication. Use production identity material and an authenticated exchange for real peers.
- **Node persistence** reopens a file through a fresh Node filesystem provider and cleans up its temporary directory. It does not make the default in-memory Newk store durable.

**Addressed integration** (`examples/addressed.js`) exports a peer-construction helper for callers with an explicitly admitted address and runtime. It is not an executable network example; the isolated packed-consumer harness in the public source checkout exercises authenticated replies with fictional peers. See [addressed integration](../docs/addressed-transport.md).

For a standalone browser distribution, serve the installed package directory with your own static file server and open `examples/browser.html`. This example uses locally bundled Newk, no third-party network service.

See the [API guide](../docs/api.md) for installation, exported services, and optional peer requirements.

## Caller-owned peer storage

These examples write fictional records in a local `.data` directory. Run
each twice from an application directory to see the observation count grow
after reopening the caller-owned database.

```bash
npm install newk levelplane
node node_modules/newk/examples/levelplane-storage.js
```

```bash
npm install newk levelplane dbed
node node_modules/newk/examples/dbed-storage.js
```

The DBed example supplies a small JSON-valued KV adapter, not a DBed-specific
Newk dependency or transactional Raft implementation.
See [storage and coordination](../docs/storage.md).
