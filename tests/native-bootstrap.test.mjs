/*
 * Behavioral gate for the app-owned native bootstrap (app/synaplan-native.js).
 *
 * The bootstrap is the ONLY owner of the native launch screen: `launchAutoHide`
 * is false and the updater's `autoSplashscreen` is deliberately unused, because
 * that option hides the splash only after the OTA update check has returned. On a
 * cold start the plugin never arms its own timeout, so a slow update server left
 * the launch screen up for the whole check (~20s) while the SPA behind it was
 * already interactive.
 *
 * These tests run the real bootstrap source in a `node:vm` context against a
 * hand-rolled DOM stub (no jsdom, no new dependency) and pin the two guarantees
 * that keep that regression from coming back: hide on the SPA's first paint, and
 * hide at the ceiling no matter what else fails.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = readFileSync(join(ROOT, 'app', 'synaplan-native.js'), 'utf-8')

// The shell appends this token to the WebView user agent; the bootstrap must be a
// complete no-op without it (plain web deployment).
const NATIVE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari Synaplan Mobile V4.0'
const WEB_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari'

const SPLASH_CEILING_MS = 5000
const OVERLAY_ID = 'synaplan-server-overlay'

class StubElement {
  constructor(tagName, onMutation) {
    this.tagName = String(tagName).toUpperCase()
    this.children = []
    this.attributes = {}
    this.styleProps = {}
    this.style = {
      setProperty: (name, value) => {
        this.styleProps[name] = String(value)
      },
    }
    this.textContent = ''
    this.parentNode = null
    this.onMutation = onMutation
    this._classes = new Set()
    this.classList = {
      add: (name) => this._classes.add(name),
      remove: (name) => this._classes.delete(name),
      contains: (name) => this._classes.has(name),
      toggle: (name, force) => {
        if (force === true) this._classes.add(name)
        else if (force === false) this._classes.delete(name)
        else if (this._classes.has(name)) this._classes.delete(name)
        else this._classes.add(name)
        return this._classes.has(name)
      },
    }
  }

  get firstElementChild() {
    return this.children.length > 0 ? this.children[0] : null
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    this.onMutation()
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null
  }

  appendChild(child) {
    child.parentNode = this
    this.children.push(child)
    this.onMutation()
    return child
  }

  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentNode = null
    this.onMutation()
    return child
  }

  addEventListener() {}
  removeEventListener() {}
  focus() {}

  querySelectorAll() {
    return []
  }
}

function findById(node, id) {
  if (node.attributes && node.attributes.id === id) return node
  for (const child of node.children) {
    const hit = findById(child, id)
    if (hit) return hit
  }
  return null
}

/**
 * Builds a minimal browser-ish environment with a controllable clock and loads
 * the bootstrap into it. `requestAnimationFrame` is modelled as a 0ms timer, so
 * `advance(0)` flushes a pending frame.
 */
function loadBootstrap(options = {}) {
  const userAgent = 'userAgent' in options ? options.userAgent : NATIVE_UA
  // Default: a probe that never settles, so the recovery overlay stays out of the
  // way of the splash assertions.
  const fetchImpl = options.fetch || (() => new Promise(() => {}))

  const mutationListeners = []
  const notifyMutation = () => {
    for (const listener of mutationListeners.slice()) listener()
  }
  const make = (tagName) => new StubElement(tagName, notifyMutation)

  // Wired up directly instead of via appendChild so the initial tree does not
  // emit mutations before the bootstrap even runs.
  const documentElement = make('html')
  const head = make('head')
  const body = make('body')
  const appRoot = make('div')
  appRoot.setAttribute('id', 'app')
  documentElement.children.push(head, body)
  head.parentNode = documentElement
  body.parentNode = documentElement
  body.children.push(appRoot)
  appRoot.parentNode = body

  let clock = 0
  let nextTimerId = 1
  const timers = new Map()

  const setTimeoutStub = (fn, delay) => {
    const id = nextTimerId++
    const ms = Number(delay) || 0
    timers.set(id, { at: clock + ms, delay: ms, fn })
    return id
  }
  const clearTimeoutStub = (id) => {
    timers.delete(id)
  }
  const advance = (ms) => {
    const target = clock + ms
    for (;;) {
      let dueId = null
      let due = null
      for (const [id, timer] of timers) {
        if (timer.at <= target && (due === null || timer.at < due.at)) {
          dueId = id
          due = timer
        }
      }
      if (due === null) break
      timers.delete(dueId)
      clock = due.at
      due.fn()
    }
    clock = target
  }

  class StubMutationObserver {
    constructor(callback) {
      if (options.breakMutationObserver === true) {
        throw new Error('MutationObserver unavailable')
      }
      this.callback = callback
      this.listener = () => this.callback([], this)
    }

    observe() {
      mutationListeners.push(this.listener)
    }

    disconnect() {
      const index = mutationListeners.indexOf(this.listener)
      if (index >= 0) mutationListeners.splice(index, 1)
    }
  }

  class StubAbortController {
    constructor() {
      this.signal = { aborted: false }
    }

    abort() {
      this.signal.aborted = true
    }
  }

  const hideCalls = []
  const splashScreen = {
    hide(opts) {
      hideCalls.push(opts || {})
      return Promise.resolve()
    },
  }

  const storage = new Map(Object.entries(options.storage || {}))
  const domReadyListeners = []
  const windowListeners = {}
  const visibilityListeners = []

  const windowStub = {
    navigator: { userAgent },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    Capacitor: {
      Plugins: Object.assign(
        options.withoutSplashPlugin === true ? {} : { SplashScreen: splashScreen },
        options.extraPlugins || {}
      ),
    },
    location: {
      reload() {},
      protocol: options.protocol || '',
      hostname: options.hostname || '',
      port: options.port || '',
    },
    requestAnimationFrame: (fn) => setTimeoutStub(fn, 0),
    dispatchEvent() {},
    listeners: windowListeners,
    addEventListener: (type, listener) => {
      windowListeners[type] = listener
    },
    innerHeight: options.innerHeight || 800,
    innerWidth: options.innerWidth || 400,
  }

  const documentStub = {
    readyState: 'loading',
    visibilityState: 'visible',
    documentElement,
    head,
    body,
    createElement: (tagName) => make(tagName),
    getElementById: (id) => findById(documentElement, id),
    querySelectorAll: (selector) => {
      if (selector !== 'meta[name="viewport"]') return []
      return head.children.filter(
        (child) => child.tagName === 'META' && child.getAttribute('name') === 'viewport'
      )
    },
    addEventListener: (type, listener) => {
      if (type === 'DOMContentLoaded') domReadyListeners.push(listener)
      if (type === 'visibilitychange') visibilityListeners.push(listener)
    },
    removeEventListener() {},
  }

  runInNewContext(SOURCE, {
    window: windowStub,
    navigator: windowStub.navigator,
    document: documentStub,
    setTimeout: setTimeoutStub,
    clearTimeout: clearTimeoutStub,
    MutationObserver: StubMutationObserver,
    AbortController: StubAbortController,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type
        this.detail = init && init.detail
      }
    },
    URL,
    fetch: fetchImpl,
    Promise,
    console,
  })

  return {
    hideCalls,
    document: documentStub,
    window: windowStub,
    advance,
    pendingDelays: () => [...timers.values()].map((timer) => timer.delay).sort((a, b) => a - b),
    domReadyListenerCount: () => domReadyListeners.length,
    fireDomContentLoaded: () => {
      documentStub.readyState = 'interactive'
      for (const listener of domReadyListeners.slice()) listener()
    },
    setVisibility: (state) => {
      documentStub.visibilityState = state
      for (const listener of visibilityListeners.slice()) listener()
    },
    // What the SPA does at the end of bootstrap: mount its root into #app.
    paintApp: () => appRoot.appendChild(make('div')),
    viewportContent: () => {
      const metas = documentStub.querySelectorAll('meta[name="viewport"]')
      return metas.length > 0 ? metas[0].getAttribute('content') : null
    },
    flushMicrotasks: async () => {
      for (let i = 0; i < 10; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    },
  }
}

