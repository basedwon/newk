// lib/transfer/torrent-metadata.js

const { sha1 } = require('@noble/hashes/sha1')
const {
  bytesToHex,
  concatBytes,
  isBytes,
  toBytes,
  utf8ToBytes,
} = require('../bytes')

const DEFAULT_PIECE_LENGTH = 256 * 1024

function encodeBytes(value) {
  const bytes = toBytes(value)
  return concatBytes([
    utf8ToBytes(`${bytes.length}:`),
    bytes,
  ])
}

function bencode(value) {
  if (Number.isSafeInteger(value))
    return utf8ToBytes(`i${value}e`)
  if (typeof value === 'string')
    return encodeBytes(utf8ToBytes(value))
  if (isBytes(value))
    return encodeBytes(value)
  if (Array.isArray(value)) {
    return concatBytes([
      utf8ToBytes('l'),
      ...value.map(bencode),
      utf8ToBytes('e'),
    ])
  }
  if (value && typeof value === 'object') {
    const entries = []
    for (const key of Object.keys(value).sort()) {
      entries.push(
        encodeBytes(utf8ToBytes(key)),
        bencode(value[key]),
      )
    }
    return concatBytes([
      utf8ToBytes('d'),
      ...entries,
      utf8ToBytes('e'),
    ])
  }
  throw new TypeError('Unsupported bencode value')
}

function normalizeName(value) {
  const name = String(value || 'newk.bin').trim()
  if (!name ||
      name === '.' ||
      name === '..' ||
      /[\\/\0]/.test(name)) {
    throw new Error('WebTorrent seed name must be one safe file name')
  }
  return name
}

function normalizePieceLength(value) {
  const pieceLength = value == null
    ? DEFAULT_PIECE_LENGTH
    : Number(value)
  if (!Number.isSafeInteger(pieceLength) || pieceLength <= 0) {
    throw new TypeError(
      'WebTorrent piece length must be a positive safe integer',
    )
  }
  return pieceLength
}

function pieceHashes(input, pieceLength) {
  const bytes = toBytes(input)
  const length = normalizePieceLength(pieceLength)
  const hashes = []

  for (let offset = 0; offset < bytes.length; offset += length) {
    hashes.push(
      sha1(bytes.subarray(
        offset,
        Math.min(offset + length, bytes.length),
      )),
    )
  }
  return concatBytes(hashes)
}

function splitPieceHashes(value) {
  const bytes = toBytes(value)
  const out = []
  for (let offset = 0; offset < bytes.length; offset += 20) {
    out.push(bytesToHex(
      bytes.subarray(offset, offset + 20),
    ))
  }
  return out
}

function createSingleFileTorrentDescriptor(input, opts = {}) {
  const bytes = toBytes(input)
  const pieceLength = normalizePieceLength(
    opts.pieceLength,
  )
  const name = normalizeName(opts.name)
  const hashes = pieceHashes(bytes, pieceLength)
  const info = {
    length: bytes.length,
    name,
    'piece length': pieceLength,
    pieces: hashes,
  }
  if (opts.private === true)
    info.private = 1

  const infoBuffer = bencode(info)
  const infoHashBuffer = sha1(infoBuffer)
  const infoHash = bytesToHex(infoHashBuffer)
  const torrentFile = bencode({ info })
  const parsedTorrent = {
    info,
    infoBuffer,
    infoHashBuffer,
    infoHash,
    name,
    announce: [],
    urlList: [],
    files: [{
      path: name,
      name,
      length: bytes.length,
      offset: 0,
    }],
    length: bytes.length,
    pieceLength,
    lastPieceLength:
      (bytes.length % pieceLength) || pieceLength,
    pieces: splitPieceHashes(hashes),
  }
  if (opts.private === true)
    parsedTorrent.private = true

  return {
    torrentFile,
    parsedTorrent,
  }
}

function createSingleFileTorrent(input, opts = {}) {
  return createSingleFileTorrentDescriptor(
    input,
    opts,
  ).torrentFile
}

module.exports = {
  DEFAULT_PIECE_LENGTH,
  bencode,
  createSingleFileTorrent,
  createSingleFileTorrentDescriptor,
  normalizeName,
  normalizePieceLength,
  pieceHashes,
  splitPieceHashes,
}
