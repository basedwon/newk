// test/browser/entry.js

const Newk = require('newk')

globalThis.__NEWK_BROWSER_PROBE__ = {
  Newk,
  FileSystem: Newk.FileSystem,
  NknTransport: Newk.NknTransport,
  SyncService: Newk.SyncService,
}