test('splash ceiling is armed synchronously, before any DOM-ready initialization', () => {
  const env = loadBootstrap()

  // Only the ceiling exists at this point — the server probe and everything else
  // runs on DOMContentLoaded, so a failure there cannot swallow the guarantee.
  assert.deepEqual(env.pendingDelays(), [SPLASH_CEILING_MS])
  assert.equal(env.domReadyListenerCount(), 1)
  assert.equal(env.hideCalls.length, 0)
})

test('splash is hidden on the first paint of the SPA', () => {
  const env = loadBootstrap()
  env.fireDomContentLoaded()
  assert.equal(env.hideCalls.length, 0)

  env.paintApp()
  // One frame of grace so the painted frame is on screen before the fade-out.
  assert.equal(env.hideCalls.length, 0)
  env.advance(0)

  assert.equal(env.hideCalls.length, 1)
  assert.equal(env.hideCalls[0].fadeOutDuration, 200)
})

test('splash is hidden at the ceiling when the SPA never paints', () => {
  const env = loadBootstrap()
  env.fireDomContentLoaded()

  env.advance(SPLASH_CEILING_MS - 1)
  assert.equal(env.hideCalls.length, 0)

  env.advance(1)
  assert.equal(env.hideCalls.length, 1)
})

test('splash is hidden at the ceiling even when the paint watch cannot be installed', () => {
  const env = loadBootstrap({ breakMutationObserver: true })
  env.fireDomContentLoaded()

  env.advance(SPLASH_CEILING_MS)
  assert.equal(env.hideCalls.length, 1)
  // A failing paint watch must not take the rest of the bootstrap with it.
  assert.match(env.viewportContent(), /user-scalable=no/)
})

test('splash is hidden when the recovery overlay opens for an unreachable server', async () => {
  const env = loadBootstrap({ fetch: () => Promise.reject(new Error('offline')) })
  env.fireDomContentLoaded()
  await env.flushMicrotasks()

  const overlay = env.document.getElementById(OVERLAY_ID)
  assert.ok(overlay, 'recovery overlay should be mounted')
  assert.match(overlay.getAttribute('style'), /--keyboard-inset-height/)
  assert.equal(env.hideCalls.length, 1)

  // Idempotent: the ceiling firing afterwards must not hide a second time.
  env.advance(SPLASH_CEILING_MS)
  assert.equal(env.hideCalls.length, 1)
})

test('a Capacitor origin without the user-agent marker still publishes the configured server', () => {
  const env = loadBootstrap({
    userAgent: WEB_UA,
    protocol: 'capacitor:',
    hostname: 'localhost',
    storage: { 'synaplan.serverUrl': 'https://chat.example.test/' },
  })

  assert.equal(env.window.__SYNAPLAN_API_BASE_URL__, 'https://chat.example.test')
})

test('an ionic origin without the user-agent marker publishes the configured server', () => {
  const env = loadBootstrap({
    userAgent: WEB_UA,
    protocol: 'ionic:',
    hostname: 'localhost',
    storage: { 'synaplan.serverUrl': 'https://chat.example.test/' },
  })

  assert.equal(env.window.__SYNAPLAN_API_BASE_URL__, 'https://chat.example.test')
})

test('Android https://localhost without a port publishes the configured server', () => {
  const env = loadBootstrap({
    userAgent: WEB_UA,
    protocol: 'https:',
    hostname: 'localhost',
    port: '',
    storage: { 'synaplan.serverUrl': 'https://chat.example.test/' },
  })

  assert.equal(env.window.__SYNAPLAN_API_BASE_URL__, 'https://chat.example.test')
})

