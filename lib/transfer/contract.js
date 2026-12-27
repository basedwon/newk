// lib/transfer/contract.js

const ROUTE = Object.freeze({
  INLINE: 'inline',
  SESSION: 'session',
  WEBTORRENT: 'webtorrent',
})

const DEFAULT_INLINE_LIMIT = 64 * 1024
const DEFAULT_WEBTORRENT_MIN_BYTES = 1024 * 1024

function normalizeCapabilities(value = {}) {
  return {
    inline: value.inline !== false,
    session: value.session === true,
    webtorrent: value.webtorrent === true,
    streaming: value.streaming === true,
    resume: value.resume === true,
  }
}

function fileSize(file = {}) {
  const size = Number(file.size || 0)
  if (!Number.isSafeInteger(size) || size < 0)
    throw new TypeError('Transfer file size must be a safe integer')
  return size
}

class TransferContract {
  constructor(opts = {}) {
    this.inlineLimit = opts.inlineLimit == null
      ? DEFAULT_INLINE_LIMIT
      : Number(opts.inlineLimit)
    this.webtorrentMinBytes =
      opts.webtorrentMinBytes == null
        ? DEFAULT_WEBTORRENT_MIN_BYTES
        : Number(opts.webtorrentMinBytes)
  }
  capabilities(value = {}) {
    return normalizeCapabilities(value)
  }
  supports(route, local, remote, opts = {}) {
    const left = this.capabilities(local)
    const right = this.capabilities(remote)
    const size = fileSize(opts.file || {})

    if (route === ROUTE.INLINE) {
      return left.inline &&
        right.inline &&
        (size <= this.inlineLimit ||
          opts.allowLargeInline === true)
    }
    if (route === ROUTE.SESSION)
      return left.session && right.session
    if (route === ROUTE.WEBTORRENT) {
      return left.webtorrent &&
        right.webtorrent &&
        opts.allowSwarm === true
    }
    return false
  }
  select(file = {}, local = {}, remote = {}, opts = {}) {
    const size = fileSize(file)
    const forced = opts.route || null
    const context = {
      ...opts,
      file: {
        ...file,
        size,
      },
    }

    if (forced) {
      if (!Object.values(ROUTE).includes(forced)) {
        throw new Error(
          `Unknown transfer route: ${forced}`,
        )
      }
      if (!this.supports(
        forced,
        local,
        remote,
        context,
      )) {
        throw new Error(
          `Transfer route unavailable: ${forced}`,
        )
      }
      return {
        route: forced,
        reason: 'explicit',
        size,
      }
    }

    if (this.supports(
      ROUTE.INLINE,
      local,
      remote,
      context,
    )) {
      return {
        route: ROUTE.INLINE,
        reason: 'small-inline',
        size,
      }
    }

    const webtorrentCandidate =
      size >= this.webtorrentMinBytes &&
      opts.preferWebtorrent === true &&
      this.supports(
        ROUTE.WEBTORRENT,
        local,
        remote,
        context,
      )

    if (webtorrentCandidate) {
      return {
        route: ROUTE.WEBTORRENT,
        reason: 'large-webtorrent-opt-in',
        size,
      }
    }

    if (this.supports(
      ROUTE.SESSION,
      local,
      remote,
      context,
    )) {
      return {
        route: ROUTE.SESSION,
        reason: 'private-session-default',
        size,
      }
    }

    throw new Error('No compatible transfer route')
  }
}

module.exports = TransferContract
module.exports.TransferContract = TransferContract
module.exports.ROUTE = ROUTE
module.exports.normalizeCapabilities = normalizeCapabilities
module.exports.DEFAULT_INLINE_LIMIT = DEFAULT_INLINE_LIMIT
module.exports.DEFAULT_WEBTORRENT_MIN_BYTES =
  DEFAULT_WEBTORRENT_MIN_BYTES
