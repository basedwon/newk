// examples/node-persistence.js

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const NodeFileSystem = require('newk/filesystem/node')

async function main() {
  // Show that a fresh filesystem provider can reopen a previously written file.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'newk-example-'))
  try {
    const writer = new NodeFileSystem({ root })
    await writer.write('note.txt', Buffer.from('hello'))
    const reader = new NodeFileSystem({ root })
    const bytes = await reader.read('note.txt')
    assert.equal(Buffer.from(bytes).toString(), 'hello')
    console.log('A new filesystem provider reopened note.txt')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
