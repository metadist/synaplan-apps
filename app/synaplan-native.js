/*
 * synaplan-native.js — app-owned native bootstrap + Server settings (Epic 3 §3.0)
 *
 * Lives ENTIRELY in the synaplan-apps repo (zero blast radius in the public
 * synaplan submodule). build.sh injects it as the FIRST <script> in the bundled
 * dist/index.html, so it runs before the SPA's deferred ES module.
 *
 * Responsibilities:
 *   1. Resolve the configured server URL synchronously (localStorage) and expose
 *      it to the SPA bootstrap via window.__SYNAPLAN_API_BASE_URL__, which the
 *      submodule reads in main.ts / nativeRuntime.ts (the single seam, §3.1).
 *      Falls back to the build default (window.__SYNAPLAN_API_BASE_URL_DEFAULT__,
 *      stamped by build.sh) → DEFAULT_SERVER_URL on a fresh install.
 *   2. Expose an app-owned control surface via window.SynaplanServer
 *      (get/getDefault/save/reset/open/reload). The user-facing UI to change the
 *      server lives INSIDE the SPA (Settings, and Admin → App server for admins),
 *      which calls this API. There is intentionally NO always-on floating gear
 *      anymore. `save()`/`reset()` only VALIDATE + PERSIST — they deliberately do
 *      NOT reload the WebView themselves, so the SPA gets a chance to run its own
 *      cleanup first (signing the user out of every server, since a server change
 *      always requires a fresh login). The SPA calls the separate `reload()`
 *      method once that cleanup is done.
 *   3. RECOVERY ONLY: auto-open a minimal app-owned overlay when the configured
 *      server is unreachable, so the user can always fix a wrong URL or reset to
 *      the default even when the SPA (and thus its Settings UI) can't load. This
 *      overlay is a self-contained flow that persists + reloads immediately on
 *      its own (see `openOverlay()` below) — it does NOT go through
 *      `window.SynaplanServer.save()/reset()`, so it is unaffected by the
 *      persist/reload split above.
 *   4. Own the native launch screen: hide it as soon as the SPA has painted, with
 *      a hard ceiling as a safety net. The launch screen is configured with
 *      `launchAutoHide: false` and the updater's `autoSplashscreen` is not used,
 *      so this file is the single place that takes it down.
 *   5. On the first launch of a binary (fresh install, native update), keep the
 *      launch screen up for a bounded moment while the updater fetches a web
 *      bundle published since the binary was built, and apply that bundle
 *      before the stale builtin SPA is ever shown (see `initFirstLaunchOtaApply`).
 *
 * Notes:
 *   - The server URL is NOT a secret, and the bootstrap must read it
 *     synchronously before the SPA runs — localStorage (persistent in the
 *     capacitor://localhost / https://localhost WebView origin) is the right
 *     tool. The sensitive Bearer token stays in secure storage (Keychain /
 *     Keystore), keyed per server by the submodule (nativeAuth.ts).
 *   - Plain dependency-free ES5-ish JS on purpose: no build step, no imports, so
 *     it can run before the module SPA and never breaks the "runs first" rule.
 */