test('localhost with a port is not treated as the native shell', () => {
  for (const location of [
    { protocol: 'https:', hostname: 'localhost', port: '5173' },
    { protocol: 'http:', hostname: 'localhost', port: '5173' },
    { protocol: 'http:', hostname: 'localhost', port: '' },
  ]) {
    const env = loadBootstrap({
      userAgent: WEB_UA,
      protocol: location.protocol,
      hostname: location.hostname,
      port: location.port,
      storage: { 'synaplan.serverUrl': 'https://chat.example.test/' },
    })

    assert.equal(
      env.window.__SYNAPLAN_API_BASE_URL__,
      undefined,
      `${location.protocol}//${location.hostname}:${location.port} must stay a no-op`
    )
  }
})

test('the plain web deployment does not publish a server URL', () => {
  const env = loadBootstrap({
    userAgent: WEB_UA,
    storage: { 'synaplan.serverUrl': 'https://chat.example.test' },
  })

  assert.equal(env.window.__SYNAPLAN_API_BASE_URL__, undefined)
})

test('splash handling is a no-op on the plain web deployment', () => {
  const env = loadBootstrap({ userAgent: WEB_UA })

  assert.deepEqual(env.pendingDelays(), [])
  assert.equal(env.domReadyListenerCount(), 0)

  env.fireDomContentLoaded()
  env.paintApp()
  env.advance(60000)
  assert.equal(env.hideCalls.length, 0)
})

test('a shell without the SplashScreen plugin is tolerated', () => {
  const env = loadBootstrap({ withoutSplashPlugin: true })
  env.fireDomContentLoaded()

  env.paintApp()
  env.advance(SPLASH_CEILING_MS)
  assert.equal(env.hideCalls.length, 0)
})

// ── First launch of a binary: a pending OTA bundle is applied under the splash ──

const OTA_CHECK_MS = 4000
const OTA_APPLY_MS = 12000
const OTA_SEEN_KEY = 'synaplan.ota.nativeSeen'

/**
 * A stand-in for the Capgo updater in `atBackground` mode: `current()` reports
 * the loaded bundle, events are pushed by the test, `reload()` is recorded.
 * `getLatest()` models the update server and does not answer unless told to
 * (a slow server); `next` may be a value or a function read on every poll.
 */
function fakeUpdater({
  bundleId = 'builtin',
  native = '5.7.1',
  next = null,
  reload,
  latest = () => new Promise(() => {}),
} = {}) {
  const listeners = {}
  const reloads = []
  const latestCalls = []
  return {
    reloads,
    latestCalls,
    emit: (name, data) => {
      for (const listener of listeners[name] || []) listener(data || {})
    },
    plugin: {
      current: () => Promise.resolve({ bundle: { id: bundleId }, native }),
      // `next(id)` is the setter in the Capgo API; the pending bundle is read
      // through getNextBundle(). The setter is present to catch a mix-up.
      next: () => Promise.reject(new Error('Next called without id')),
      getNextBundle: () => Promise.resolve(typeof next === 'function' ? next() : next),
      getLatest: () => {
        latestCalls.push(Date.now())
        return latest()
      },
      addListener: (name, listener) => {
        ;(listeners[name] = listeners[name] || []).push(listener)
        return Promise.resolve({ remove() {} })
      },
      reload: () => {
        reloads.push(Date.now())
        return reload ? reload() : new Promise(() => {})
      },
    },
  }
}

function loadFirstLaunch(updaterOptions = {}, options = {}) {
  const updater = fakeUpdater(updaterOptions)
  const env = loadBootstrap({ extraPlugins: { CapacitorUpdater: updater.plugin }, ...options })
  env.fireDomContentLoaded()
  return { env, updater }
}

test('first launch holds the splash past the first paint until the updater answers', async () => {
  const { env, updater } = loadFirstLaunch()
  await env.flushMicrotasks()

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 0, 'the stale builtin SPA must stay under the splash')
  assert.equal(env.window.localStorage.getItem(OTA_SEEN_KEY), '5.7.1')

  updater.emit('noNeedUpdate')
  assert.equal(env.hideCalls.length, 1)
  assert.equal(updater.reloads.length, 0)
})

test('first launch applies the downloaded bundle before the splash comes down', async () => {
  const { env, updater } = loadFirstLaunch()
  await env.flushMicrotasks()
  env.paintApp()
  env.advance(0)

  updater.emit('download', { percent: 40 })
  env.advance(OTA_CHECK_MS)
  assert.equal(env.hideCalls.length, 0, 'a running download extends the hold')

  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)
  // reload() never settles: the JavaScript context is gone and the new
  // bundle's bootstrap hides the splash after its own first paint.
  env.advance(OTA_APPLY_MS)
  assert.equal(env.hideCalls.length, 0)
})

test('a bundle downloaded before the listener was registered is applied too', async () => {
  const { env, updater } = loadFirstLaunch({ next: { id: 'ota-1' } })
  await env.flushMicrotasks()

  assert.equal(updater.reloads.length, 1)
  assert.equal(env.hideCalls.length, 0)
})

test('a server that is already up to date ends the hold without waiting for the ceiling', async () => {
  const { env, updater } = loadFirstLaunch({
    latest: () =>
      Promise.resolve({ version: '5.7.1', kind: 'up_to_date', error: 'no_new_version_available' }),
  })
  await env.flushMicrotasks()
  assert.equal(updater.latestCalls.length, 1)

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1, 'nothing is waiting, so the paint hides as usual')
  assert.equal(updater.reloads.length, 0)
})

test('an unreachable update server ends the hold without waiting for the ceiling', async () => {
  for (const latest of [
    () => Promise.reject(new Error('rate_limit_exceeded')),
    () => Promise.resolve({ version: '', error: 'no_channel' }),
    () => Promise.resolve({ version: '5.9.0', url: 'https://ota.example/b.zip', breaking: true }),
  ]) {
    const { env, updater } = loadFirstLaunch({ latest })
    await env.flushMicrotasks()

    env.paintApp()
    env.advance(0)
    assert.equal(env.hideCalls.length, 1)
    assert.equal(updater.reloads.length, 0)
  }
})

