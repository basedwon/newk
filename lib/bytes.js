// lib/bytes.js

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function isBytes(value) {
  if (value == null)
    return false
  if (value instanceof Uint8Array)
    return true
  if (typeof ArrayBuffer === 'undefined')
    return false
  if (value instanceof ArrayBuffer)
    return true
  return ArrayBuffer.isView(value)
}

function utf8ToBytes(value = '') {
  const text = String(value)
  if (typeof TextEncoder !== 'undefined')
    return new TextEncoder().encode(text)

  const out = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)

    if (code >= 0xd800 &&
        code <= 0xdbff &&
        i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 +
          ((code - 0xd800) << 10) +
          (next - 0xdc00)
        i += 1
      }
    }

    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(
        0xc0 | (code >> 6),
        0x80 | (code & 0x3f),
      )
    } else if (code < 0x10000) {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }

  return Uint8Array.from(out)
}

function bytesToText(value) {
  const bytes = toBytes(value)
  if (typeof TextDecoder !== 'undefined')
    return new TextDecoder().decode(bytes)

  let out = ''
  for (const byte of bytes)
    out += String.fromCharCode(byte)
  return decodeURIComponent(escape(out))
}

function hexToBytes(value = '') {
  const text = String(value || '').replace(/^0x/, '')
  if (text.length % 2 || !/^[0-9a-f]*$/i.test(text))
    throw new Error('Invalid hex byte string')

  const out = new Uint8Array(text.length / 2)
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16)
  return out
}

function bytesToHex(value) {
  const bytes = toBytes(value)
  let out = ''
  for (const byte of bytes)
    out += byte.toString(16).padStart(2, '0')
  return out
}

function base64ToBytes(value = '') {
  const text = String(value || '')
    .replace(/\s+/g, '')
    .replace(/=+$/, '')
  if (!text)
    return new Uint8Array(0)

  const out = []
  let bits = 0
  let bitCount = 0

  for (const char of text) {
    const index = BASE64.indexOf(char)
    if (index < 0)
      throw new Error('Invalid base64 byte string')

    bits = (bits << 6) | index
    bitCount += 6
    if (bitCount >= 8) {
      bitCount -= 8
      out.push((bits >> bitCount) & 0xff)
    }
  }

  return Uint8Array.from(out)
}

function bytesToBase64(value) {
  const bytes = toBytes(value)
  let out = ''

  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const hasB = i + 1 < bytes.length
    const hasC = i + 2 < bytes.length
    const b = hasB ? bytes[i + 1] : 0
    const c = hasC ? bytes[i + 2] : 0
    const chunk = (a << 16) | (b << 8) | c

    out += BASE64[(chunk >> 18) & 0x3f]
    out += BASE64[(chunk >> 12) & 0x3f]
    out += hasB
      ? BASE64[(chunk >> 6) & 0x3f]
      : '='
    out += hasC
      ? BASE64[chunk & 0x3f]
      : '='
  }

  return out
}

function toBytes(value, encoding = 'utf8') {
  if (value == null)
    return new Uint8Array(0)
  if (value instanceof Uint8Array) {
    return new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength,
    )
  }
  if (typeof ArrayBuffer !== 'undefined' &&
      value instanceof ArrayBuffer) {
    return new Uint8Array(value)
  }
  if (typeof ArrayBuffer !== 'undefined' &&
      ArrayBuffer.isView(value)) {
    return new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength,
    )
  }
  if (Array.isArray(value))
    return Uint8Array.from(value)
  if (value && Array.isArray(value.data))
    return Uint8Array.from(value.data)

  if (typeof value === 'string') {
    if (encoding === 'hex')
      return hexToBytes(value)
    if (encoding === 'base64')
      return base64ToBytes(value)
    return utf8ToBytes(value)
  }

  return utf8ToBytes(String(value))
}

function concatBytes(values = []) {
  const chunks = values.map(value => toBytes(value))
  const size = chunks.reduce((sum, chunk) => {
    return sum + chunk.byteLength
  }, 0)
  const out = new Uint8Array(size)
  let offset = 0

  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }

  return out
}

function writeUint32BE(
  value,
  out = new Uint8Array(4),
  offset = 0,
) {
  const number = Number(value) >>> 0
  out[offset] = number >>> 24
  out[offset + 1] = number >>> 16
  out[offset + 2] = number >>> 8
  out[offset + 3] = number
  return out
}

function readUint32BE(value, offset = 0) {
  const bytes = toBytes(value)
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0
}

module.exports = {
  isBytes,
  toBytes,
  concatBytes,
  utf8ToBytes,
  bytesToText,
  hexToBytes,
  bytesToHex,
  base64ToBytes,
  bytesToBase64,
  writeUint32BE,
  readUint32BE,
}
