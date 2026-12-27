// test/unit/browser/browser-entry-graph.test.js

const { expect } = require('chai')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../../../lib')
const ENTRY = path.join(ROOT, 'browser.js')
const FORBIDDEN = new Set([
  'buffer',
  'child_process',
  'crypto',
  'dgram',
  'events',
  'fs',
  'net',
  'path',
  'worker_threads',
])

function requires(file) {
  const text = fs.readFileSync(file, 'utf8')
  const out = []
  const pattern = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  let match

  while ((match = pattern.exec(text)))
    out.push(match[1])
  return out
}

function localTarget(file, request) {
  if (!request.startsWith('.'))
    return null
  const base = path.resolve(path.dirname(file), request)
  const target = fs.existsSync(base)
    ? base
    : `${base}.js`
  return fs.existsSync(target) &&
    fs.statSync(target).isFile()
    ? target
    : null
}

function walk(entry) {
  const pending = [entry]
  const seen = new Set()
  const forbidden = []

  while (pending.length) {
    const file = pending.pop()
    if (seen.has(file))
      continue
    seen.add(file)

    for (const request of requires(file)) {
      const root = request.startsWith('node:')
        ? request.slice(5)
        : request
      if (FORBIDDEN.has(root)) {
        forbidden.push({
          file: path.relative(ROOT, file),
          request,
        })
        continue
      }

      const target = localTarget(file, request)
      if (target)
        pending.push(target)
    }
  }

  return {
    files: [...seen],
    forbidden,
  }
}

describe('browser entry graph', () => {
  it('does not reach forbidden Node core modules', () => {
    const graph = walk(ENTRY)
    expect(graph.files.length).to.be.above(5)
    expect(graph.forbidden).to.deep.equal([])
  })
})