test('a newer bundle on the server extends the hold until it is pending, then applies it', async () => {
  let pending = null
  const { env, updater } = loadFirstLaunch({
    next: () => pending,
    latest: () => Promise.resolve({ version: '5.7.2', url: 'https://ota.example/b.zip' }),
  })
  await env.flushMicrotasks()
  env.paintApp()
  env.advance(0)

  // No `download` event reached us (the native download started before the
  // listener existed); the server's answer alone keeps the hold past the check ceiling.
  env.advance(OTA_CHECK_MS)
  await env.flushMicrotasks()
  assert.equal(env.hideCalls.length, 0)
  assert.equal(updater.reloads.length, 0)

  pending = { id: 'ota-2' }
  env.advance(500)
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)
  assert.equal(env.hideCalls.length, 0)
})

test('a newer bundle that never becomes pending releases at the apply ceiling', async () => {
  const { env, updater } = loadFirstLaunch({
    latest: () => Promise.resolve({ version: '5.7.2', url: 'https://ota.example/b.zip' }),
  })
  await env.flushMicrotasks()
  env.paintApp()
  env.advance(0)

  for (let elapsed = 0; elapsed < OTA_APPLY_MS; elapsed += 500) {
    env.advance(500)
    await env.flushMicrotasks()
  }
  assert.equal(env.hideCalls.length, 1)
  assert.equal(updater.reloads.length, 0)
  // Polling stops with the hold.
  const timersBefore = env.pendingDelays().length
  env.advance(5000)
  assert.equal(env.pendingDelays().length, timersBefore)
})

test('a failed reload hands over to the builtin bundle', async () => {
  const { env, updater } = loadFirstLaunch({
    next: { id: 'ota-1' },
    reload: () => Promise.reject(new Error('no index.html')),
  })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1)
})

test('first launch gives up on a silent update check after the check ceiling', async () => {
  const { env, updater } = loadFirstLaunch()
  await env.flushMicrotasks()
  env.paintApp()
  env.advance(0)

  env.advance(OTA_CHECK_MS - 1)
  assert.equal(env.hideCalls.length, 0)
  env.advance(1)
  assert.equal(env.hideCalls.length, 1)

  // A download that completes later installs at the next background, as before.
  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 0)
})

test('a slow download releases the splash at the apply ceiling and is not applied late', async () => {
  const { env, updater } = loadFirstLaunch()
  await env.flushMicrotasks()
  env.paintApp()
  env.advance(0)
  updater.emit('download', { percent: 5 })

  env.advance(OTA_APPLY_MS - 1)
  assert.equal(env.hideCalls.length, 0)
  env.advance(1)
  assert.equal(env.hideCalls.length, 1)

  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 0)
})

test('the splash ceiling is deferred by a running download and restored when the hold ends', async () => {
  const { env, updater } = loadFirstLaunch()
  await env.flushMicrotasks()
  updater.emit('download', { percent: 10 })

  // The SPA never paints: the ordinary ceiling is deferred by the hold ...
  env.advance(SPLASH_CEILING_MS)
  assert.equal(env.hideCalls.length, 0, 'the hold defers the ceiling')
  // ... and the hold's own ceiling hides.
  env.advance(OTA_APPLY_MS - SPLASH_CEILING_MS)
  assert.equal(env.hideCalls.length, 1)
})

test('without a download the ordinary ceiling hides an SPA that never paints', async () => {
  const { env } = loadFirstLaunch()
  await env.flushMicrotasks()

  env.advance(OTA_CHECK_MS)
  assert.equal(env.hideCalls.length, 0)
  env.advance(SPLASH_CEILING_MS - OTA_CHECK_MS)
  assert.equal(env.hideCalls.length, 1)
})

test('a download failure releases the hold', async () => {
  for (const event of ['downloadFailed', 'updateFailed']) {
    const { env, updater } = loadFirstLaunch()
    await env.flushMicrotasks()
    env.paintApp()
    env.advance(0)
    updater.emit('download', { percent: 50 })

    updater.emit(event)
    assert.equal(env.hideCalls.length, 1, `${event} must hand over to the builtin bundle`)
    assert.equal(updater.reloads.length, 0)
  }
})

test('a later launch of the same binary hides on the first paint as usual', async () => {
  const { env, updater } = loadFirstLaunch({}, { storage: { [OTA_SEEN_KEY]: '5.7.1' } })
  await env.flushMicrotasks()

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1)

  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 0, 'a running launch is never reloaded')
})

test('a native update is a first launch again', async () => {
  const { env, updater } = loadFirstLaunch(
    { native: '5.8.0', next: { id: 'ota-2' } },
    { storage: { [OTA_SEEN_KEY]: '5.7.1' } }
  )
  await env.flushMicrotasks()

  assert.equal(updater.reloads.length, 1)
  assert.equal(env.window.localStorage.getItem(OTA_SEEN_KEY), '5.8.0')
})

test('a launch on an OTA bundle is never held, but remembers the native version', async () => {
  const { env, updater } = loadFirstLaunch({ bundleId: 'ota-1' })
  await env.flushMicrotasks()

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1)
  assert.equal(env.window.localStorage.getItem(OTA_SEEN_KEY), '5.7.1')
  updater.emit('updateAvailable', { bundle: { id: 'ota-2' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 0)
})

test('a ready bundle reported before current() answers is applied only once confirmed', async () => {
  let resolveCurrent
  const updater = fakeUpdater()
  updater.plugin.current = () =>
    new Promise((resolve) => {
      resolveCurrent = resolve
    })
  const env = loadBootstrap({ extraPlugins: { CapacitorUpdater: updater.plugin } })
  env.fireDomContentLoaded()

  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  assert.equal(updater.reloads.length, 0)

  resolveCurrent({ bundle: { id: 'builtin' }, native: '5.7.1' })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)
})

