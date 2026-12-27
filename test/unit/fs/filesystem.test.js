// test/unit/fs/filesystem.test.js

const { expect } = require('chai')
const FileSystem = require('../../../lib/fs/filesystem')
const MemoryFileSystem = require('../../fakes/fs/memory-fs')

describe('FileSystem contract', () => {
  it('scopes a VFS-style manifest beneath a logical root', async () => {
    const provider = new MemoryFileSystem()
    await provider.write('shared/a.txt', 'a', { mtimeMs: 10 })
    await provider.write('outside.txt', 'b', { mtimeMs: 20 })
    const fs = new FileSystem({ provider, root: 'shared' })
    expect(Object.keys(await fs.manifest('.'))).to.deep.equal(['a.txt'])
  })
  it('reads and writes portable bytes', async () => {
    const fs = new FileSystem({ provider: new MemoryFileSystem() })
    await fs.write('a.bin', Uint8Array.from([1, 2, 3]))
    expect(Array.from(await fs.read('a.bin'))).to.deep.equal([1, 2, 3])
  })
  it('uses createWriter when write is absent', async () => {
    const target = new MemoryFileSystem()
    const provider = {
      manifest: target.manifest.bind(target),
      getMeta: target.getMeta.bind(target),
      read: target.read.bind(target),
      createWriter: target.createWriter.bind(target),
      delete: target.delete.bind(target),
    }
    const fs = new FileSystem({ provider })
    await fs.write('stream.bin', Uint8Array.from([4, 5]))
    expect(Array.from(await fs.read('stream.bin'))).to.deep.equal([4, 5])
  })
  it('rejects traversal before the provider sees it', () => {
    const fs = new FileSystem({ provider: new MemoryFileSystem() })
    expect(() => fs.resolve('../escape')).to.throw('Unsafe filesystem path')
  })
})
