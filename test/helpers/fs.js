// test/helpers/fs.js
const fs = require('fs')
const path = require('path')
const os = require('os')

async function makeTempDir(prefix = 'newk-test-') {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix))
}

async function copyDir(src, dst) {
  await fs.promises.mkdir(dst, { recursive: true })
  const items = await fs.promises.readdir(src, { withFileTypes: true })
  for (const item of items) {
    const from = path.join(src, item.name)
    const to = path.join(dst, item.name)
    if (item.isDirectory()) {
      await copyDir(from, to)
      continue
    }
    await fs.promises.copyFile(from, to)
  }
}

module.exports = {
  makeTempDir,
  copyDir,
}