test('a failing current() hands over to the builtin bundle', async () => {
  const updater = fakeUpdater()
  updater.plugin.current = () => Promise.reject(new Error('bridge'))
  const env = loadBootstrap({ extraPlugins: { CapacitorUpdater: updater.plugin } })
  env.fireDomContentLoaded()
  await env.flushMicrotasks()

  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1)
})

test('a shell without the updater plugin hides on the first paint', () => {
  const env = loadBootstrap()
  env.fireDomContentLoaded()
  env.paintApp()
  env.advance(0)
  assert.equal(env.hideCalls.length, 1)
  assert.equal(env.window.localStorage.getItem(OTA_SEEN_KEY), null)
})

test('applyNow is idempotent when updateAvailable and pending poll race', async () => {
  const { env, updater } = loadFirstLaunch({ next: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)

  // A concurrent updateAvailable event while reload() is in flight must not
  // trigger a second reload.
  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 1)
  assert.equal(env.hideCalls.length, 0)
})

test('opening the server recovery overlay cancels the first-launch OTA hold', async () => {
  const { env, updater } = loadFirstLaunch(
    {},
    { fetch: () => Promise.reject(new Error('offline')) }
  )
  await env.flushMicrotasks()

  assert.ok(env.document.getElementById(OVERLAY_ID), 'recovery overlay should be mounted')
  assert.equal(env.hideCalls.length, 1)

  // A bundle finishing afterwards must not reload the WebView out from under the
  // user while they are typing a server URL in the recovery overlay.
  updater.emit('updateAvailable', { bundle: { id: 'ota-1' } })
  await env.flushMicrotasks()
  assert.equal(updater.reloads.length, 0)
})

test('Shortcuts and Camera bridges are exposed on the native shell', () => {
  const env = loadBootstrap()
  assert.equal(typeof env.window.SynaplanShortcuts.consumePending, 'function')
  assert.equal(typeof env.window.SynaplanShortcuts.subscribe, 'function')
  assert.equal(typeof env.window.SynaplanCamera.isAvailable, 'function')
  assert.equal(typeof env.window.SynaplanCamera.capturePhoto, 'function')
  assert.equal(env.window.SynaplanCamera.isAvailable(), false)
  assert.equal(typeof env.window.SynaplanLiveVoice.isAvailable, 'function')
  assert.equal(env.window.SynaplanLiveVoice.isAvailable(), false)
})

test('consumePending returns the native store action and skips a later duplicate token', async () => {
  const env = loadBootstrap({
    extraPlugins: {
      SynaplanShortcuts: {
        consumePendingAction: () => Promise.resolve({ action: 'dictate', token: 't-1' }),
        addListener() {},
      },
    },
  })
  env.fireDomContentLoaded()

  const first = await env.window.SynaplanShortcuts.consumePending()
  assert.equal(first.length, 1)
  assert.equal(first[0].action, 'dictate')
  assert.equal(first[0].token, 't-1')

  const second = await env.window.SynaplanShortcuts.consumePending()
  assert.equal(second.length, 0)
})

test('subscribe flushes buffered plugin events and consumePending de-duplicates them', async () => {
  let listener = null
  const env = loadBootstrap({
    extraPlugins: {
      SynaplanShortcuts: {
        consumePendingAction: () => Promise.resolve({ action: 'dictate', token: 't-live' }),
        addListener(_name, fn) {
          listener = fn
        },
      },
    },
  })
  env.fireDomContentLoaded()
  assert.equal(typeof listener, 'function')

  listener({ action: 'dictate', token: 't-live' })

  const seen = []
  env.window.SynaplanShortcuts.subscribe((payload) => {
    seen.push(payload)
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].action, 'dictate')
  assert.equal(seen[0].token, 't-live')

  const pending = await env.window.SynaplanShortcuts.consumePending()
  assert.equal(pending.length, 0)
})

test('live voice is available only when this binary registered the plugin', () => {
  const missing = loadBootstrap()
  assert.equal(missing.window.SynaplanLiveVoice.isAvailable(), false)

  const present = loadBootstrap({
    extraPlugins: {
      SynaplanLiveVoice: {
        isAvailable: () => Promise.resolve({ available: true }),
      },
    },
  })
  assert.equal(present.window.SynaplanLiveVoice.isAvailable(), true)

  const web = loadBootstrap({ userAgent: WEB_UA })
  assert.equal(web.window.SynaplanLiveVoice.isAvailable(), false)
})

// ── A live call holds the update and keeps the microphone ───────────────────

const LIVE_CALL_KEY = 'synaplan.liveVoice.callActive'

function liveCallPlugins() {
  const calls = []
  const record = (name) => (arg) => {
    // Plain copies: the bootstrap runs in its own realm.
    calls.push(arg === undefined ? [name] : [name, JSON.parse(JSON.stringify(arg))])
    return Promise.resolve()
  }
  return {
    calls,
    plugins: {
      CapacitorUpdater: {
        setMultiDelay: record('setMultiDelay'),
        cancelDelay: record('cancelDelay'),
      },
      SynaplanLiveVoice: {
        isAvailable: () => Promise.resolve({ available: true }),
        startCall: record('startCall'),
        endCall: record('endCall'),
      },
    },
  }
}

test('a running call holds the update and the microphone until it ends', () => {
  const { calls, plugins } = liveCallPlugins()
  const env = loadBootstrap({ extraPlugins: plugins })
  assert.deepEqual(calls, [])

  env.window.SynaplanLiveVoice.setCallActive(true)
  assert.deepEqual(calls, [
    ['setMultiDelay', { delayConditions: [{ kind: 'kill' }] }],
    ['startCall'],
  ])
  assert.equal(env.window.localStorage.getItem(LIVE_CALL_KEY), '1')

  env.window.SynaplanLiveVoice.setCallActive(false)
  assert.deepEqual(calls.slice(2), [['cancelDelay'], ['endCall']])
  assert.equal(env.window.localStorage.getItem(LIVE_CALL_KEY), null)
})