;(function () {
  'use strict'

  // Production default. A build can override this (e.g. a dev/staging device build
  // pointed at a LAN backend) via window.__SYNAPLAN_API_BASE_URL_DEFAULT__, stamped
  // by build.sh from $SYNAPLAN_API_BASE_URL. A user choice in localStorage always
  // wins over this; this is only the "fresh install" fallback.
  var DEFAULT_SERVER_URL = 'https://web.synaplan.com'
  try {
    var buildDefault = window.__SYNAPLAN_API_BASE_URL_DEFAULT__
    if ('string' === typeof buildDefault && '' !== buildDefault.replace(/^\s+|\s+$/g, '')) {
      DEFAULT_SERVER_URL = buildDefault.replace(/^\s+|\s+$/g, '').replace(/\/+$/, '')
    }
  } catch (e) {
    /* keep production default */
  }
  var STORAGE_KEY = 'synaplan.serverUrl'
  var GLOBAL_KEY = '__SYNAPLAN_API_BASE_URL__'
  var PROBE_PATH = '/api/v1/config/runtime'
  var PROBE_TIMEOUT_MS = 8000

  // Only act inside the native shell. The shell appends this UA marker (Epic 2);
  // on the plain web deployment we must be a complete no-op.
  function isNativeShell() {
    try {
      if (navigator.userAgent.indexOf('Synaplan Mobile') !== -1) return true
    } catch (e) {
      /* fall through to the origin check */
    }
    // The WebView origin is enough when the appended User-Agent is missing.
    // iOS serves the bundle from capacitor://localhost, Android from
    // https://localhost with no port. A dev server on another port is not this.
    try {
      var protocol = window.location.protocol
      if (protocol === 'capacitor:' || protocol === 'ionic:') return true
      if (
        protocol === 'https:' &&
        window.location.hostname === 'localhost' &&
        !window.location.port
      ) {
        return true
      }
    } catch (e2) {
      /* not a browser */
    }
    return false
  }

  // Normalize user input: trim, default to https:// when no scheme is given,
  // keep an explicit http:// (local dev), strip a trailing slash. Returns '' for
  // anything that isn't a usable absolute URL.
  function normalizeUrl(raw) {
    if (!raw) return ''
    var value = String(raw).trim()
    if (value === '') return ''
    if (!/^https?:\/\//i.test(value)) {
      value = 'https://' + value
    }
    try {
      var u = new URL(value)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      // Drop trailing slash on the path; keep host/port.
      var out = u.origin + u.pathname.replace(/\/+$/, '')
      return out.replace(/\/+$/, '')
    } catch (e) {
      return ''
    }
  }

  function getStoredUrl() {
    try {
      var v = window.localStorage.getItem(STORAGE_KEY)
      return v ? normalizeUrl(v) : ''
    } catch (e) {
      return ''
    }
  }

  function resolveServerUrl() {
    return getStoredUrl() || DEFAULT_SERVER_URL
  }

  // ── Splash screen ownership (native only) ───────────────────────────────────
  // The launch screen is configured with `launchAutoHide: false`, so it stays up
  // until something hides it — and this file is the only thing that does.
  //
  // The updater's `autoSplashscreen` is deliberately NOT used: it hides from
  // `sendReadyToJs()`, i.e. only after the OTA update check has returned, and on a
  // cold start the plugin never shows the splash itself, so it never arms its own
  // `autoSplashscreenTimeout` either. A slow or unreachable update server then
  // held the launch screen for the whole check (up to `responseTimeout`, 20s) even
  // though the SPA behind it was fully interactive.
  //
  // Ownership is bounded twice over: hide on the SPA's first paint, and hide
  // anyway once SPLASH_MAX_WAIT_MS has elapsed. A failure anywhere in this file
  // or in the SPA can therefore never leave the user stuck on the splash.
  var SPLASH_MAX_WAIT_MS = 5000
  var splashHidden = false
  var splashObserver = null
  // Set once the SPA has painted / the ceiling has elapsed while a first-launch
  // OTA hold (below) kept the launch screen up; releasing the hold then hides.
  var splashPaintSeen = false
  var splashCeilingElapsed = false

  function stopSplashObserver() {
    if (!splashObserver) return
    try {
      splashObserver.disconnect()
    } catch (e) {
      /* ignore */
    }
    splashObserver = null
  }

  function hideSplash() {
    if (splashHidden) return
    splashHidden = true
    stopSplashObserver()
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var splash = plugins && plugins.SplashScreen
      if (!splash || typeof splash.hide !== 'function') return
      splash.hide({ fadeOutDuration: 200 })
    } catch (e) {
      /* best-effort: a missing plugin must never keep the app from running */
    }
  }

  // The SPA mounts into #app, so its first element child is the first frame the
  // user could actually see. One rAF defers the fade-out until that frame is on
  // screen — hiding earlier would flash the empty page.
  function initSplashPaintWatch() {
    try {
      var isPainted = function () {
        var root = document.getElementById('app')
        return !!(root && root.firstElementChild)
      }
      var hideAfterPaint = function () {
        stopSplashObserver()
        splashPaintSeen = true
        // A first-launch OTA hold hides when it ends (or reloads into the new
        // bundle, whose own bootstrap hides on its first paint).
        if (otaHoldActive) return
        if ('function' === typeof window.requestAnimationFrame) {
          window.requestAnimationFrame(hideSplash)
        } else {
          hideSplash()
        }
      }
      if (isPainted()) {
        hideAfterPaint()
        return
      }
      if ('function' !== typeof MutationObserver) return
      splashObserver = new MutationObserver(function () {
        if (isPainted()) hideAfterPaint()
      })
      splashObserver.observe(document.documentElement, { childList: true, subtree: true })
    } catch (e) {
      /* the SPLASH_MAX_WAIT_MS ceiling below stays as the guarantee */
    }
  }

  // ── First launch of a binary: apply a waiting OTA bundle first ──────────────
  // A store binary ships the web bundle it was built with. Fixes published over
  // the air since then are downloaded by the updater at launch and, in its
  // `atBackground` mode, activated only when the app next moves to the
  // background. A fresh install (and the first launch after a native update,
  // which resets to the builtin bundle) therefore ran the stale builtin SPA
  // once — including a sign-in that the OTA had already repaired.
  //
  // On that one launch the launch screen stays up a little longer: until the
  // updater reports that nothing is waiting or the download failed, or until
  // the downloaded bundle is pending, in which case it is applied right away
  // while the launch screen still covers the page. Every later launch of the
  // same binary is untouched (the native version is remembered), so a launch
  // never waits for the network outside this one window, and a running session
  // is never reloaded — only a launch screen is.
  //
  // Bounded twice over: the update check has OTA_FIRST_LAUNCH_CHECK_MS to answer,
  // and a download that has started has OTA_FIRST_LAUNCH_APPLY_MS in total. Both
  // ceilings hand over to the builtin bundle; a download that finishes later
  // still installs at the next background, exactly as before.
  var OTA_SEEN_NATIVE_KEY = 'synaplan.ota.nativeSeen'
  var OTA_FIRST_LAUNCH_CHECK_MS = 4000
  var OTA_FIRST_LAUNCH_APPLY_MS = 12000
  var OTA_PENDING_POLL_MS = 500
  var otaHoldActive = false
  var otaDownloadStarted = false
  var otaHoldTimers = []

  function getUpdaterPlugin() {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var updater = plugins && plugins.CapacitorUpdater
      if (
        !updater ||
        typeof updater.current !== 'function' ||
        typeof updater.addListener !== 'function' ||
        typeof updater.reload !== 'function'
      ) {
        return null
      }
      return updater
    } catch (e) {
      return null
    }
  }

  function readSeenNative() {
    try {
      return String(window.localStorage.getItem(OTA_SEEN_NATIVE_KEY) || '')
    } catch (e) {
      return ''
    }
  }

  function rememberSeenNative(version) {
    try {
      window.localStorage.setItem(OTA_SEEN_NATIVE_KEY, version)
    } catch (e) {
      /* without storage the hold simply repeats on the next launch */
    }
  }

  function clearOtaHoldTimers() {
    for (var i = 0; i < otaHoldTimers.length; i++) {
      try {
        clearTimeout(otaHoldTimers[i])
      } catch (e) {
        /* ignore */
      }
    }
    otaHoldTimers = []
  }

  // Hand over to the bundle that is loaded: hide now if the SPA has painted (or
  // the ceiling has passed) meanwhile, otherwise the paint watch takes over.
  function releaseOtaHold() {
    if (!otaHoldActive) return
    otaHoldActive = false
    clearOtaHoldTimers()
    if (splashPaintSeen || splashCeilingElapsed) hideSplash()
  }

  function initFirstLaunchOtaApply() {
    var updater = getUpdaterPlugin()
    if (!updater) return

    // Hold provisionally: current() answers within milliseconds, long before
    // the SPA's module has loaded and painted. Both ceilings are armed before
    // anything that could throw, so the hold can never outlive them.
    otaHoldActive = true
    otaDownloadStarted = false
    try {
      otaHoldTimers.push(
        setTimeout(function () {
          if (!otaDownloadStarted) releaseOtaHold()
        }, OTA_FIRST_LAUNCH_CHECK_MS)
      )
      otaHoldTimers.push(setTimeout(releaseOtaHold, OTA_FIRST_LAUNCH_APPLY_MS))
    } catch (e) {
      releaseOtaHold()
      return
    }

    // The updater has set the downloaded bundle as the pending one; reload()
    // applies it and destroys this JavaScript context. The launch screen stays
    // up across the reload and the new bundle's bootstrap hides it on its first
    // paint. A reload that fails hands over to the builtin bundle. Until
    // current() has confirmed the first launch, a ready bundle is only noted:
    // a later launch is never reloaded.
    var firstLaunchConfirmed = false
    var applyWhenConfirmed = false
    var reloadStarted = false
    var applyNow = function () {
      if (!otaHoldActive || reloadStarted) return
      if (!firstLaunchConfirmed) {
        applyWhenConfirmed = true
        return
      }
      reloadStarted = true
      clearOtaHoldTimers()
      var settle = function () {
        releaseOtaHold()
      }
      try {
        Promise.resolve(updater.reload()).then(settle, settle)
      } catch (e) {
        settle()
      }
    }
    var onSettled = function () {
      releaseOtaHold()
    }

    // The updater starts its check natively while the WebView is still
    // loading, so the events for a check that has already concluded are gone
    // by the time the listeners below exist. The pending bundle and the
    // server's answer are therefore asked for directly as well.
    var pendingBundle = function () {
      if (typeof updater.getNextBundle !== 'function') return Promise.resolve(null)
      return Promise.resolve(updater.getNextBundle()).then(
        function (next) {
          return next && next.id && next.id !== 'builtin' ? next : null
        },
        function () {
          return null
        }
      )
    }
    var pollPending = function () {
      if (!otaHoldActive) return
      pendingBundle().then(function (next) {
        if (!otaHoldActive) return
        if (next) {
          applyNow()
          return
        }
        otaHoldTimers.push(setTimeout(pollPending, OTA_PENDING_POLL_MS))
      })
    }
    // Nothing newer on the server (or no answer): nothing to wait for. A newer
    // bundle: the updater is downloading it in the background; wait for it to
    // become pending, within the apply ceiling.
    var askServer = function () {
      if (typeof updater.getLatest !== 'function') return
      Promise.resolve(updater.getLatest()).then(
        function (latest) {
          if (!otaHoldActive) return
          var downloadable =
            !!latest &&
            typeof latest.url === 'string' &&
            latest.url !== '' &&
            !latest.error &&
            !latest.breaking &&
            !latest.major &&
            latest.kind !== 'up_to_date' &&
            latest.kind !== 'blocked'
          if (!downloadable) {
            releaseOtaHold()
            return
          }
          otaDownloadStarted = true
          pollPending()
        },
        function () {
          releaseOtaHold()
        }
      )
    }

    try {
      updater.addListener('download', function () {
        otaDownloadStarted = true
      })
      updater.addListener('updateAvailable', applyNow)
      updater.addListener('noNeedUpdate', onSettled)
      updater.addListener('downloadFailed', onSettled)
      updater.addListener('updateFailed', onSettled)
    } catch (e) {
      releaseOtaHold()
      return
    }

    try {
      Promise.resolve(updater.current()).then(function (info) {
        var bundle = info && info.bundle
        var native = String((info && info.native) || '')
        var builtin = !bundle || !bundle.id || bundle.id === 'builtin'
        var firstLaunch = native !== '' && readSeenNative() !== native
        if (native !== '') rememberSeenNative(native)
        if (!builtin || !firstLaunch) {
          releaseOtaHold()
          return
        }
        firstLaunchConfirmed = true
        if (applyWhenConfirmed) {
          applyNow()
          return
        }
        // An event may already have ended the hold while current() was in flight.
        if (!otaHoldActive) return
        pendingBundle().then(function (next) {
          if (!otaHoldActive) return
          if (next) {
            applyNow()
            return
          }
          askServer()
        })
      }, onSettled)
    } catch (e) {
      releaseOtaHold()
    }
  }

  // ── 1. Synchronous bootstrap: expose the resolved server to the SPA ─────────
  if (isNativeShell()) {
    // FIRST, before any other native initialization: arm the ceiling. Everything
    // below may throw; the launch screen must come down regardless. A
    // first-launch OTA hold defers this once; its own ceilings then hide.
    try {
      setTimeout(function () {
        splashCeilingElapsed = true
        if (otaHoldActive) return
        hideSplash()
      }, SPLASH_MAX_WAIT_MS)
    } catch (e) {
      /* ignore */
    }
    try {
      window[GLOBAL_KEY] = resolveServerUrl()
    } catch (e) {
      /* leave SPA to fall back to its compiled default */
    }
  }

  // Validate a candidate server by probing its PUBLIC runtime-config endpoint.
  // Resolves with {ok:true} only for a reachable Synaplan server (200 + JSON
  // object). No auth, no cookies — this is the same public endpoint the app
  // reads for branding.
  function probeServer(url) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    var timer = setTimeout(function () {
      if (controller) controller.abort()
    }, PROBE_TIMEOUT_MS)

    return fetch(url + PROBE_PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    })
      .then(function (res) {
        if (!res.ok) return { ok: false, error: 'HTTP ' + res.status }
        return res
          .json()
          .then(function (body) {
            if (body && typeof body === 'object') return { ok: true }
            return { ok: false, error: 'Not a Synaplan server (unexpected response).' }
          })
          .catch(function () {
            return { ok: false, error: 'Not a Synaplan server (invalid JSON).' }
          })
      })
      .catch(function (err) {
        var msg =
          err && err.name === 'AbortError'
            ? 'Server did not respond in time.'
            : 'Server unreachable.'
        return { ok: false, error: msg }
      })
      .then(function (result) {
        clearTimeout(timer)
        return result
      })
  }

  // Persist a validated server. Callers that go through `window.SynaplanServer`
  // (the SPA) are responsible for reloading themselves (see the API object
  // below) once their own cleanup has run; the vanilla recovery overlay below
  // reloads immediately since it has no SPA-side state to clean up.
  function saveServer(url) {
    try {
      window.localStorage.setItem(STORAGE_KEY, url)
    } catch (e) {
      /* non-fatal: in-memory global is already set for this session */
    }
  }

  function resetServer() {
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch (e) {
      /* ignore */
    }
  }

  function reload() {
    try {
      window.location.reload()
    } catch (e) {
      /* ignore */
    }
  }

  // ── Lock the viewport: the native app must NEVER zoom ───────────────────────
  // iOS auto-zooms when focusing an input whose font-size < 16px, and pinch-zoom
  // is undesirable in a native shell. The submodule's index.html viewport meta
  // intentionally allows zoom on the plain web deployment, so we override it ONLY
  // inside the native shell (zero blast radius in the public submodule) by adding
  // maximum-scale=1 + user-scalable=no. WKWebView and the Android WebView both
  // honor a viewport meta updated after DOMContentLoaded.
  // `interactive-widget=overlays-content`: on Android the soft keyboard OVERLAYS
  // the content (the layout viewport keeps full height) to match iOS's
  // Keyboard.resize = 'none'. The bootstrap publishes the keyboard overlap as
  // `--keyboard-inset-height` (see initKeyboardInsetBridge below), which the SPA
  // subtracts from its content column (the shrink model). Android also needs
  // Keyboard.resizeOnFullScreen = false and windowSoftInputMode=adjustNothing —
  // otherwise the WebView shrinks/pans; `layoutShrinkPx()` subtracts any shrink
  // an OEM WebView still applies so the page is never lifted twice.
  var LOCKED_VIEWPORT =
    'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, ' +
    'viewport-fit=cover, interactive-widget=overlays-content'

  function enforceNoZoomViewport() {
    try {
      var metas = document.querySelectorAll('meta[name="viewport"]')
      if (!metas || metas.length === 0) {
        var head = document.head || document.getElementsByTagName('head')[0]
        if (!head) return
        var meta = document.createElement('meta')
        meta.setAttribute('name', 'viewport')
        meta.setAttribute('content', LOCKED_VIEWPORT)
        head.appendChild(meta)
        return
      }
      for (var i = 0; i < metas.length; i++) {
        if (metas[i].getAttribute('content') !== LOCKED_VIEWPORT) {
          metas[i].setAttribute('content', LOCKED_VIEWPORT)
        }
      }
    } catch (e) {
      /* best-effort: never block the app */
    }
  }

  // ── 2/3. App-owned Server settings overlay (vanilla DOM, isolated styles) ───
  // Used only as the RECOVERY surface (auto-opened on an unreachable server) and
  // when the SPA explicitly calls window.SynaplanServer.open(). The primary,
  // user-facing way to change the server lives in the SPA (Admin → App server).
  var OVERLAY_ID = 'synaplan-server-overlay'

  function el(tag, attrs, text) {
    var node = document.createElement(tag)
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k])
      }
    }
    if (text != null) node.textContent = text
    return node
  }

  function closeOverlay() {
    var existing = document.getElementById(OVERLAY_ID)
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
  }

  function openOverlay(opts) {
    opts = opts || {}
    closeOverlay()

    // The overlay hangs off <body>, not off #app, so the paint watch above never
    // sees it. Without this the recovery flow would sit invisibly behind the
    // launch screen whenever the configured server is unreachable. Releasing a
    // first-launch OTA hold at the same time prevents a late OTA bundle from
    // reloading the WebView while the user is editing the server address.
    releaseOtaHold()
    hideSplash()

    var current = resolveServerUrl()

    var root = el('div', { id: OVERLAY_ID })
    root.setAttribute(
      'style',
      'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);' +
        'display:flex;align-items:center;justify-content:center;' +
        'padding:max(env(safe-area-inset-top,0px),24px) 24px ' +
        'calc(max(env(safe-area-inset-bottom,0px),24px) + var(--keyboard-inset-height,0px));' +
        'overflow-y:auto;' +
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;'
    )

    var card = el('div')
    card.setAttribute(
      'style',
      'background:#fff;color:#111;max-width:420px;width:100%;border-radius:14px;' +
        'box-shadow:0 12px 40px rgba(0,0,0,.3);padding:22px;box-sizing:border-box;margin:auto;'
    )

    card.appendChild(
      (function () {
        var h = el('div', null, 'Server')
        h.setAttribute('style', 'font-size:18px;font-weight:700;margin:0 0 4px;')
        return h
      })()
    )
    card.appendChild(
      (function () {
        var p = el(
          'div',
          null,
          'Choose which Synaplan server this app connects to. The default is ' +
            DEFAULT_SERVER_URL +
            '.'
        )
        p.setAttribute('style', 'font-size:13px;color:#555;margin:0 0 14px;line-height:1.4;')
        return p
      })()
    )

    if (opts.message) {
      var banner = el('div', null, opts.message)
      banner.setAttribute(
        'style',
        'background:#fee2e2;color:#991b1b;border:1px solid #fecaca;border-radius:8px;' +
          'padding:9px 11px;font-size:13px;margin:0 0 14px;'
      )
      card.appendChild(banner)
    }

    var input = el('input', {
      type: 'url',
      inputmode: 'url',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      placeholder: DEFAULT_SERVER_URL,
      value: current,
    })
    input.setAttribute(
      'style',
      'width:100%;box-sizing:border-box;padding:11px 12px;font-size:15px;border:1px solid #cbd5e1;' +
        'border-radius:9px;outline:none;margin:0 0 6px;'
    )
    card.appendChild(input)

    var status = el('div', null, '')
    status.setAttribute('style', 'min-height:18px;font-size:12.5px;margin:0 0 14px;color:#555;')
    card.appendChild(status)

    function setStatus(text, kind) {
      status.textContent = text || ''
      status.style.color = kind === 'error' ? '#b91c1c' : kind === 'ok' ? '#15803d' : '#555'
    }

    var row = el('div')
    row.setAttribute('style', 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;')

    var resetBtn = el('button', { type: 'button' }, 'Reset to default')
    resetBtn.setAttribute(
      'style',
      'margin-right:auto;padding:10px 12px;font-size:14px;border:none;background:transparent;' +
        'color:#475569;cursor:pointer;border-radius:9px;'
    )

    var cancelBtn = el('button', { type: 'button' }, 'Cancel')
    cancelBtn.setAttribute(
      'style',
      'padding:10px 14px;font-size:14px;border:1px solid #cbd5e1;background:#fff;color:#111;' +
        'cursor:pointer;border-radius:9px;'
    )

    var saveBtn = el('button', { type: 'button' }, 'Save')
    saveBtn.setAttribute(
      'style',
      'padding:10px 18px;font-size:14px;border:none;background:#003fc7;color:#fff;cursor:pointer;' +
        'border-radius:9px;font-weight:600;'
    )

    // Cancel is hidden when the overlay was auto-opened on an unreachable server
    // (there is nothing usable to go back to).
    if (opts.dismissable === false) {
      cancelBtn.style.display = 'none'
    }

    function busy(on) {
      saveBtn.disabled = on
      resetBtn.disabled = on
      saveBtn.style.opacity = on ? '0.6' : '1'
    }

    saveBtn.addEventListener('click', function () {
      var normalized = normalizeUrl(input.value)
      if (!normalized) {
        setStatus('Please enter a valid URL (e.g. https://web.synaplan.com).', 'error')
        return
      }
      busy(true)
      setStatus('Checking server…', 'info')
      probeServer(normalized).then(function (result) {
        if (result.ok) {
          setStatus('Connected. Reloading…', 'ok')
          saveServer(normalized)
          reload()
        } else {
          busy(false)
          setStatus(result.error || 'Could not reach that server.', 'error')
        }
      })
    })

    resetBtn.addEventListener('click', function () {
      busy(true)
      setStatus('Resetting…', 'info')
      resetServer()
      reload()
    })

    cancelBtn.addEventListener('click', function () {
      closeOverlay()
    })

    row.appendChild(resetBtn)
    row.appendChild(cancelBtn)
    row.appendChild(saveBtn)
    card.appendChild(row)
    root.appendChild(card)
    document.body.appendChild(root)

    setTimeout(function () {
      try {
        input.focus()
      } catch (e) {
        /* ignore */
      }
    }, 50)
  }

  // Epic 10.1: visible environment indicator for non-prod builds. build.sh stamps
  // window.__SYNAPLAN_ENV__ (+ version/build) into the bundle; prod shows nothing.
  function mountEnvBadge() {
    try {
      var env = window.__SYNAPLAN_ENV__
      if (!env || env === 'prod') return
      if (document.getElementById('synaplan-env-badge')) return
      var version = window.__SYNAPLAN_APP_VERSION__ || ''
      var build = window.__SYNAPLAN_BUILD__ || ''
      var label = String(env).toUpperCase()
      if (version) label += ' \u00b7 ' + version + (build ? ' (' + build + ')' : '')
      var badge = el('div', { id: 'synaplan-env-badge' }, label)
      badge.setAttribute(
        'style',
        'position:fixed;top:env(safe-area-inset-top,0px);left:50%;transform:translateX(-50%);' +
          'z-index:2147483645;background:#b91c1c;color:#fff;font:600 11px/1.5 -apple-system,' +
          'BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;padding:2px 12px;' +
          'border-radius:0 0 9px 9px;letter-spacing:.4px;opacity:.92;pointer-events:none;' +
          'max-width:90vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
      )
      document.body.appendChild(badge)
    } catch (e) {
      /* badge is best-effort; never block the app */
    }
  }

  // Public API consumed by the SPA's Settings / "Admin → App server" UI
  // (synaplan submodule, native-only) and available for debugging.
  //
  // `save()`/`reset()` ONLY validate + persist — they never reload on their
  // own. This gives the SPA a window to run its own cleanup (sign the user out
  // of every server) before the WebView reloads against the new URL. The SPA
  // MUST call `reload()` itself once that cleanup has finished; if it doesn't,
  // the new server simply won't be used until the next natural reload.
  window.SynaplanServer = {
    get: resolveServerUrl,
    getDefault: function () {
      return DEFAULT_SERVER_URL
    },
    open: function () {
      openOverlay({ dismissable: true })
    },
    save: function (url) {
      var n = normalizeUrl(url)
      if (!n) return Promise.resolve({ ok: false, error: 'invalid url' })
      return probeServer(n).then(function (r) {
        if (r.ok) {
          saveServer(n)
        }
        return r
      })
    },
    reset: function () {
      resetServer()
    },
    reload: function () {
      reload()
    },
  }

  // ── Haptics bridge (Taptic Engine on iOS, vibration on Android) ─────────────
  // Wraps the Capacitor Haptics plugin so the SPA can fire a single impact
  // WITHOUT importing @capacitor/* into the public submodule (it stays
  // Capacitor-free; the SPA calls this via services/api/nativeHaptics.ts). Every
  // call is guarded: a missing plugin / non-native context is a silent no-op so
  // haptics can never break an interaction.
  function hapticImpact(style) {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var haptics = plugins && plugins.Haptics
      if (!haptics || typeof haptics.impact !== 'function') return
      var map = { light: 'LIGHT', medium: 'MEDIUM', heavy: 'HEAVY' }
      var impactStyle = map[String(style || 'light').toLowerCase()] || 'LIGHT'
      haptics.impact({ style: impactStyle })
    } catch (e) {
      /* best-effort: never throw into the SPA */
    }
  }

  window.SynaplanHaptics = {
    impact: function (style) {
      hapticImpact(style)
    },
  }

  // ── App info bridge (Settings → version) ────────────────────────────────────
  // `app`/`build` come from the installed binary, not from synaplan-env.js: the
  // stamped values travel with the web bundle and would be stale after an OTA
  // update. `web` is the Synaplan release the running bundle was built from.
  // Resolves with empty strings instead of rejecting.
  function readVersions() {
    var web = String(window.__SYNAPLAN_WEB_VERSION__ || '')
    var empty = { app: '', build: '', web: web }
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var appPlugin = plugins && plugins.App
      if (!appPlugin || typeof appPlugin.getInfo !== 'function') return Promise.resolve(empty)
      return Promise.resolve(appPlugin.getInfo()).then(
        function (info) {
          return {
            app: String((info && info.version) || ''),
            build: String((info && info.build) || ''),
            web: web,
          }
        },
        function () {
          return empty
        }
      )
    } catch (e) {
      return Promise.resolve(empty)
    }
  }

  window.SynaplanAppInfo = {
    getVersions: readVersions,
  }

  // ── Shortcuts bridge (iOS App Intents → SPA chat actions) ───────────────────
  // The native plugin persists the latest Shortcuts tap (cold start can run
  // `perform()` before this file, let alone the SPA). Live taps while the app
  // is already open arrive as a `shortcutAction` plugin event. Events that
  // land before the SPA has subscribed are buffered and flushed on
  // `subscribe()`; `consumePending()` also returns that buffer plus whatever
  // is still sitting in the native store. Tokens de-duplicate a pull against
  // the matching live event so dictation is never toggled twice.
  var shortcutBuffer = []
  var shortcutSubscribers = []
  var shortcutHandledTokens = {}

  function normalizeShortcutPayload(raw) {
    if (!raw || typeof raw !== 'object') return null
    var action = raw.action
    if (typeof action !== 'string' || action === '') return null
    var token = typeof raw.token === 'string' ? raw.token : ''
    return { action: action, token: token }
  }

  function rememberShortcutToken(token) {
    if (!token) return false
    if (shortcutHandledTokens[token]) return true
    shortcutHandledTokens[token] = true
    return false
  }

  function deliverShortcut(payload) {
    if (!payload) return
    if (shortcutSubscribers.length === 0) {
      shortcutBuffer.push(payload)
      return
    }
    if (rememberShortcutToken(payload.token)) return
    for (var i = 0; i < shortcutSubscribers.length; i++) {
      try {
        shortcutSubscribers[i](payload)
      } catch (e) {
        /* a subscriber must never break the others */
      }
    }
    try {
      window.dispatchEvent(new CustomEvent('synaplan:shortcut', { detail: payload }))
    } catch (e) {
      /* CustomEvent missing in a test stub is fine */
    }
  }

  function getShortcutsPlugin() {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      return plugins && plugins.SynaplanShortcuts ? plugins.SynaplanShortcuts : null
    } catch (e) {
      return null
    }
  }

  function consumePendingShortcuts() {
    var plugin = getShortcutsPlugin()
    var native = Promise.resolve(null)
    if (plugin && typeof plugin.consumePendingAction === 'function') {
      native = Promise.resolve()
        .then(function () {
          return plugin.consumePendingAction()
        })
        .then(function (result) {
          return normalizeShortcutPayload(result)
        })
        .catch(function () {
          return null
        })
    }
    return native.then(function (fromNative) {
      var queued = shortcutBuffer.splice(0, shortcutBuffer.length)
      var merged = []
      if (fromNative) merged.push(fromNative)
      for (var i = 0; i < queued.length; i++) merged.push(queued[i])
      var unique = []
      var seen = {}
      for (var j = 0; j < merged.length; j++) {
        var item = merged[j]
        var key = item.token || item.action + ':' + j
        if (seen[key]) continue
        seen[key] = true
        // Drop actions the live listener already delivered (same token).
        if (rememberShortcutToken(item.token)) continue
        unique.push(item)
      }
      return unique
    })
  }

  function subscribeShortcuts(fn) {
    if (typeof fn !== 'function') return function () {}
    shortcutSubscribers.push(fn)
    var queued = shortcutBuffer.splice(0, shortcutBuffer.length)
    for (var i = 0; i < queued.length; i++) {
      deliverShortcut(queued[i])
    }
    return function unsubscribe() {
      var idx = shortcutSubscribers.indexOf(fn)
      if (idx >= 0) shortcutSubscribers.splice(idx, 1)
    }
  }

  function initShortcutBridge() {
    try {
      var plugin = getShortcutsPlugin()
      if (!plugin || typeof plugin.addListener !== 'function') return
      plugin.addListener('shortcutAction', function (raw) {
        deliverShortcut(normalizeShortcutPayload(raw))
      })
    } catch (e) {
      /* missing plugin is a no-op — web and Android have no App Intents */
    }
  }

  window.SynaplanShortcuts = {
    consumePending: consumePendingShortcuts,
    subscribe: subscribeShortcuts,
  }

  // ── Camera bridge (native capture for the Analyze-photo shortcut) ───────────
  // The SPA stays Capacitor-free. `getPhoto` from CAMERA is the product path;
  // PHOTOS is the fallback on the Simulator (no camera) so the shortcut is
  // still exercisable. A user cancel resolves `null`, never throws.
  function getCameraPlugin() {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var camera = plugins && plugins.Camera
      if (!camera || typeof camera.getPhoto !== 'function') return null
      return camera
    } catch (e) {
      return null
    }
  }

  function isNativeCameraAvailable() {
    return getCameraPlugin() !== null
  }

  function takeNativePhoto(source) {
    var camera = getCameraPlugin()
    if (!camera) return Promise.resolve(null)
    return Promise.resolve()
      .then(function () {
        return camera.getPhoto({
          source: source,
          resultType: 'dataUrl',
          quality: 90,
          allowEditing: false,
          correctOrientation: true,
        })
      })
      .then(function (photo) {
        if (!photo || typeof photo.dataUrl !== 'string' || photo.dataUrl === '') {
          return null
        }
        var format = String(photo.format || 'jpeg').toLowerCase()
        var mimeType = 'image/jpeg'
        var ext = 'jpg'
        if (format === 'png') {
          mimeType = 'image/png'
          ext = 'png'
        } else if (format === 'gif') {
          mimeType = 'image/gif'
          ext = 'gif'
        }
        return {
          dataUrl: photo.dataUrl,
          mimeType: mimeType,
          fileName: 'photo-' + Date.now() + '.' + ext,
        }
      })
  }

  function captureNativePhoto() {
    if (!isNativeCameraAvailable()) return Promise.resolve(null)
    return takeNativePhoto('CAMERA')
      .catch(function () {
        return takeNativePhoto('PHOTOS')
      })
      .catch(function () {
        return null
      })
  }

  window.SynaplanCamera = {
    isAvailable: isNativeCameraAvailable,
    capturePhoto: captureNativePhoto,
  }

  // ── Live-voice capability (this binary only) ────────────────────────────────
  // The SPA stays Capacitor-free. The button is shown only when this binary
  // registered SynaplanLiveVoice. An OTA of this script onto an older binary
  // still reports false, because that binary has no plugin. Audio itself stays
  // in the WebView (getUserMedia + the relay socket).
  function isNativeLiveVoiceAvailable() {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var plugin = plugins && plugins.SynaplanLiveVoice
      return !!(plugin && typeof plugin.isAvailable === 'function')
    } catch (e) {
      return false
    }
  }

  // ── A live call in progress ─────────────────────────────────────────────────
  // The SPA reports the start and the end of a call. Two things hang on it.
  //
  // The updater activates a downloaded bundle when the app moves to the
  // background, and that reloads the WebView. A caller who locks the phone or
  // looks something up in another app would lose the call to it. While a call
  // runs the activation is held with a `kill` delay condition, which the
  // updater drops by itself the next time the app starts, so a crash cannot
  // leave updates blocked. The end of the call clears it, and the bundle then
  // installs at the next background as usual.
  //
  // On Android the plugin runs a foreground service of type `microphone` for
  // the length of the call. Without it the system silences the microphone of
  // an app that is not on screen. iOS needs no call here: the `audio`
  // background mode in Info.plist keeps a capturing WebView running.
  //
  // A page that loads has no call. The hold of a call that ended without a
  // word (a reload, a WebView that was restarted) is cleared on load.
  var LIVE_CALL_KEY = 'synaplan.liveVoice.callActive'

  function settle(promise) {
    try {
      if (promise && typeof promise.then === 'function') promise.then(null, function () {})
    } catch (e) {
      /* a bridge without promises has nothing to settle */
    }
  }

  function holdUpdateForCall(hold) {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var updater = plugins && plugins.CapacitorUpdater
      if (!updater) return
      if (hold && typeof updater.setMultiDelay === 'function') {
        settle(updater.setMultiDelay({ delayConditions: [{ kind: 'kill' }] }))
      } else if (!hold && typeof updater.cancelDelay === 'function') {
        settle(updater.cancelDelay())
      }
    } catch (e) {
      /* the call goes on; the bundle installs at the next background */
    }
  }

  function keepMicrophoneForCall(keep) {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var plugin = plugins && plugins.SynaplanLiveVoice
      var method = keep ? 'startCall' : 'endCall'
      if (plugin && typeof plugin[method] === 'function') settle(plugin[method]())
    } catch (e) {
      /* an older binary has no such method */
    }
  }

  function rememberLiveCall(active) {
    try {
      if (active) window.localStorage.setItem(LIVE_CALL_KEY, '1')
      else window.localStorage.removeItem(LIVE_CALL_KEY)
    } catch (e) {
      /* without storage the next app start clears the hold */
    }
  }

  function setLiveCallActive(active) {
    var next = true === active
    rememberLiveCall(next)
    holdUpdateForCall(next)
    keepMicrophoneForCall(next)
  }

  function clearLeftoverLiveCall() {
    try {
      if ('1' !== window.localStorage.getItem(LIVE_CALL_KEY)) return
    } catch (e) {
      return
    }
    setLiveCallActive(false)
  }

  window.SynaplanLiveVoice = {
    isAvailable: isNativeLiveVoiceAvailable,
    setCallActive: setLiveCallActive,
  }

  clearLeftoverLiveCall()

  // ── CarPlay session bridge (iOS) ────────────────────────────────────────────
  // The CarPlay scene is native and may run while the WebView does not exist.
  // It needs the active server and the UI language; it reads the tokens from
  // the Keychain itself, so no credential ever crosses this bridge. Pushed on
  // every load (a server switch always reloads) and when the app is hidden,
  // which is also the native cue to re-mirror the session before the phone
  // locks. A missing plugin (web, Android) is a silent no-op.
  var UI_LANGUAGE_KEY = 'language'

  function getCarSessionPlugin() {
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var plugin = plugins && plugins.SynaplanCarSession
      return plugin && typeof plugin.update === 'function' ? plugin : null
    } catch (e) {
      return null
    }
  }

  function readUiLanguage() {
    try {
      return window.localStorage.getItem(UI_LANGUAGE_KEY) || ''
    } catch (e) {
      return ''
    }
  }

  var lastCarLanguage = null

  function pushCarSession() {
    var plugin = getCarSessionPlugin()
    if (!plugin) return
    var language = readUiLanguage()
    lastCarLanguage = language
    Promise.resolve()
      .then(function () {
        return plugin.update({ serverUrl: resolveServerUrl(), language: language })
      })
      .catch(function () {
        /* CarPlay keeps its last known session */
      })
  }

  function initCarSessionBridge() {
    pushCarSession()
    try {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') pushCarSession()
      })
    } catch (e) {
      /* ignore */
    }
    // The SPA settles its language after this script ran (first-run default,
    // then the account language after sign-in), and CarPlay never hides the
    // phone scene. Every language switch sets <html lang>.
    try {
      if (!getCarSessionPlugin() || 'function' !== typeof MutationObserver) return
      new MutationObserver(function () {
        if (readUiLanguage() !== lastCarLanguage) pushCarSession()
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    } catch (e) {
      /* the load and hidden pushes remain */
    }
  }

  // ── Keyboard inset bridge (shrink the page by the keyboard) ────────────────
  // With Keyboard.resize = 'none' the WebView keeps its full height and the
  // keyboard overlays it. We publish how much of the page the keyboard covers
  // as the CSS variable `--keyboard-inset-height` on <html>; the SPA takes that
  // off the content column (shrink model), so the sidebar, header buttons and
  // the background stay put and the middle scrolls.
  //
  // One formula on every path:
  //   inset = max(0, overlap - layoutShrinkPx())
  // `overlap` is the keyboard's current height over the WebView. While a text
  // field is focused the native shell reports it on every animation frame via
  // `__synaplanKeyboardFrame`; otherwise the Capacitor show/hide events carry
  // the final height. `layoutShrinkPx()` is the part the WebView already gave
  // up on its own (Samsung and other OEM WebViews shrink innerHeight despite
  // adjustNothing); publishing that part again lifted the chat twice.
  // Every call is guarded so a missing plugin / non-native context is a
  // silent no-op.
  var layoutHeightBaseline = 0
  // Width at the last baseline; a different width means the device rotated.
  var layoutWidthBaseline = 0
  // This WebView gives up height to the keyboard on its own (seen once a
  // session reported a shrink). Rotating with the keyboard open then has to
  // estimate the new full height, because the closed height cannot be
  // measured until the keyboard goes away.
  var webViewShrinks = false
  // The baseline was taken under an open keyboard on a shrinking WebView.
  var layoutBaselineStale = false
  // A shrinking WebView lays out its smaller height before the keyboard
  // events reach the page. A height drop with the keyboard "closed" is held
  // this long; it becomes the baseline only when no keyboard follows
  // (multi-window resize), otherwise it was the keyboard.
  var LAYOUT_SHRINK_SETTLE_MS = 600
  var pendingBaselineTimer = null
  // Final IME height from the last Capacitor show event; 0 after hide.
  var lastReportedKeyboardPx = 0
  // Keyboard is on screen (between will-show and did-hide) / is on its way out.
  var keyboardShown = false
  var keyboardHiding = false
  // The SPA asked for per-frame overlap (a field is focused).
  var keyboardFramesRequested = false
  // A frame arrived during this keyboard session; the frames then own the
  // inset and the show/hide events must not snap it.
  var keyboardFrameSeen = false
  // Last raw overlap (frame or event), before the shrink subtraction.
  var keyboardOverlapPx = 0

  function rememberLayoutHeight() {
    try {
      var h = window.innerHeight
      var w = window.innerWidth
      if (typeof h === 'number' && h > 0) layoutHeightBaseline = h
      if (typeof w === 'number' && w > 0) layoutWidthBaseline = w
    } catch (e) {
      /* ignore */
    }
  }

  function cancelPendingBaseline() {
    if (pendingBaselineTimer === null) return
    try {
      clearTimeout(pendingBaselineTimer)
    } catch (e) {
      /* ignore */
    }
    pendingBaselineTimer = null
  }

  function scheduleLayoutHeightMeasure() {
    cancelPendingBaseline()
    try {
      pendingBaselineTimer = setTimeout(function () {
        pendingBaselineTimer = null
        if (!keyboardShown) rememberLayoutHeight()
      }, LAYOUT_SHRINK_SETTLE_MS)
    } catch (e) {
      /* ignore */
    }
  }

  function shrunkBelowBaseline() {
    try {
      var h = window.innerHeight
      return layoutHeightBaseline > 0 && typeof h === 'number' && h > 0 && h < layoutHeightBaseline
    } catch (e) {
      return false
    }
  }

  // Keyboard closed (or closing). Rotation, or a page that grew back, is the
  // new baseline right away. A page that shrank without rotating is held:
  // a shrinking WebView lays out before its keyboard events arrive, so the
  // drop is usually the keyboard and only a quiet one is a real resize.
  function measureClosedLayout() {
    layoutBaselineStale = false
    if (rotatedSinceBaseline() || !shrunkBelowBaseline()) {
      cancelPendingBaseline()
      rememberLayoutHeight()
      return
    }
    scheduleLayoutHeightMeasure()
  }

  function rotatedSinceBaseline() {
    try {
      var w = window.innerWidth
      return layoutWidthBaseline > 0 && typeof w === 'number' && w > 0 && w !== layoutWidthBaseline
    } catch (e) {
      return false
    }
  }

  // Rotation under an open keyboard: the old baseline belongs to the other
  // orientation. A WebView that keeps its height shows the new full height
  // right now; one that shrinks on its own cannot be measured until the
  // keyboard goes away, so its inset stays at 0 (the WebView already made
  // room) until the next hide records the exact value.
  function rebaseAfterRotation() {
    rememberLayoutHeight()
    layoutBaselineStale = webViewShrinks
  }

  // The iOS shell pins the WebView to the full screen, so it never gives up
  // height to the keyboard. WKWebView does report sizes of neither orientation
  // while it rotates (402x402 between 402x874 and 874x402).
  function webViewKeepsHeight() {
    try {
      var cap = window.Capacitor
      return !!cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'ios'
    } catch (e) {
      return false
    }
  }

  // Real WebView resize only. Samsung also pans the visual viewport
  // (offsetTop) to pin the focused field to the top edge; that is not a
  // resize, and treating it as one hid the keyboard from the scroll assist.
  // On iOS every height change is a rotation or a window resize; taking one for
  // a shrink left the composer under the keyboard.
  function layoutShrinkPx() {
    if (webViewKeepsHeight()) return 0
    var shrink = 0
    try {
      if (layoutHeightBaseline > 0) {
        shrink = Math.max(0, layoutHeightBaseline - window.innerHeight)
      }
    } catch (e) {
      /* ignore */
    }
    if (shrink > 0) webViewShrinks = true
    return shrink
  }

  function keyboardInsetPx(overlapPx) {
    var overlap = typeof overlapPx === 'number' && overlapPx > 0 ? Math.round(overlapPx) : 0
    if (layoutBaselineStale) return 0
    return Math.max(0, overlap - layoutShrinkPx())
  }

  function setKeyboardInsetVar(px) {
    try {
      document.documentElement.style.setProperty('--keyboard-inset-height', px + 'px')
    } catch (e) {
      /* best-effort */
    }
  }

  function setKeyboardOpenClass(open) {
    try {
      if (open) ensureKeyboardOpenStyle()
      document.documentElement.classList.toggle('synaplan-keyboard-open', open === true)
    } catch (e) {
      /* ignore */
    }
  }

  // Writes the variable and tells the SPA. `height` is the CSS inset (0 when
  // the WebView already shrank); `keyboardHeight` is the IME itself, so the SPA
  // can still place the focused field. Fired for both show and hide.
  function publishKeyboardInset(cssPx, keyboardPx) {
    try {
      var height = typeof cssPx === 'number' && cssPx > 0 ? Math.round(cssPx) : 0
      var keyboard = typeof keyboardPx === 'number' && keyboardPx > 0 ? Math.round(keyboardPx) : 0
      setKeyboardInsetVar(height)
      window.dispatchEvent(
        new CustomEvent('synaplan:keyboardinset', {
          detail: { height: height, keyboardHeight: keyboard },
        })
      )
    } catch (e) {
      /* best-effort: never throw into the SPA */
    }
  }

  function ensureKeyboardOpenStyle() {
    try {
      if (document.getElementById('synaplan-keyboard-open-style')) return
      var style = document.createElement('style')
      style.setAttribute('id', 'synaplan-keyboard-open-style')
      // The content column already ends above the keyboard, so a focused field
      // only needs a small margin from the edges of its scroller. Samsung often
      // ignores the margin and pins the field to the top; keyboardScrollAssist
      // undoes that.
      style.textContent =
        'html.synaplan-keyboard-open input,html.synaplan-keyboard-open textarea,' +
        'html.synaplan-keyboard-open [contenteditable="true"]{' +
        'scroll-margin-top:16px;scroll-margin-bottom:16px;}'
      var head = document.head || document.getElementsByTagName('head')[0]
      if (head) head.appendChild(style)
    } catch (e) {
      /* ignore */
    }
  }

  // Final height from a Capacitor event, or a re-run after the viewport moved.
  function applyKeyboardOverlap(overlapPx) {
    keyboardOverlapPx = typeof overlapPx === 'number' && overlapPx > 0 ? Math.round(overlapPx) : 0
    publishKeyboardInset(keyboardInsetPx(keyboardOverlapPx), lastReportedKeyboardPx)
  }

  function clearKeyboardInset() {
    keyboardShown = false
    keyboardHiding = false
    keyboardFrameSeen = false
    keyboardOverlapPx = 0
    lastReportedKeyboardPx = 0
    setKeyboardOpenClass(false)
    measureClosedLayout()
    publishKeyboardInset(0, 0)
  }

  function isStrayKeyboardZero() {
    if (keyboardOverlapPx <= 0) return false
    if (lastReportedKeyboardPx <= 0) return true
    return keyboardOverlapPx * 2 >= lastReportedKeyboardPx
  }

  // Native shells call this with the keyboard's current overlap, in CSS pixels,
  // on each animation frame. No event per frame: the SPA re-pins the chat via a
  // ResizeObserver and reveals the field once the show event lands.
  function applyKeyboardFrame(px) {
    var overlap = typeof px === 'number' && px > 0 ? Math.round(px) : 0
    // A stray 0 while the keyboard is up (probe before layout, a second field
    // taking focus) would snap the page to full height mid-session. A real
    // hide animates down through small values first, so only a drop straight
    // from (near) full height is a stray.
    if (overlap <= 0 && keyboardShown && !keyboardHiding && isStrayKeyboardZero()) return
    if (overlap > 0) {
      // Frames can lead the show event; the keyboard is on screen either way.
      cancelPendingBaseline()
      keyboardShown = true
      keyboardFrameSeen = true
      setKeyboardOpenClass(true)
    }
    keyboardOverlapPx = overlap
    setKeyboardInsetVar(keyboardInsetPx(overlap))
  }

  window.__synaplanKeyboardFrame = applyKeyboardFrame

  function setKeyboardFramesRequested(enabled) {
    keyboardFramesRequested = enabled === true
    try {
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var plugin = plugins && plugins.SynaplanKeyboardDock
      if (plugin && typeof plugin.setEnabled === 'function') {
        Promise.resolve(plugin.setEnabled({ enabled: keyboardFramesRequested })).catch(
          function () {}
        )
      }
    } catch (e) {
      /* an older binary has no frame plugin; the show/hide events still land */
    }
  }

  window.SynaplanChatKeyboard = {
    setDocked: setKeyboardFramesRequested,
  }

  function onViewportChanged() {
    if (!keyboardShown) {
      measureClosedLayout()
      return
    }
    cancelPendingBaseline()
    if (rotatedSinceBaseline()) rebaseAfterRotation()
    // The WebView shrank (or grew back) under an open keyboard: same overlap,
    // new remainder.
    if (keyboardFrameSeen) setKeyboardInsetVar(keyboardInsetPx(keyboardOverlapPx))
    else applyKeyboardOverlap(keyboardOverlapPx)
  }

  function initKeyboardInsetBridge() {
    try {
      rememberLayoutHeight()
      var plugins = window.Capacitor && window.Capacitor.Plugins
      var keyboard = plugins && plugins.Keyboard
      if (!keyboard || typeof keyboard.addListener !== 'function') return
      keyboard.addListener('keyboardWillShow', function (info) {
        var reported =
          info && typeof info.keyboardHeight === 'number' ? Math.round(info.keyboardHeight) : 0
        cancelPendingBaseline()
        keyboardShown = true
        keyboardHiding = false
        lastReportedKeyboardPx = reported > 0 ? reported : 0
        setKeyboardOpenClass(true)
        // Frames follow the keyboard's own motion. Publishing the final height
        // here would jump the page while the keyboard is still moving.
        if (keyboardFramesRequested || keyboardFrameSeen) return
        applyKeyboardOverlap(lastReportedKeyboardPx)
      })
      // The keyboard is FULLY shown. WKWebView can reset the scroll position
      // during the slide-in, so this is the one well-timed signal for the SPA to
      // scroll a focused field clear of the keyboard (keyboardScrollAssist.ts).
      // A shell that never sent a frame (older binary, or frames not requested)
      // lands the final height here, once.
      keyboard.addListener('keyboardDidShow', function (info) {
        var reported =
          info && typeof info.keyboardHeight === 'number' ? Math.round(info.keyboardHeight) : 0
        cancelPendingBaseline()
        keyboardShown = true
        keyboardHiding = false
        if (reported > 0) lastReportedKeyboardPx = reported
        setKeyboardOpenClass(true)
        applyKeyboardOverlap(keyboardFrameSeen ? keyboardOverlapPx : lastReportedKeyboardPx)
      })
      keyboard.addListener('keyboardWillHide', function () {
        keyboardHiding = true
        // Frames take the inset down with the keyboard. Zeroing here snaps the
        // page while the keyboard is still on screen.
        if (keyboardFrameSeen) return
        clearKeyboardInset()
      })
      keyboard.addListener('keyboardDidHide', function () {
        clearKeyboardInset()
      })
      window.addEventListener('resize', onViewportChanged)
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', onViewportChanged)
        window.visualViewport.addEventListener('scroll', onViewportChanged)
      }
    } catch (e) {
      /* best-effort: the page simply keeps its full height */
    }
  }

  // ── Mount UI + connectivity self-check (native only) ────────────────────────
  if (isNativeShell()) {
    var onReady = function () {
      // Before the paint watch, so a first launch can hold the launch screen
      // for the pending OTA bundle instead of hiding it on the stale SPA.
      try {
        initFirstLaunchOtaApply()
      } catch (e) {
        releaseOtaHold()
      }
      initSplashPaintWatch()
      enforceNoZoomViewport()
      initKeyboardInsetBridge()
      initShortcutBridge()
      initCarSessionBridge()
      mountEnvBadge()
      // Self-check: if the configured server is unreachable, auto-open the
      // recovery overlay so the user can fix it — the SPA (and the in-app Admin
      // server panel) would otherwise be stuck on a white screen.
      probeServer(resolveServerUrl()).then(function (result) {
        if (!result.ok && !document.getElementById(OVERLAY_ID)) {
          openOverlay({
            dismissable: false,
            message:
              'Can\u2019t reach ' +
              resolveServerUrl() +
              '. Check the address or reset to the default server.',
          })
        }
      })
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onReady)
    } else {
      onReady()
    }
  }
})()
