// test/unit/services/sync-service.test.js

const { expect } = require('chai')
const SyncService = require('../../../lib/services/sync-service')
const MemoryFileSystem = require('../../fakes/fs/memory-fs')

function text(value) {
  return new TextDecoder().decode(value)
}

describe('SyncService (unit)', () => {
  describe('diff logic', () => {
    const svc = new SyncService()
    it('prefers higher mtime then differing size', () => {
      expect(svc.isNewer({ mtimeMs: 2 }, { mtimeMs: 1 })).to.equal(true)
      expect(svc.isNewer({ mtimeMs: 1 }, { mtimeMs: 2 })).to.equal(false)
      expect(
        svc.isNewer(
          { mtimeMs: 1, size: 10 },
          { mtimeMs: 1, size: 5 },
        ),
      ).to.equal(true)
      expect(
        svc.isNewer(
          { mtimeMs: 1, size: 5 },
          { mtimeMs: 1, size: 5 },
        ),
      ).to.equal(false)
      expect(svc.isNewer({ mtimeMs: 1 }, null)).to.equal(true)
    })
    it('computes push and pull diffs', () => {
      const local = { a: { mtimeMs: 2 }, b: { mtimeMs: 1 } }
      const remote = { a: { mtimeMs: 1 }, c: { mtimeMs: 3 } }
      expect(svc.diffPush(local, remote).map(file => file.mtimeMs))
        .to.deep.equal([2, 1])
      expect(svc.diffPull(local, remote).map(file => file.mtimeMs))
        .to.deep.equal([3])
    })
  })
  describe('path safety', () => {
    const svc = new SyncService()
    it('normalizes and rejects traversal', () => {
      expect(svc.safeRel('a\\b/c')).to.equal('a/b/c')
      expect(svc.safeRel('/leading')).to.equal('leading')
      expect(() => svc.safeRel('../escape')).to.throw('Unsafe filesystem path')
    })
    it('matches excluded dirs at any depth', () => {
      expect(svc.shouldExclude('node_modules')).to.equal(true)
      expect(svc.shouldExclude('src/node_modules/x')).to.equal(true)
      expect(svc.shouldExclude('src/app.js')).to.equal(false)
    })
  })
  describe('filesystem contract', () => {
    let provider
    let svc
    beforeEach(async () => {
      provider = new MemoryFileSystem()
      await provider.write('root.txt', 'hello', { mtimeMs: 10 })
      await provider.write('nested/a.txt', 'world', { mtimeMs: 20 })
      await provider.write('node_modules/skip.txt', 'no', { mtimeMs: 30 })
      svc = new SyncService({ fs: provider })
    })
    it('lists files while excluding ignored paths', async () => {
      const manifest = await svc.manifest('.')
      expect(Object.keys(manifest).sort()).to.deep.equal([
        'nested/a.txt',
        'root.txt',
      ])
      expect(manifest['root.txt']).to.include({ size: 5, type: 'file' })
    })
    it('moves binary records without base64', async () => {
      const record = await svc.readFileRecord('root.txt')
      expect(record.data).to.be.instanceof(Uint8Array)
      expect(text(record.data)).to.equal('hello')
      expect(record).to.not.have.property('encoding')
      expect(record.hash).to.match(/^[0-9a-f]{64}$/)
      const out = await svc.writeFileRecord({ ...record, path: 'copy.txt' })
      expect(out.ok).to.equal(true)
      expect(text(await provider.read('copy.txt'))).to.equal('hello')
    })
    it('requires sessions above the inline bound', () => {
      const bounded = new SyncService({
        fs: provider,
        inlineLimit: 100,
      })
      expect(
        bounded.shouldUseSession({
          size: 101,
        }),
      ).to.equal(true)
      expect(
        bounded.shouldUseSession({
          size: 100,
        }),
      ).to.equal(false)
      expect(() => bounded.getTransfer(true))
        .to.throw(/requires NKN session transfer/)
    })
    it('rebinds automatic session transfer after client replacement', () => {
      function client() {
        return {
          dial() {},
          listen() {},
          onSession() {},
        }
      }

      const first = client()
      const second = client()
      const bounded = new SyncService({
        fs: provider,
      })
      bounded.newk = {
        transport: {
          client: {
            client: first,
          },
        },
      }

      const transferA = bounded.createTransfer()
      bounded.newk.transport.client.client =
        second
      const transferB = bounded.createTransfer()

      expect(transferA).to.not.equal(transferB)
      expect(bounded.transferClient).to.equal(second)
    })
    it('requires a provider for filesystem work', async () => {
      const empty = new SyncService()
      let err = null
      try {
        await empty.manifest('.')
      } catch (cause) {
        err = cause
      }
      expect(err).to.be.an('error')
      expect(err.message).to.match(/injected filesystem provider/)
    })
  })
})
