// lib/transfer/webtorrent-compat.js

const WEBTORRENT_VERSION = '2.8.5'

const WEBTORRENT_COMPAT = Object.freeze({
  '@thaunknown/simple-peer': '10.1.1',
  '@thaunknown/simple-websocket': '9.1.4',
  '@thaunknown/thirty-two': '1.0.5',
  'create-torrent': '6.1.0',
  'magnet-uri': '7.0.7',
  'parse-torrent': '11.0.18',
  'uint8-util': '2.2.6',
})

function webTorrentOverrides() {
  return {
    webtorrent: {
      ...WEBTORRENT_COMPAT,
    },
  }
}

module.exports = {
  WEBTORRENT_VERSION,
  WEBTORRENT_COMPAT,
  webTorrentOverrides,
}
