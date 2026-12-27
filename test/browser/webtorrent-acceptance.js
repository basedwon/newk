// test/browser/webtorrent-acceptance.js

(() => {
  let runtime = null
  const trackerInput =
    document.querySelector('#tracker')
  const offerInput =
    document.querySelector('#offer')
  const output =
    document.querySelector('#output')
  const modeOutput =
    document.querySelector('#mode')
  const params =
    new URLSearchParams(location.search)
  const role = params.get('role') || 'manual'
  const auto = params.get('auto') === '1'
  const expectedPeer =
    params.get('expect') ||
    (role === 'seed' ? 'browser' : null)
  const state = {
    ready: false,
    role,
    auto,
    expectedPeer,
    status: 'booting',
    result: null,
    error: null,
  }

  window.__NEWK_WEBTORRENT_ACCEPTANCE__ =
    state

  let adapter = null
  let config = null

  function setState(status, value = null) {
    state.status = status
    state.error = null
    if (value != null)
      state.result = value
    document.body.dataset.status = status
    output.textContent =
      value == null
        ? status
        : JSON.stringify(value, null, 2)
  }

  function fail(err) {
    state.status = 'failed'
    state.error = err.message
    document.body.dataset.status = 'failed'
    output.textContent = JSON.stringify({
      error: err.message,
    }, null, 2)
  }

  async function requestJson(path, opts = {}) {
    const response = await fetch(path, {
      cache: 'no-store',
      ...opts,
      headers: {
        'content-type': 'application/json',
        ...(opts.headers || {}),
      },
    })
    if (response.status === 204)
      return null
    const value = await response.json()
    if (!response.ok) {
      throw new Error(
        value && value.error ||
        `Acceptance HTTP ${response.status}`,
      )
    }
    return value
  }

  async function waitForValue(
    path,
    accept,
    timeoutMs = 30000,
  ) {
    const started = performance.now()
    while (performance.now() - started <
      timeoutMs) {
      const value = await requestJson(path)
      if (value && accept(value))
        return value
      await new Promise(resolve => {
        setTimeout(resolve, 200)
      })
    }
    throw new Error(
      `Acceptance wait timed out after ${timeoutMs}ms`,
    )
  }

  function tracker() {
    const value = trackerInput.value.trim()
    if (!/^wss?:\/\//.test(value)) {
      throw new Error(
        'Enter an explicit ws:// or wss:// tracker',
      )
    }
    return value
  }

  function makePayload(size = 512 * 1024) {
    const bytes = new Uint8Array(size)
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = (i * 23 + 11) & 0xff
    return bytes
  }

  async function sha256(bytes) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      bytes,
    )
    return [...new Uint8Array(digest)]
      .map(value => {
        return value.toString(16).padStart(2, '0')
      })
      .join('')
  }

  async function newAdapter() {
    if (!runtime ||
        typeof runtime.createBrowserWebTorrent !==
          'function') {
      throw new Error(
        'Newk WebTorrent browser runtime did not load',
      )
    }
    return runtime.createBrowserWebTorrent({
      clientOpts: {
        tracker: true,
        dht: false,
        lsd: false,
        utPex: false,
      },
    })
  }

  async function destroyAdapter() {
    if (!adapter)
      return
    const current = adapter
    adapter = null
    await current.stop()
  }

  async function postResult(result) {
    return requestJson(config.result, {
      method: 'POST',
      body: JSON.stringify(result),
    })
  }

  async function monitorResult(offer) {
    const result = await waitForValue(
      config.result,
      value => {
        return value.revision ===
            offer.revision &&
          value.infoHash === offer.infoHash &&
          value.runtime === expectedPeer &&
          value.integrity === true
      },
      60000,
    )
    setState('seed-complete', {
      role: 'seed',
      runtime: 'browser',
      tracker: tracker(),
      expectedPeer,
      peerResult: result,
    })
    return result
  }

  async function seed() {
    await destroyAdapter()
    await requestJson(config.offer, {
      method: 'DELETE',
    })
    const announce = tracker()
    const payload = makePayload()
    const hash = await sha256(payload)
    adapter = await newAdapter()
    setState('seeding')

    const seeded = await adapter.seed(
      payload,
      {
        name: 'phase07-browser.bin',
        private: true,
        announce: [announce],
      },
    )
    const torrent = seeded.torrent

    const offer = {
      infoHash: torrent.infoHash,
      length: payload.length,
      files: torrent.files.map(file => ({
        path: file.path || file.name,
        size: Number(file.length || 0),
      })),
      sha256: hash,
    }
    const acceptedOffer = await requestJson(
      config.offer,
      {
        method: 'POST',
        body: JSON.stringify(offer),
      },
    )
    offerInput.value = JSON.stringify(
      acceptedOffer,
      null,
      2,
    )
    setState('seed-ready', {
      role: 'seed',
      runtime: 'browser',
      expectedPeer,
      webrtc: runtime.WebTorrentType.WEBRTC_SUPPORT,
      tracker: announce,
      offer: acceptedOffer,
    })

    if (auto) {
      monitorResult(acceptedOffer)
        .catch(fail)
    }
    return acceptedOffer
  }

  async function loadOffer() {
    const text = offerInput.value.trim()
    if (text)
      return JSON.parse(text)

    setState('waiting-offer')
    const offer = await waitForValue(
      config.offer,
      value => {
        return /^[0-9a-f]{40}$/.test(
          String(value.infoHash || ''),
        )
      },
    )
    offerInput.value = JSON.stringify(
      offer,
      null,
      2,
    )
    return offer
  }

  async function download() {
    await destroyAdapter()
    const announce = tracker()
    const offer = await loadOffer()
    const started = performance.now()
    adapter = await newAdapter()
    setState('downloading')

    const added = await adapter.add(
      offer.infoHash,
      {
        private: true,
        announce: [announce],
      },
    )
    const torrent = added.torrent
    if (torrent.files.length !== 1) {
      throw new Error(
        'Acceptance fixture requires one file',
      )
    }

    const bytes = await adapter.readFile(
      torrent,
    )
    const hash = await sha256(bytes)
    if (bytes.length !== Number(offer.length))
      throw new Error('Length mismatch')
    if (hash !== offer.sha256)
      throw new Error('SHA-256 mismatch')

    const elapsedMs =
      performance.now() - started
    const throughputMiBps =
      bytes.length / 1024 / 1024 /
      (elapsedMs / 1000)
    const result = {
      role: 'download',
      runtime: 'browser',
      revision: offer.revision,
      infoHash: offer.infoHash,
      integrity: true,
      bytes: bytes.length,
      elapsedMs:
        Math.round(elapsedMs * 100) / 100,
      throughputMiBps:
        Math.round(throughputMiBps * 100) /
        100,
    }

    await postResult(result)
    setState('complete', {
      ...result,
      webrtc: runtime.WebTorrentType.WEBRTC_SUPPORT,
      tracker: announce,
    })
    return result
  }

  async function init() {
    runtime = await import('/newk-webtorrent.js')
    if (typeof runtime.createBrowserWebTorrent !==
        'function' ||
        typeof runtime.WebTorrentType !== 'function') {
      throw new Error(
        'Newk WebTorrent browser module is incomplete',
      )
    }

    config = await requestJson('/config.json')
    trackerInput.value = config.tracker
    document.querySelector('#seed').disabled = false
    document.querySelector('#download').disabled = false
    modeOutput.textContent =
      `role=${role} auto=${auto ? 'yes' : 'no'}` +
      (expectedPeer
        ? ` expect=${expectedPeer}`
        : '')
    state.ready = true
    setState('ready', {
      ready: true,
      role,
      auto,
      expectedPeer,
      webrtc:
        runtime.WebTorrentType.WEBRTC_SUPPORT === true,
      tracker: config.tracker,
      note:
        'Acceptance tracker is local and loopback-only.',
    })

    if (!auto)
      return
    if (role === 'seed') {
      await seed()
      return
    }
    if (role === 'download') {
      await download()
      return
    }
    throw new Error(
      'Automatic mode requires role=seed or role=download',
    )
  }

  document.querySelector('#seed')
    .addEventListener('click', () => {
      seed().catch(fail)
    })

  document.querySelector('#download')
    .addEventListener('click', () => {
      download().catch(fail)
    })

  window.addEventListener(
    'beforeunload',
    () => {
      if (adapter)
        adapter.stop().catch(() => {})
    },
  )

  window.newkWebTorrentAcceptance = {
    seed,
    download,
    destroy: destroyAdapter,
    state,
  }

  init().catch(fail)
})()
