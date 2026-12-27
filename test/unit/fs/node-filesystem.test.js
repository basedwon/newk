// test/unit/fs/node-filesystem.test.js

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const NodeNewk = require('../../../lib/node')
const NodeFileSystem = require('../../../lib/fs/node-filesystem')

describe('NodeFileSystem', () => {
  let dir
  beforeEach(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'newk-fs-'))
  })
  afterEach(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true })
  })
  it('round-trips bytes and manifest metadata', async () => {
    const provider = new NodeFileSystem({ root: dir })
    await provider.write(
      'nested/a.txt',
      new TextEncoder().encode('hello'),
      { mtimeMs: 1000 },
    )
    const value = await provider.read('nested/a.txt')
    const manifest = await provider.manifest()
    expect(new TextDecoder().decode(value)).to.equal('hello')
    expect(manifest).to.have.length(1)
    expect(manifest[0]).to.include({
      path: 'nested/a.txt',
      size: 5,
      type: 'file',
    })
  })
  it('streams reads in bounded chunks', async () => {
    const provider = new NodeFileSystem({
      root: dir,
    })
    await provider.write(
      'big.bin',
      new Uint8Array(10000),
    )

    const reader = await provider.createReader(
      'big.bin',
      {
        chunkSize: 1024,
      },
    )
    const sizes = []
    for await (const chunk of reader)
      sizes.push(chunk.byteLength)

    expect(sizes.length).to.be.above(1)
    expect(
      sizes.reduce((sum, size) => sum + size, 0),
    ).to.equal(10000)
    expect(Math.max(...sizes)).to.be.at.most(1024)
  })
  it('keeps root convenience behind the Node entry', async () => {
    const app = await NodeNewk.init({
      id: 'node-sync',
      autoStart: false,
      sync: { root: dir },
    })
    const service = app.getService('sync')
    expect(service.getFileSystem().provider).to.be.instanceof(NodeFileSystem)
    await service.getFileSystem().write('x.txt', 'x')
    expect(
      await fs.promises.readFile(path.join(dir, 'x.txt'), 'utf8'),
    ).to.equal('x')
  })
})
