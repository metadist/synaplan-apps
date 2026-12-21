/*
 * The web layer and this binary meet at a fixed surface: the native plugins the
 * SPA imports and the `window.Synaplan*` bridges it reads. The pinned `synaplan`
 * revision lists that surface in `frontend/native-contract.json`, and a test
 * there keeps the list equal to its code.
 *
 * This test compares the list with what the binary provides. A web bundle ships
 * over the air ahead of the binaries that are installed, so the web layer guards
 * every native call and a plugin may be missing here for a while. What is
 * missing is named in PENDING_IN_BINARY, so the gap is a decision on record and
 * not something a release finds out. See docs/OTA_POLICY.md, "The native
 * contract".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONTRACT = join(ROOT, 'synaplan', 'frontend', 'native-contract.json')

// Plugins the web layer already calls behind a guard and this binary does not
// bundle yet. This list only shrinks: adding the plugin to package.json (a
// native change, so a store binary) removes its entry. Do not add an entry to
// get a red test green without checking that the web layer degrades without
// the plugin.
export const PENDING_IN_BINARY = {
  '@capacitor-community/keep-awake':
    'The live-voice wake lock falls back to the browser Screen Wake Lock API and ignores a missing plugin.',
}

// Globals a native plugin defines by itself, with the dependency that brings it.
export const PLUGIN_GLOBALS = {
  CdvPurchase: 'cordova-plugin-purchase',
}

// Bridges are defined by the bootstrap as `window.<name> = {`.
export function providedBridges(bootstrapSource) {
  return new Set(
    [...bootstrapSource.matchAll(/^\s*window\.(Synaplan[A-Z]\w*)\s*=/gm)].map((match) => match[1])
  )
}

const major = (range) => /\d+/.exec(String(range))?.[0]

// `webDependencies` are the versions the web layer builds against. The script
// half of a plugin talks to its native half, so both have to be the same major.
export function compareNativeContract({
  contract,
  dependencies,
  webDependencies = {},
  bridges,
  pending,
  pluginGlobals = PLUGIN_GLOBALS,
}) {
  const missingPlugins = contract.plugins.filter(
    (name) => !(name in dependencies) && !(name in pending)
  )
  const missingBridges = contract.bridges.filter((name) =>
    name in pluginGlobals ? !(pluginGlobals[name] in dependencies) : !bridges.has(name)
  )
  const stalePending = Object.keys(pending).filter(
    (name) => name in dependencies || !contract.plugins.includes(name)
  )
  const versionMismatch = contract.plugins.filter(
    (name) =>
      name in dependencies &&
      name in webDependencies &&
      major(dependencies[name]) !== major(webDependencies[name])
  )
  return { missingPlugins, missingBridges, stalePending, versionMismatch }
}

const fixture = {
  contract: {
    schemaVersion: 1,
    plugins: ['@capacitor/app', '@capacitor/share', '@example/capacitor-later'],
    bridges: ['SynaplanCamera', 'SynaplanServer'],
  },
  dependencies: { '@capacitor/app': '^8.0.0', '@capacitor/share': '^8.0.0' },
  bridges: new Set(['SynaplanCamera', 'SynaplanServer', 'SynaplanExtra']),
  pending: { '@example/capacitor-later': 'guarded' },
}

test('a binary that provides the whole contract passes', () => {
  assert.deepEqual(compareNativeContract(fixture), {
    missingPlugins: [],
    missingBridges: [],
    stalePending: [],
    versionMismatch: [],
  })
})

test('a plugin the web layer builds against in another major is reported', () => {
  const result = compareNativeContract({
    ...fixture,
    webDependencies: { '@capacitor/app': '^9.1.0', '@capacitor/share': '^8.4.0' },
  })
  assert.deepEqual(result.versionMismatch, ['@capacitor/app'])
})

test('a global of a native plugin counts as provided when the plugin is bundled', () => {
  const contract = { ...fixture.contract, bridges: ['CdvPurchase'] }
  assert.deepEqual(compareNativeContract({ ...fixture, contract }).missingBridges, ['CdvPurchase'])
  assert.deepEqual(
    compareNativeContract({
      ...fixture,
      contract,
      dependencies: { ...fixture.dependencies, 'cordova-plugin-purchase': '^13.0.0' },
    }).missingBridges,
    []
  )
})

test('a plugin or bridge the binary lacks is reported', () => {
  const result = compareNativeContract({
    ...fixture,
    dependencies: { '@capacitor/app': '^8.0.0' },
    bridges: new Set(['SynaplanCamera']),
  })
  assert.deepEqual(result.missingPlugins, ['@capacitor/share'])
  assert.deepEqual(result.missingBridges, ['SynaplanServer'])
})

test('a pending entry is stale once the plugin is bundled or no longer called', () => {
  assert.deepEqual(
    compareNativeContract({
      ...fixture,
      dependencies: { ...fixture.dependencies, '@example/capacitor-later': '^1.0.0' },
    }).stalePending,
    ['@example/capacitor-later']
  )
  assert.deepEqual(
    compareNativeContract({ ...fixture, pending: { '@example/capacitor-gone': 'guarded' } })
      .stalePending,
    ['@example/capacitor-gone']
  )
})

test('bridges are read from the bootstrap assignments only', () => {
  const source = [
    '  window.SynaplanServer = {',
    '  window.SynaplanCamera = Object.freeze({',
    '  // window.SynaplanGhost = {',
    '  if (window.SynaplanHaptics) return',
    '  window.__SYNAPLAN_ENV__ = env',
  ].join('\n')
  assert.deepEqual([...providedBridges(source)].sort(), ['SynaplanCamera', 'SynaplanServer'])
})

test('every pending plugin says why the web layer works without it', () => {
  for (const [name, reason] of Object.entries(PENDING_IN_BINARY)) {
    assert.ok(reason.trim().length > 20, name)
  }
})

// A pin from before the contract existed has no file to compare. The check
// starts with the first pin that carries it.
test(
  'this binary provides the native surface the pinned web layer calls',
  {
    skip: existsSync(CONTRACT) ? false : 'the pinned synaplan revision has no native contract yet',
  },
  () => {
    const contract = JSON.parse(readFileSync(CONTRACT, 'utf-8'))
    assert.equal(contract.schemaVersion, 1)
    const { dependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'))
    const web = JSON.parse(
      readFileSync(join(ROOT, 'synaplan', 'frontend', 'package.json'), 'utf-8')
    )
    const result = compareNativeContract({
      contract,
      dependencies,
      webDependencies: { ...web.devDependencies, ...web.dependencies },
      bridges: providedBridges(readFileSync(join(ROOT, 'app', 'synaplan-native.js'), 'utf-8')),
      pending: PENDING_IN_BINARY,
    })

    assert.deepEqual(
      result.missingPlugins,
      [],
      'The pinned web layer imports native plugins this binary does not bundle. Add the plugin ' +
        '(a store binary), or record it in PENDING_IN_BINARY after checking that the web layer ' +
        'degrades without it.'
    )
    assert.deepEqual(
      result.missingBridges,
      [],
      'The pinned web layer reads bridges that app/synaplan-native.js does not define.'
    )
    assert.deepEqual(
      result.versionMismatch,
      [],
      'The pinned web layer builds against another major version of a plugin than this binary bundles.'
    )
    assert.deepEqual(
      result.stalePending,
      [],
      'PENDING_IN_BINARY names a plugin that is bundled now or that the web layer stopped calling.'
    )
  }
)