test('a page that loads after a call that never ended clears the hold', () => {
  const { calls, plugins } = liveCallPlugins()
  const env = loadBootstrap({ extraPlugins: plugins, storage: { [LIVE_CALL_KEY]: '1' } })
  assert.deepEqual(calls, [['cancelDelay'], ['endCall']])
  assert.equal(env.window.localStorage.getItem(LIVE_CALL_KEY), null)
})

test('a call on a binary without the hooks, or with a failing bridge, goes on', async () => {
  const bare = loadBootstrap()
  assert.doesNotThrow(() => bare.window.SynaplanLiveVoice.setCallActive(true))
  assert.doesNotThrow(() => bare.window.SynaplanLiveVoice.setCallActive(false))

  const failing = loadBootstrap({
    extraPlugins: {
      CapacitorUpdater: {
        setMultiDelay: () => Promise.reject(new Error('no bundle')),
        cancelDelay: () => {
          throw new Error('bridge down')
        },
      },
      SynaplanLiveVoice: { startCall: () => Promise.reject(new Error('not implemented')) },
    },
  })
  assert.doesNotThrow(() => failing.window.SynaplanLiveVoice.setCallActive(true))
  assert.doesNotThrow(() => failing.window.SynaplanLiveVoice.setCallActive(false))
  await failing.flushMicrotasks()
})

test('capturePhoto falls back to the photo library when the camera is unavailable', async () => {
  const sources = []
  const env = loadBootstrap({
    extraPlugins: {
      Camera: {
        getPhoto(opts) {
          sources.push(opts.source)
          if (opts.source === 'CAMERA') {
            return Promise.reject(new Error('no camera'))
          }
          return Promise.resolve({
            dataUrl: 'data:image/jpeg;base64,abc',
            format: 'jpeg',
          })
        },
      },
    },
  })

  assert.equal(env.window.SynaplanCamera.isAvailable(), true)
  const photo = await env.window.SynaplanCamera.capturePhoto()
  assert.deepEqual(sources, ['CAMERA', 'PHOTOS'])
  assert.equal(photo.mimeType, 'image/jpeg')
  assert.match(photo.fileName, /^photo-\d+\.jpg$/)
  assert.equal(photo.dataUrl, 'data:image/jpeg;base64,abc')
})

function loadKeyboardEnv(extraPlugins = {}) {
  const listeners = {}
  const env = loadBootstrap({
    extraPlugins: {
      Keyboard: {
        addListener(name, fn) {
          listeners[name] = fn
        },
      },
      ...extraPlugins,
    },
  })
  env.fireDomContentLoaded()
  const events = []
  env.window.dispatchEvent = (event) => {
    events.push(event)
  }
  return { env, listeners, events }
}

test('keyboard inset ignores IME height already taken by a shrunk Android layout viewport', () => {
  const { env, listeners, events } = loadKeyboardEnv()
  assert.equal(typeof listeners.keyboardWillShow, 'function')
  assert.equal(typeof listeners.keyboardDidShow, 'function')

  // iOS overlay: innerHeight stays put, so the full IME height is published.
  listeners.keyboardWillShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '400px')
  assert.equal(env.document.documentElement.classList.contains('synaplan-keyboard-open'), true)

  // The WebView gave up 360px itself (IME includes system bars it never had):
  // only the remainder is published, so the page is not lifted twice.
  env.window.innerHeight = 440
  listeners.keyboardDidShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '40px')
  assert.equal(events.at(-1).detail.height, 40)
  assert.equal(events.at(-1).detail.keyboardHeight, 400)
  assert.equal(env.document.documentElement.classList.contains('synaplan-keyboard-open'), true)

  listeners.keyboardWillHide()
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')
  assert.equal(env.document.documentElement.classList.contains('synaplan-keyboard-open'), false)
  assert.equal(events.at(-1).detail.height, 0)
  assert.equal(events.at(-1).detail.keyboardHeight, 0)
})

test('keyboard inset keeps the overlay height when Samsung only pans the visual viewport', () => {
  const { env, listeners, events } = loadKeyboardEnv()
  env.window.visualViewport = { offsetTop: 360, height: 440, addEventListener() {} }

  listeners.keyboardWillShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '400px')
  assert.equal(events.at(-1).detail.height, 400)
  assert.equal(events.at(-1).detail.keyboardHeight, 400)
  const style = env.document.getElementById('synaplan-keyboard-open-style')
  assert.equal(style.textContent.includes('scroll-margin-bottom:16px'), true)
  assert.equal(style.textContent.includes('--keyboard-inset-height'), false)

  // A real shrink of the whole IME height drops the CSS inset to 0, but the
  // SPA keeps the IME height for its scroll assist.
  env.window.visualViewport = { offsetTop: 0, height: 800, addEventListener() {} }
  env.window.innerHeight = 400
  listeners.keyboardDidShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')
  assert.equal(events.at(-1).detail.height, 0)
  assert.equal(events.at(-1).detail.keyboardHeight, 400)
})

test('keyboard frames own the inset while a field is focused and subtract the layout shrink', () => {
  const enabled = []
  const { env, listeners, events } = loadKeyboardEnv({
    SynaplanKeyboardDock: {
      setEnabled(options) {
        enabled.push(options.enabled)
        return Promise.resolve()
      },
    },
  })

  env.window.SynaplanChatKeyboard.setDocked(true)
  assert.deepEqual(enabled, [true])

  // The show event carries the final height. Publishing it would jump the
  // page while the keyboard is still moving.
  listeners.keyboardWillShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], undefined)
  assert.equal(env.document.documentElement.classList.contains('synaplan-keyboard-open'), true)
  assert.equal(events.length, 0)

  env.window.__synaplanKeyboardFrame(120)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '120px')
  assert.equal(events.length, 0)
  env.window.__synaplanKeyboardFrame(400)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '400px')

  // Did-show is the one event the SPA gets to reveal the field; it re-runs
  // the same formula on the live overlap.
  listeners.keyboardDidShow({ keyboardHeight: 400 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '400px')
  assert.equal(events.length, 1)
  assert.equal(events[0].detail.height, 400)
  assert.equal(events[0].detail.keyboardHeight, 400)

  // Samsung shrinks the WebView under the open keyboard: same overlap, less
  // inset. No double lift.
  env.window.innerHeight = 440
  env.window.__synaplanKeyboardFrame(400)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '40px')

  // Blur via a control: the frames keep flowing until the keyboard is gone.
  env.window.SynaplanChatKeyboard.setDocked(false)
  assert.deepEqual(enabled, [true, false])
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '40px')

  listeners.keyboardWillHide()
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '40px')
  assert.equal(events.length, 1)

  env.window.innerHeight = 800
  env.window.__synaplanKeyboardFrame(40)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '40px')
  env.window.__synaplanKeyboardFrame(0)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')

  listeners.keyboardDidHide()
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')
  assert.equal(env.document.documentElement.classList.contains('synaplan-keyboard-open'), false)
  assert.equal(events.at(-1).detail.height, 0)
})

test('keyboard frames ignore a stray zero while the keyboard is up', () => {
  const { env, listeners } = loadKeyboardEnv({
    SynaplanKeyboardDock: { setEnabled: () => Promise.resolve() },
  })
  env.window.SynaplanChatKeyboard.setDocked(true)
  listeners.keyboardWillShow({ keyboardHeight: 400 })
  env.window.__synaplanKeyboardFrame(400)
  listeners.keyboardDidShow({ keyboardHeight: 400 })

  // A second field takes focus; the probe reports 0 once before it settles.
  env.window.__synaplanKeyboardFrame(0)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '400px')

  // A real hide passes through small values first and is followed.
  listeners.keyboardWillHide()
  env.window.__synaplanKeyboardFrame(12)
  env.window.__synaplanKeyboardFrame(0)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')
})

test('keyboard did-show lands the final height once when no frame ever arrived', () => {
  const { env, listeners, events } = loadKeyboardEnv()
  // An older binary has no frame plugin: setDocked is accepted and ignored.
  env.window.SynaplanChatKeyboard.setDocked(true)
  listeners.keyboardWillShow({ keyboardHeight: 300 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], undefined)
  listeners.keyboardDidShow({ keyboardHeight: 300 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '300px')
  assert.equal(events.length, 1)
  listeners.keyboardWillHide()
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')
})

test('keyboard inset re-measures the layout baseline after a rotation with the keyboard closed', () => {
  const { env, listeners } = loadKeyboardEnv()
  // Landscape: the WebView is 360px tall before the keyboard opens. Without
  // the re-measure the 440px difference to the portrait baseline would be
  // mistaken for a shrink and swallow the whole inset.
  env.window.innerHeight = 360
  env.window.innerWidth = 800
  env.window.listeners.resize()
  listeners.keyboardWillShow({ keyboardHeight: 200 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '200px')
})

test('a height drop right before the show event is the keyboard, not a new baseline', () => {
  const { env, listeners } = loadKeyboardEnv({
    SynaplanKeyboardDock: { setEnabled: () => Promise.resolve() },
  })
  env.window.SynaplanChatKeyboard.setDocked(true)
  // The WebView lays out its shrunk height before Capacitor's event lands.
  env.window.innerHeight = 527
  env.window.listeners.resize()
  env.window.__synaplanKeyboardFrame(336)
  listeners.keyboardWillShow({ keyboardHeight: 336 })
  listeners.keyboardDidShow({ keyboardHeight: 336 })
  // 800 - 527 = 273 already taken by the WebView; the remainder is the inset.
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '63px')

  // Hide: the did-hide event lands while the WebView is still short. The
  // short height must not become the baseline for the next show.
  listeners.keyboardWillHide()
  env.window.__synaplanKeyboardFrame(0)
  listeners.keyboardDidHide()
  env.window.innerHeight = 800
  env.window.listeners.resize()
  env.window.innerHeight = 527
  env.window.listeners.resize()
  env.window.__synaplanKeyboardFrame(336)
  listeners.keyboardDidShow({ keyboardHeight: 336 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '63px')
})

test('a quiet height drop with the keyboard closed becomes the baseline', () => {
  const { env, listeners } = loadKeyboardEnv()
  // Multi-window: the page got shorter and no keyboard followed.
  env.window.innerHeight = 600
  env.window.listeners.resize()
  env.advance(600)
  listeners.keyboardWillShow({ keyboardHeight: 300 })
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '300px')
})

test('keyboard inset rebases when a shrinking WebView rotates under the open keyboard', () => {
  const { env, listeners } = loadKeyboardEnv({
    SynaplanKeyboardDock: { setEnabled: () => Promise.resolve() },
  })
  env.window.SynaplanChatKeyboard.setDocked(true)
  // Landscape, 360px tall; the WebView gives the whole keyboard up itself.
  env.window.innerHeight = 360
  env.window.innerWidth = 860
  env.window.listeners.resize()
  listeners.keyboardWillShow({ keyboardHeight: 240 })
  env.window.innerHeight = 120
  env.window.__synaplanKeyboardFrame(240)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')

  // Rotate to portrait with the keyboard still up. The 360px landscape
  // baseline must not turn the 527px remainder into "no shrink" and publish
  // the whole keyboard on top of a WebView that already made room.
  env.window.innerHeight = 527
  env.window.innerWidth = 412
  env.window.listeners.resize()
  env.window.__synaplanKeyboardFrame(336)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '0px')

  // The hide measures the exact portrait height; the next show is precise.
  listeners.keyboardWillHide()
  env.window.__synaplanKeyboardFrame(0)
  env.window.innerHeight = 839
  listeners.keyboardDidHide()
  listeners.keyboardWillShow({ keyboardHeight: 336 })
  env.window.innerHeight = 527
  env.window.__synaplanKeyboardFrame(336)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '24px')
})

test('keyboard inset follows the new keyboard height when an overlay WebView rotates', () => {
  const { env, listeners } = loadKeyboardEnv({
    SynaplanKeyboardDock: { setEnabled: () => Promise.resolve() },
  })
  env.window.SynaplanChatKeyboard.setDocked(true)
  // iOS keeps the WebView at full height; landscape keyboard 200px.
  env.window.innerHeight = 360
  env.window.innerWidth = 860
  env.window.listeners.resize()
  listeners.keyboardWillShow({ keyboardHeight: 200 })
  env.window.__synaplanKeyboardFrame(200)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '200px')

  // Rotation to portrait: full height again, the frames carry the new height.
  env.window.innerHeight = 800
  env.window.innerWidth = 400
  env.window.listeners.resize()
  env.window.__synaplanKeyboardFrame(340)
  assert.equal(env.document.documentElement.styleProps['--keyboard-inset-height'], '340px')
})

test('keyboard inset survives an iPhone rotation with the keyboard open', () => {
  const { env, listeners } = loadKeyboardEnv({
    SynaplanKeyboardDock: { setEnabled: () => Promise.resolve() },
  })
  env.window.Capacitor.getPlatform = () => 'ios'
  const inset = () => env.document.documentElement.styleProps['--keyboard-inset-height']
  const layout = (width, height) => {
    env.window.innerWidth = width
    env.window.innerHeight = height
    env.window.listeners.resize()
  }
  const show = (px) => {
    listeners.keyboardWillShow({ keyboardHeight: px })
    env.window.__synaplanKeyboardFrame(px)
    listeners.keyboardDidShow({ keyboardHeight: px })
  }
  const hide = () => {
    listeners.keyboardWillHide()
    listeners.keyboardDidHide()
  }
  layout(402, 874)
  env.window.SynaplanChatKeyboard.setDocked(true)
  show(328)
  assert.equal(inset(), '328px')

  // Event order recorded on an iPhone 18 Pro: iOS hides and shows the keyboard
  // for the new orientation while the page still has the old size, and the
  // WebView passes through 402x402.
  for (let turn = 0; turn < 2; turn += 1) {
    hide()
    show(224)
    layout(402, 402)
    layout(874, 402)
    env.window.__synaplanKeyboardFrame(224)
    assert.equal(inset(), '224px')

    hide()
    show(328)
    layout(402, 402)
    layout(402, 874)
    env.window.__synaplanKeyboardFrame(328)
    assert.equal(inset(), '328px')
  }
})

test('CarPlay session bridge pushes the server and UI language on load and when hidden', async () => {
  const calls = []
  const env = loadBootstrap({
    storage: { 'synaplan.serverUrl': 'https://chat.example.test/', language: 'de' },
    extraPlugins: {
      SynaplanCarSession: {
        update(payload) {
          calls.push(payload)
          return Promise.resolve()
        },
      },
    },
  })
  env.fireDomContentLoaded()
  await env.flushMicrotasks()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].serverUrl, 'https://chat.example.test')
  assert.equal(calls[0].language, 'de')
  // Tokens never cross the bridge; the native store reads the Keychain itself.
  assert.deepEqual(Object.keys(calls[0]).sort(), ['language', 'serverUrl'])

  env.setVisibility('visible')
  await env.flushMicrotasks()
  assert.equal(calls.length, 1)

  env.window.localStorage.setItem('language', 'tr')
  env.setVisibility('hidden')
  await env.flushMicrotasks()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].language, 'tr')
})

test('CarPlay session bridge follows a language the SPA settles after load', async () => {
  const calls = []
  const env = loadBootstrap({
    extraPlugins: {
      SynaplanCarSession: {
        update(payload) {
          calls.push(payload)
          return Promise.resolve()
        },
      },
    },
  })
  env.fireDomContentLoaded()
  await env.flushMicrotasks()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].language, '')

  // Sign-in applies the account language while the phone scene stays visible.
  env.window.localStorage.setItem('language', 'de')
  env.document.documentElement.setAttribute('lang', 'de')
  await env.flushMicrotasks()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].language, 'de')

  env.document.documentElement.setAttribute('lang', 'de')
  env.document.body.appendChild(env.document.createElement('div'))
  await env.flushMicrotasks()
  assert.equal(calls.length, 2, 'an unchanged language is not pushed again')
})

test('CarPlay session bridge tolerates a missing or failing plugin', async () => {
  const missing = loadBootstrap()
  missing.fireDomContentLoaded()
  missing.setVisibility('hidden')
  await missing.flushMicrotasks()

  const failing = loadBootstrap({
    extraPlugins: {
      SynaplanCarSession: {
        update: () => Promise.reject(new Error('not implemented')),
      },
    },
  })
  failing.fireDomContentLoaded()
  failing.setVisibility('hidden')
  await failing.flushMicrotasks()
  assert.match(failing.viewportContent(), /user-scalable=no/)
})

test('app info reports the installed binary and the bundled Synaplan release', async () => {
  const env = loadBootstrap({
    extraPlugins: { App: { getInfo: () => Promise.resolve({ version: '5.3.1', build: '214' }) } },
  })
  env.window.__SYNAPLAN_APP_VERSION__ = '4.0.4'
  env.window.__SYNAPLAN_WEB_VERSION__ = '5.4.0'
  const versions = await env.window.SynaplanAppInfo.getVersions()
  assert.deepEqual({ ...versions }, { app: '5.3.1', build: '214', web: '5.4.0' })
})

test('app info resolves empty when the App plugin is missing or fails', async () => {
  const missing = loadBootstrap()
  missing.window.__SYNAPLAN_WEB_VERSION__ = '5.4.0'
  assert.deepEqual(
    { ...(await missing.window.SynaplanAppInfo.getVersions()) },
    {
      app: '',
      build: '',
      web: '5.4.0',
    }
  )

  const failing = loadBootstrap({
    extraPlugins: { App: { getInfo: () => Promise.reject(new Error('unavailable')) } },
  })
  assert.deepEqual(
    { ...(await failing.window.SynaplanAppInfo.getVersions()) },
    {
      app: '',
      build: '',
      web: '',
    }
  )
})
