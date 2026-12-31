import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  evaluateCanary,
  evaluateOtaHealth,
  extractAdoption,
  statisticsUrl,
} from '../scripts/ota-health.mjs'
import { collectDrift, scanNativeServerUrl } from '../scripts/release-drift.mjs'
import { createReleaseRoute, readReleaseRoute } from '../scripts/release-route.mjs'
import { classifyReleaseRoute, runReleaseDrill } from '../scripts/release-drill.mjs'
import {
  ROOT,
  appVersion,
  bundleVersion,
  checkServiceWorkerGuard,
  compareVersions,
  nextStoreVersion,
  resolveSubmoduleTag,
  validatePublicOtaConfig,
} from '../scripts/release-lib.mjs'
import {
  appStoreConnectToken,
  closedTrainVersion,
  normalizePrivateKey,
  preflightProblem,
  verifyAppStoreConnectToken,
} from '../scripts/store-preflight.mjs'
import { planStoreVersion } from '../scripts/store-version.mjs'
import { createReleaseManifest } from '../scripts/release-manifest.mjs'
import { stampReleaseSigning } from '../scripts/ios-signing.mjs'
import { normalizePublicKey, publicKeyProblem } from '../scripts/ota-key.mjs'
import {
  rejectMovingBranch,
  storeVersionFor,
  updateReleaseRecords,
} from '../scripts/sync-synaplan.mjs'

const read = (path) => readFileSync(join(ROOT, path), 'utf8')

test('bundle versions bind app, Synaplan ref/SHA, and CI build', () => {
  const first = bundleVersion({
    version: '4.0.0',
    sha: 'a'.repeat(40),
    tag: 'v4.0.0',
    build: '100',
  })
  const second = bundleVersion({
    version: '4.0.0',
    sha: 'a'.repeat(40),
    tag: 'v4.0.0',
    build: '101',
  })
  // The base is the NEXT patch: a prerelease of the app version itself would
  // sort below the native binary and Capgo would refuse it as a downgrade.
  assert.equal(first, '4.0.1-synaplan.4-0-0.aaaaaaaaaaaa.ci.100')
  assert.notEqual(first, second)
  assert.throws(() => bundleVersion({ version: '4.0', sha: 'a'.repeat(40), build: '1' }))
})

test('production self-hosted OTA endpoints require HTTPS', () => {
  assert.throws(
    () =>
      validatePublicOtaConfig({
        SYNAPLAN_ENV: 'prod',
        SYNAPLAN_OTA_UPDATE_URL: 'http://updates.example.test',
      }),
    /must use HTTPS/
  )
  assert.deepEqual(
    validatePublicOtaConfig({
      SYNAPLAN_ENV: 'prod',
      SYNAPLAN_OTA_UPDATE_URL: 'https://updates.example.test',
      SYNAPLAN_OTA_CHANNEL_URL: 'https://channels.example.test',
      SYNAPLAN_OTA_STATS_URL: 'https://stats.example.test',
      SYNAPLAN_OTA_PUBLIC_KEY: 'public-key',
      SYNAPLAN_OTA_DEFAULT_CHANNEL: 'stable',
    }),
    {
      updateUrl: 'https://updates.example.test',
      channelUrl: 'https://channels.example.test',
      statsUrl: 'https://stats.example.test',
      publicKey: 'public-key',
      defaultChannel: 'stable',
    }
  )
})

test('release manifest contains deterministic checksums and native compatibility', () => {
  const directory = mkdtempSync(join(tmpdir(), 'synaplan-release-'))
  try {
    writeFileSync(join(directory, 'index.html'), '<h1>Synaplan</h1>\n')
    writeFileSync(join(directory, 'app.js'), 'console.info("bundle")\n')
    writeFileSync(join(directory, 'openapi-contract.sha256'), `${'a'.repeat(64)}\n`)
    const manifest = createReleaseManifest({
      distDir: directory,
      env: {
        SYNAPLAN_BUILD_NUMBER: '77',
        SYNAPLAN_NATIVE_BUILD: '77',
        SYNAPLAN_OTA_DEFAULT_CHANNEL: 'candidate',
      },
      generatedAt: '2026-07-10T08:00:00.000Z',
    })
    assert.equal(manifest.app.version, appVersion())
    assert.equal(manifest.app.nativeCompatibility.minVersion, appVersion())
    assert.equal(manifest.app.nativeCompatibility.maxVersion, appVersion())
    assert.equal(manifest.app.nativeCompatibility.androidVersionCode, 77)
    assert.equal(manifest.channel, 'candidate')
    assert.equal(manifest.apiContractSha256, 'a'.repeat(64))
    assert.deepEqual(
      manifest.files.map((file) => file.path),
      ['app.js', 'index.html', 'openapi-contract.sha256']
    )
    assert.ok(manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('release drill routes backend, conforming OTA, and native changes', () => {
  assert.deepEqual(
    runReleaseDrill().map((scenario) => scenario.result.route),
    ['backend-only', 'ota-candidate', 'store-required']
  )
  assert.equal(
    classifyReleaseRoute(['synaplan/frontend/src/services/purchases.ts'], {
      conforming: true,
    }).route,
    'store-required'
  )
  assert.equal(
    classifyReleaseRoute(['synaplan/frontend/src/components/NewBehavior.vue'], {
      conforming: true,
    }).route,
    'store-required'
  )
})

test('native service-worker registrations require an explicit native guard', () => {
  assert.deepEqual(checkServiceWorkerGuard('navigator.serviceWorker.register("/sw.js")'), {
    registrations: 1,
    guarded: false,
  })
  assert.deepEqual(
    checkServiceWorkerGuard(
      'if (!isNativeApp()) { navigator.serviceWorker.register("/service-worker.js") }'
    ),
    { registrations: 1, guarded: true }
  )
})

test('bootstrap drift check only warns when a build manifest is absent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'synaplan-drift-'))
  try {
    const result = collectDrift({
      bootstrap: true,
      manifestPath: join(directory, 'missing-release-manifest.json'),
    })
    // Asserting an empty error list made this unit test depend on the live
    // repository: a shallow submodule clone, or a worktree that has not been
    // updated to the pin yet, failed it for reasons it does not describe. The
    // recorded release state is checked by `npm run check:release` instead.
    assert.deepEqual(
      result.errors.filter((error) => error.includes('Release manifest')),
      []
    )
    assert.ok(result.warnings.some((warning) => warning.includes('Release manifest')))
    assert.deepEqual(result.serviceWorkers.unguardedFiles, [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a workflow that checks out the submodule can resolve its release tag', () => {
  // The drill cloned the submodule with --depth=1. Once the pin was no longer
  // the tip of synaplan/main, git fetched the bare SHA without any refs, so
  // `git describe` found no tag and the drift check reported the correct pin
  // v4.4.2 as drift against the very commit that tag names.
  const workflows = join(ROOT, '.github', 'workflows')
  for (const entry of readdirSync(workflows)) {
    const content = readFileSync(join(workflows, entry), 'utf8')
    const checkouts = content.match(/submodules: recursive/g)?.length ?? 0
    if (checkouts === 0) continue
    assert.equal(content.match(/fetch-depth: 0/g)?.length ?? 0, checkouts, entry)
  }
})

test('an unverifiable synaplan pin is not reported as drift', () => {
  // Only a real release tag is resolved, and only through refs/tags, so a
  // branch that happens to point at the pinned commit cannot pass as a pin.
  assert.equal(resolveSubmoduleTag('main'), null)
  assert.equal(resolveSubmoduleTag('refs/heads/main'), null)
  assert.equal(resolveSubmoduleTag('HEAD'), null)
  assert.equal(resolveSubmoduleTag('v0.0.0-does-not-exist'), null)

  // A clone without tags cannot confirm a correct pin either, so it stays an
  // error — but one that names the checkout instead of a drift that is not there.
  const source = read('scripts/release-drift.mjs')
  assert.match(source, /cannot be verified: the synaplan submodule was cloned/)
  assert.match(source, /check out with fetch-depth: 0/)
})

test('the release drill runs on main and not only once a month', () => {
  const workflow = read('.github/workflows/release-drill.yml')
  // ci.yml is pull_request only, so nothing verified main after a sync merged.
  assert.match(workflow, /push:\n\s+branches: \[main\]/)
  assert.match(workflow, /cron: '17 6 \* \* 1'/)
  // The recorded release state is checked deliberately here rather than as a
  // side effect of a unit test asserting an empty drift error list.
  assert.match(workflow, /run: npm run check:release/)
})

test('sync rejects moving main branches and updates release records deterministically in dry-run', () => {
  for (const ref of ['main', 'master', 'origin/main', 'refs/heads/main', 'HEAD']) {
    assert.throws(() => rejectMovingBranch(ref), /Refusing to pin/)
  }
  const compatibilityBefore = read('docs/COMPATIBILITY.md')
  const identifiersBefore = read('docs/IDENTIFIERS.md')
  const result = updateReleaseRecords({ version: '4.0.0', ref: 'v4.0.0', dryRun: true })
  assert.match(result.compatibility, /`v4\.0\.0`/)
  assert.doesNotMatch(result.compatibility, /_\(development\)_ 4\.0\.0/)
  assert.match(result.compatibility, /Reviewed mobile baseline v4\.0\.0/)
  assert.match(result.identifiers, /Current pin:\*\* `v4\.0\.0`/)
  assert.equal(read('docs/COMPATIBILITY.md'), compatibilityBefore)
  assert.equal(read('docs/IDENTIFIERS.md'), identifiersBefore)
})

test('version order is numeric, so 4.0.10 follows 4.0.9', () => {
  assert.equal(compareVersions('4.0.10', '4.0.9'), 1)
  assert.equal(compareVersions('5.4.0', '5.4.0'), 0)
  assert.equal(compareVersions('v5.3.1', '5.4.0'), -1)
  assert.equal(compareVersions('latest', '5.4.0'), null)
})

test('a store binary takes the Synaplan version and only counts up on its own when already there', () => {
  assert.equal(nextStoreVersion('4.0.4', 'v5.3.1'), '5.3.1')
  assert.equal(nextStoreVersion('4.0.4', 'v5.4'), '5.4.0')
  assert.equal(nextStoreVersion('5.3.1', 'v5.3.1'), '5.3.2')
  assert.equal(nextStoreVersion('5.3.2', 'v5.3.1'), '5.3.3')
  assert.equal(nextStoreVersion('5.3.2', 'v5.3.10'), '5.3.10')
  assert.equal(nextStoreVersion('5.10.0', 'v5.9.9'), '5.10.1')
  // A SHA pin or a prerelease tag has no store version of its own.
  assert.equal(nextStoreVersion('5.3.1', 'a'.repeat(40)), '5.3.2')
  assert.equal(nextStoreVersion('5.3.1', 'v5.4.0-rc.1'), '5.3.2')
  assert.throws(() => nextStoreVersion('5.3', 'v5.3.1'), /plain semver/)
})

test('repeating a synchronization for the pinned release keeps the app version', () => {
  const sha = 'b'.repeat(40)
  assert.equal(storeVersionFor({ previousSha: sha, sha, ref: 'v5.3.1', current: '5.3.1' }), '5.3.1')
  assert.equal(
    storeVersionFor({ previousSha: 'c'.repeat(40), sha, ref: 'v5.3.1', current: '4.0.4' }),
    '5.3.1'
  )
})

test('a manual store version bump records the compatibility row without writing on dry-run', () => {
  const compatibilityBefore = read('docs/COMPATIBILITY.md')
  const identifiersBefore = read('docs/IDENTIFIERS.md')
  const packageBefore = read('package.json')
  const plan = planStoreVersion({
    current: '5.4.0',
    tag: 'v5.4.0',
    sha: 'd'.repeat(40),
    dryRun: true,
  })
  assert.equal(plan.next, '5.4.1')
  assert.equal(plan.ref, 'v5.4.0')
  assert.match(plan.records.compatibility, /\| 5\.4\.1 \|/)
  assert.match(plan.records.identifiers, /Current pin:\*\* `v5\.4\.0`/)
  assert.equal(read('docs/COMPATIBILITY.md'), compatibilityBefore)
  assert.equal(read('docs/IDENTIFIERS.md'), identifiersBefore)
  assert.equal(read('package.json'), packageBefore)
})

test('a closed App Store train is the highest version that is not still open', () => {
  assert.equal(
    closedTrainVersion([
      { versionString: '5.4.0', state: 'READY_FOR_SALE' },
      { versionString: '4.0.3', state: 'READY_FOR_SALE' },
    ]).version,
    '5.4.0'
  )
  assert.equal(
    closedTrainVersion([
      { versionString: '5.4.0', state: 'IN_REVIEW' },
      { versionString: '4.0.3', state: 'READY_FOR_SALE' },
    ]).version,
    '4.0.3'
  )
  // A rejected binary has to be uploadable again under the same version.
  assert.equal(closedTrainVersion([{ versionString: '5.4.0', state: 'INVALID_BINARY' }]), null)
  assert.equal(closedTrainVersion([{ versionString: '5.4.0', state: 'IN_REVIEW' }]), null)
  assert.equal(closedTrainVersion([]), null)
  assert.equal(
    closedTrainVersion([
      { versionString: '4.0.10', state: 'READY_FOR_SALE' },
      { versionString: '4.0.9', state: 'READY_FOR_SALE' },
    ]).version,
    '4.0.10'
  )
  // A state this list does not know is closed, and the caller can see which one.
  assert.deepEqual(closedTrainVersion([{ versionString: '5.4.0', state: 'PENDING_CONTRACT' }]), {
    version: '5.4.0',
    state: 'PENDING_CONTRACT',
  })
  assert.throws(
    () => closedTrainVersion([{ versionString: 'latest', state: 'READY_FOR_SALE' }]),
    /plain semver/
  )
})

test('the preflight only stops a build that is not above the closed train', () => {
  const closed = { version: '5.4.0', state: 'READY_FOR_SALE' }
  assert.match(
    preflightProblem({ current: '5.4.0', closed }),
    /not above 5\.4\.0 \(READY_FOR_SALE\)/
  )
  assert.match(preflightProblem({ current: '5.4.0', closed }), /npm run release:version/)
  assert.equal(preflightProblem({ current: '5.4.1', closed }), null)
  assert.equal(preflightProblem({ current: '5.4.0', closed: null }), null)
  assert.match(
    preflightProblem({ current: '4.0.9', closed: { version: '4.0.10', state: 'READY_FOR_SALE' } }),
    /not above 4\.0\.10/
  )
  assert.equal(
    preflightProblem({ current: '4.0.10', closed: { version: '4.0.9', state: 'READY_FOR_SALE' } }),
    null
  )
})

test('an App Store Connect token is a short-lived ES256 JWT', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const token = appStoreConnectToken({
    keyId: 'KEYID1234',
    issuerId: 'issuer-id',
    privateKey: pem,
    now: 1_700_000_000_000,
  })
  const [headerPart, payloadPart, signaturePart] = token.split('.')
  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString())
  const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString())
  assert.equal(header.alg, 'ES256')
  assert.equal(header.kid, 'KEYID1234')
  assert.equal(payload.aud, 'appstoreconnect-v1')
  assert.equal(payload.iss, 'issuer-id')
  assert.ok(payload.exp - payload.iat <= 20 * 60)
  assert.ok(payload.exp > payload.iat)
  assert.equal(Buffer.from(signaturePart, 'base64url').length, 64)
  assert.equal(verifyAppStoreConnectToken(token, publicKey), true)
  // A key pasted into a single-line secret keeps its escaped newlines.
  assert.match(
    normalizePrivateKey('-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----'),
    /\nABC\n/
  )
  assert.throws(
    () => appStoreConnectToken({ keyId: 'k', issuerId: 'i', privateKey: 'not-a-key' }),
    /not a usable private key/
  )
})

test("the store build gives vue-tsc a heap above Node's default", () => {
  const workflow = read('.github/workflows/store-rc.yml')
  const build = workflow.indexOf('npm run build\n')
  assert.ok(build > 0)
  assert.match(workflow.slice(0, build), /NODE_OPTIONS: --max-old-space-size=6144/)
})

test('a store release candidate refuses a closed App Store train before it builds', () => {
  const workflow = read('.github/workflows/store-rc.yml')
  const preflight = workflow.indexOf('Require an open App Store version train')
  const install = workflow.indexOf('npm ci')
  assert.ok(preflight > 0)
  assert.ok(install > preflight)
  assert.match(
    workflow,
    /Require an open App Store version train\n\s+if: steps\.platforms\.outputs\.ios == 'true'/
  )
  assert.match(workflow, /node scripts\/store-preflight\.mjs --warn-only/)
  assert.match(workflow, /node scripts\/store-preflight\.mjs\n/)
  assert.match(workflow, /secrets\.APP_STORE_CONNECT_PRIVATE_KEY/)
})

test('a store-required synchronization commits the app version it sets', () => {
  const workflow = read('.github/workflows/sync-synaplan.yml')
  assert.match(workflow, /"\$CLASSIFICATION" = "store-required"[\s\S]*?--store-version/)
  assert.match(workflow, /git add synaplan [^\n]*\\\n\s+package\.json package-lock\.json/)
})

test('the bundle records the Synaplan release it was built from', () => {
  assert.match(read('build.sh'), /window\.__SYNAPLAN_WEB_VERSION__ = "\$\{WEB_VERSION\}"/)
  assert.match(read('scripts/dev-shell.mjs'), /__SYNAPLAN_WEB_VERSION__/)
})

test('a release route only accepts an immutable delivery decision', () => {
  const route = createReleaseRoute({
    tag: 'v4.0.7',
    sha: 'b'.repeat(40),
    classification: 'ota-candidate',
    recordedAt: '2026-07-10T08:00:00.000Z',
  })
  assert.equal(route.schemaVersion, 1)
  assert.equal(route.recordedAt, '2026-07-10T08:00:00.000Z')

  const base = { tag: 'v4.0.7', sha: 'b'.repeat(40), classification: 'ota-candidate' }
  assert.throws(() => createReleaseRoute({ ...base, tag: 'main' }), /exact release tag/)
  assert.throws(() => createReleaseRoute({ ...base, sha: 'b'.repeat(12) }), /full commit SHA/)
  assert.throws(
    () => createReleaseRoute({ ...base, classification: 'backend-only' }),
    /unknown delivery route/
  )

  const directory = mkdtempSync(join(tmpdir(), 'synaplan-route-'))
  try {
    const path = join(directory, 'release-route.json')
    writeFileSync(path, JSON.stringify({ ...route, classification: 'no-app-impact' }))
    assert.throws(() => readReleaseRoute(path), /unknown delivery route/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a native config that points at a dev server fails the release check', () => {
  const directory = mkdtempSync(join(tmpdir(), 'synaplan-native-'))
  try {
    const configPath = join(directory, 'ios', 'App', 'App', 'capacitor.config.json')
    mkdirSync(join(directory, 'ios', 'App', 'App'), { recursive: true })
    writeFileSync(configPath, JSON.stringify({ server: { url: 'http://192.168.1.20:5174' } }))
    assert.deepEqual(scanNativeServerUrl(directory), [
      'ios/App/App/capacitor.config.json points the WebView at a remote server: http://192.168.1.20:5174',
    ])
    writeFileSync(configPath, JSON.stringify({ server: { cleartext: true } }))
    assert.deepEqual(scanNativeServerUrl(directory), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('OTA health reads bundle adoption from the statistics rollup', () => {
  // A quiet channel must never look like a verdict: the rollup is daily, so an
  // empty result shortly after publishing is the normal case, not a failure.
  assert.equal(evaluateOtaHealth({ onBundle: 0, total: 4 }).status, 'inconclusive')
  assert.equal(evaluateOtaHealth({ onBundle: 90, total: 100 }).status, 'healthy')
  assert.equal(evaluateOtaHealth({ onBundle: 0, total: 100 }).status, 'unhealthy')
  assert.equal(
    evaluateOtaHealth({ onBundle: 0, total: 30, minDevices: 100 }).status,
    'inconclusive'
  )

  // `data` carries percentages and `metaCounts` the device counts, so only the
  // latter may be summed. The last reported day wins over earlier zeroes.
  assert.deepEqual(
    extractAdoption(
      {
        labels: ['2026-07-29', '2026-07-30'],
        datasets: [
          { label: '4.0.0-synaplan.abc', data: [0, 25], metaCounts: [0, 30] },
          { label: '4.0.0-synaplan.old', data: [100, 75], metaCounts: [120, 90] },
        ],
      },
      '4.0.0-synaplan.abc'
    ),
    { onBundle: 30, total: 120 }
  )
  assert.deepEqual(extractAdoption({}, '4.0.0'), { onBundle: 0, total: 0 })

  const window = { from: '2026-07-28T00:00:00.000Z', to: '2026-07-30T00:00:00.000Z' }
  assert.equal(
    statisticsUrl('https://api.example.test/statistics', '4.0.0-synaplan.abc', undefined, window),
    'https://api.example.test/statistics/app/com.synaplan.app/bundle_usage' +
      '?from=2026-07-28T00%3A00%3A00.000Z&to=2026-07-30T00%3A00%3A00.000Z'
  )
  assert.equal(
    statisticsUrl('https://stats.example.test/{appId}/{bundle}', '4.0.0'),
    'https://stats.example.test/com.synaplan.app/4.0.0'
  )
})

test('the public source repository cannot be granted write access here', () => {
  // Creating a repository dispatch event requires Contents write on this private
  // repository, and the caller's key is a secret of the PUBLIC source repository.
  // Being started as a workflow keeps that key at Actions write, so a leak cannot
  // push code here.
  const workflow = read('.github/workflows/sync-synaplan.yml')
  assert.doesNotMatch(workflow, /repository_dispatch/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /source_run_id:/)
})

test('a build refuses to ship without the OTA verification key', () => {
  // Entering the key as a secret leaves `vars.CAPGO_BUNDLE_PUBLIC_KEY` empty,
  // which drops `publicKey` from the config and disables signature verification
  // without any error. Both paths that reach a device must reject that.
  for (const workflow of ['.github/workflows/ota.yml', '.github/workflows/store-rc.yml']) {
    const content = read(workflow)
    assert.match(
      content,
      /SYNAPLAN_OTA_PUBLIC_KEY: \$\{\{ vars\.CAPGO_BUNDLE_PUBLIC_KEY \}\}/,
      workflow
    )
    assert.match(content, /node scripts\/ota-key\.mjs/, workflow)
  }
  assert.match(publicKeyProblem(undefined), /empty/)
})

test('a store release candidate can target one store while the other is unpublished', () => {
  const workflow = read('.github/workflows/store-rc.yml')
  // Android is built first, so an unconfigured second store must not be able to
  // fail the job before the store that is actually being shipped is reached.
  assert.match(
    workflow,
    /SELECTED: \$\{\{ inputs\.platforms \|\| vars\.STORE_PLATFORMS \|\| 'ios,android' \}\}/
  )
  for (const step of ['Import Android signing material', 'Build signed Android AAB']) {
    assert.match(
      workflow,
      new RegExp(`${step}\\n\\s+if: steps\\.platforms\\.outputs\\.android == 'true'`),
      step
    )
  }
  for (const step of ['Import iOS signing material', 'Build and export signed iOS archive']) {
    assert.match(
      workflow,
      new RegExp(`${step}\\n\\s+if: steps\\.platforms\\.outputs\\.ios == 'true'`),
      step
    )
  }
  // Uploading is gated separately, so a dry run cannot reach a store either.
  assert.match(workflow, /! inputs\.dry_run && steps\.platforms\.outputs\.ios == 'true'/)
  assert.match(workflow, /! inputs\.dry_run && steps\.platforms\.outputs\.android == 'true'/)
  // Promotion has to accept a candidate that only carries the store it was
  // built for, rather than insisting on both binaries.
  const promotion = read('.github/workflows/production-promotion.yml')
  assert.match(promotion, /\$PLATFORM" != "google" && "\$\{#ipas\[@\]\}" -ne 1/)
  assert.match(promotion, /\$PLATFORM" != "apple" && "\$\{#aabs\[@\]\}" -ne 1/)
})

test('an unusable OTA verification key fails the build instead of the app', () => {
  // A browser submits a textarea with CRLF, so a key pasted into the GitHub web
  // interface carries carriage returns. The updater plugin removes line feeds
  // but not carriage returns, cannot decode the key, and calls `fatalError` —
  // the shipped app died at launch on every device.
  const body = [
    'MIIBCgKCAQEAq5W3GA2yafbg7M4jrh0KIjmKAn5s473RDJpmwre6Xxv8Km9LB84r',
    'Fh8NveQb3U5rYEe8T+42rUH3vjkOdy8DA+SGBMYadIzGkM0otT2jhZQlVZnK23F5',
    'hYlI1sSJFzIYK+imIkqt5q6oUMSZG2Q/EPp0oVUEGy55jhxrjPYmVPVadZWUdk1c',
    'uBQm0Fole+Y93XazRr6URRbBKAIYi7mxEh9eWZfuN8OdtRNaAefFRS8QVHOuqWT0',
    'pyztAq+EfTMm3nNTXtPRU4F2m7T8xqI3HuQL9zQ903UJ+g0S2fTMAUJav/999aNK',
    'J6+5nSs8Ey1tFIkvtEsKEpTtwOQPbv1lvQIDAQAB',
  ]
  const pem = ['-----BEGIN RSA PUBLIC KEY-----', ...body, '-----END RSA PUBLIC KEY-----']
  assert.equal(publicKeyProblem(pem.join('\n')), null)
  assert.equal(publicKeyProblem(pem.join('\r\n')), null, 'carriage returns are removed')
  assert.equal(normalizePublicKey(pem.join('\r\n')), pem.join('\n'))
  assert.match(publicKeyProblem(''), /empty/)
  assert.match(publicKeyProblem(pem.join('\n').replace('MIIB', 'MI!B')), /base64/)
  // A syntactically clean but truncated key still has to be rejected.
  assert.match(
    publicKeyProblem(
      ['-----BEGIN RSA PUBLIC KEY-----', 'MIIBCgKC', '-----END RSA PUBLIC KEY-----'].join('\n')
    ),
    /DER/
  )

  // The app strips the carriage returns itself, and both release paths refuse
  // to ship a key that cannot be parsed.
  assert.match(read('capacitor.config.ts'), /SYNAPLAN_OTA_PUBLIC_KEY\?\.replace\(\/\\r\/g, ''\)/)
  for (const workflow of ['.github/workflows/ota.yml', '.github/workflows/store-rc.yml']) {
    assert.match(read(workflow), /node scripts\/ota-key\.mjs/, workflow)
  }
})

test('a TestFlight upload does not assign the build to an internal group', () => {
  const workflow = read('.github/workflows/store-rc.yml')
  // App Store Connect distributes to internal testers itself and answers
  // "Cannot add internal group to a build", which failed the run after the
  // binary had already been accepted.
  assert.doesNotMatch(workflow, /--groups "\$TESTFLIGHT_INTERNAL_GROUP"/)
  assert.match(workflow, /fastlane pilot upload/)
})

test('a Play upload names the package it is uploading to', () => {
  const workflow = read('.github/workflows/store-rc.yml')
  // supply has no Appfile here and aborted with "No value found for
  // 'package_name'" after the AAB had already been built and signed. Reading it
  // from the config `cap sync` wrote keeps it identical to the artifact instead
  // of duplicating the identifier into a workflow literal or a repo variable.
  assert.match(workflow, /--package_name "\$package_name"/)
  assert.match(workflow, /package_name="\$\(node -p .*capacitor\.config\.json.*\)\.appId/)
  assert.doesNotMatch(workflow, /--package_name com\.synaplan/)
})

test('a store build number stays above what the stores already accepted', () => {
  const workflow = read('.github/workflows/store-rc.yml')
  // A workflow run counter restarts low and would collide with the builds that
  // reached TestFlight from Xcode before this automation existed.
  assert.doesNotMatch(workflow, /SYNAPLAN_BUILD_NUMBER: \$\{\{ github\.run_number \}\}/)
  assert.match(workflow, /commit_count="\$\(git rev-list --count HEAD\)"/)
  // Counting commits needs the full history, not the default shallow checkout.
  assert.match(workflow, /fetch-depth: 0/)
  // Squashing the history reset the count below the published builds, and Google
  // Play rejects a versionCode that does not increase per package even under a
  // new versionName. The offset lifts the count over that range in one place.
  assert.match(workflow, /OFFSET: \$\{\{ vars\.STORE_BUILD_NUMBER_OFFSET \|\| '0' \}\}/)
  assert.match(workflow, /build_number="\$\(\(commit_count \+ OFFSET\)\)"/)
  // A typo in the variable must fail the run, not quietly build an unpublishable
  // binary after the whole signing pipeline already ran.
  assert.match(workflow, /STORE_BUILD_NUMBER_OFFSET must be a non-negative integer/)
})

test('store binaries stay tied to the run that built them', () => {
  // Signed provenance needs GitHub Enterprise Cloud for a private repository,
  // so the integrity of a promoted binary rests on recorded checksums.
  const workflow = read('.github/workflows/store-rc.yml')
  assert.match(workflow, /shasum -a 256 \*\.ipa \*\.aab > checksums\.sha256/)
  assert.match(workflow, /shasum -a 256 --check checksums\.sha256/)
  assert.doesNotMatch(workflow, /attest-build-provenance/)

  const promotion = read('.github/workflows/production-promotion.yml')
  assert.match(promotion, /shasum -a 256 --check checksums\.sha256/)
  assert.doesNotMatch(promotion, /gh attestation verify "\$\{(aabs|ipas)\[0\]\}"/)
  // Every downloaded binary must be named in the checksum record, so an extra
  // artifact cannot ride along unverified.
  assert.match(promotion, /grep -qF "\$\(basename "\$binary"\)"/)
})

test('a production promotion can actually run its store steps', () => {
  const promotion = read('.github/workflows/production-promotion.yml')
  // Every step below is gated on `! inputs.dry_run`, so none of it executed
  // until the first real promotion — where all three of these failed in turn.

  // ubuntu's system gem directory is not writable, unlike the macOS runner in
  // store-rc.yml, so a plain install aborts before fastlane exists.
  assert.match(promotion, /sudo gem install fastlane --version 2\.237\.0 --no-document/)

  // deliver and supply both need the identifier, and this job has no synced
  // native config to read it from, so it comes from the module that stamps the
  // iOS bundle id rather than from a literal repeated per step.
  assert.match(promotion, /resolveAppConfig\(\)\.bundleId/)
  assert.match(promotion, /--app_identifier "\$SYNAPLAN_APP_ID"/)
  assert.match(promotion, /--package_name "\$SYNAPLAN_APP_ID"/)
  assert.doesNotMatch(promotion, /--app_identifier com\.synaplan/)
  assert.doesNotMatch(promotion, /--package_name com\.synaplan/)

  // A dev or staging identity must never reach a production rollout.
  assert.match(promotion, /Refusing to promote a non-production application id/)

  // Bare `deliver` looks for a Deliverfile or metadata directory and, finding
  // neither, prompts "Do you want to setup deliver?" — fatal on a runner.
  assert.match(promotion, /fastlane deliver submit_build/)
  assert.doesNotMatch(promotion, /fastlane deliver \\\n/)

  // precheck runs before submission and cannot read in-app purchases through an
  // App Store Connect API key, which aborted the submission. Only that part is
  // excluded — the remaining metadata checks stay on.
  assert.match(promotion, /--precheck_include_in_app_purchases false/)
  assert.doesNotMatch(promotion, /--run_precheck_before_submit false/)

  // Apple refuses a submission with no release notes, so they must be uploaded
  // from a staged directory holding nothing but release_notes.txt — the full
  // metadata directory would overwrite the live listing on every promotion.
  assert.match(promotion, /--skip_metadata false/)
  assert.match(promotion, /--metadata_path "\$SYNAPLAN_APPLE_METADATA"/)
  assert.match(promotion, /cp "\$notes" "\$staged\/\$locale\/release_notes\.txt"/)
  assert.doesNotMatch(promotion, /--metadata_path _appstores/)
})

test('a promotion rolls out fully unless it is asked not to', () => {
  const promotion = read('.github/workflows/production-promotion.yml')

  // A 5% slice of a small user base is too few installs to learn from while
  // stranding everyone else on the old build. Any percentage stays available
  // per run for a release that warrants a canary.
  assert.match(promotion, /google_rollout_percent:\n(?:.*\n)*?\s+default: '100'/)
  assert.match(promotion, /description: Google managed rollout percentage \(0\.01-100\)/)

  // Apple has to match, or the same version trickles out over seven days on one
  // store and lands at once on the other.
  assert.match(promotion, /apple_phased_release:\n(?:.*\n)*?\s+default: false/)

  // Without a phased release there is nothing for pause or rollback to act on,
  // so the script has to say that instead of reporting a missing object.
  const script = read('scripts/apple-phased-release.rb')
  assert.match(script, /No phased release exists for/)
  assert.match(script, /released to all users at once/)
})

test('a release candidate missing the platform binary says so', () => {
  const promotion = read('.github/workflows/production-promotion.yml')

  // Apple and Google can come from different release-candidate runs, so the
  // wrong run id passes every other check and fails here. A bare `test` ends
  // the job with no output, which sends the reader hunting through the log.
  assert.match(
    promotion,
    /::error::Release candidate \$\{STORE_RC_RUN_ID\} carries \$\{#ipas\[@\]\} \.ipa files/
  )
  assert.match(
    promotion,
    /::error::Release candidate \$\{STORE_RC_RUN_ID\} carries \$\{#aabs\[@\]\} \.aab files/
  )
  assert.doesNotMatch(promotion, /then test "\$\{#ipas\[@\]\}" -eq 1; fi/)
  assert.doesNotMatch(promotion, /then test "\$\{#aabs\[@\]\}" -eq 1; fi/)
})

test('the Apple submission only uploads locales the listing actually has', () => {
  const promotion = read('.github/workflows/production-promotion.yml')

  // The listing carries five locales, and Apple refuses a submission that lacks
  // release notes in one of them. A glob over the metadata directory would let
  // a new folder create a localization on the listing.
  // Inline literals, so the loop cannot break on shell word-splitting rules.
  assert.match(promotion, /for locale in en-US de-DE fr-FR es-ES tr; do/)

  // Every listed locale must have notes on disk, or the release ships Apple's
  // stale text from the previous version.
  for (const locale of ['en-US', 'de-DE', 'fr-FR', 'es-ES', 'tr']) {
    const notes = read(`_appstores/apple/metadata/${locale}/release_notes.txt`).trim()
    assert.ok(notes.length > 0, `${locale} release notes are empty`)
    // Apple's whatsNew limit.
    assert.ok(notes.length <= 4000, `${locale} release notes exceed 4000 characters`)
  }
})

test('release signing reaches the app target without touching Swift packages', () => {
  const configurations = (pbx) =>
    pbx
      .split('isa = XCBuildConfiguration;')
      .filter((block) => /PRODUCT_BUNDLE_IDENTIFIER/.test(block))
  const stamped = configurations(
    stampReleaseSigning(read('ios/App/App.xcodeproj/project.pbxproj'), {
      team: 'TEAMID1234',
      identity: 'Apple Distribution',
      profile: 'Synaplan App Store Distribution',
    })
  )
  const release = stamped.find((block) => /name = Release;/.test(block))
  assert.match(release, /CODE_SIGN_STYLE = Manual;/)
  assert.match(release, /CODE_SIGN_IDENTITY = "Apple Distribution";/)
  assert.match(release, /DEVELOPMENT_TEAM = TEAMID1234;/)
  assert.match(release, /PROVISIONING_PROFILE_SPECIFIER = "Synaplan App Store Distribution";/)
  // A local build must keep working without a distribution key in the keychain.
  const debug = stamped.find((block) => /name = Debug;/.test(block))
  assert.match(debug, /CODE_SIGN_STYLE = Automatic;/)
  assert.doesNotMatch(debug, /PROVISIONING_PROFILE_SPECIFIER/)
  // xcodebuild passes command-line build settings to every target, and the
  // Swift package targets abort the archive once they are handed a profile.
  const workflow = read('.github/workflows/store-rc.yml')
  assert.match(workflow, /node scripts\/ios-signing\.mjs/)
  assert.doesNotMatch(workflow, /PROVISIONING_PROFILE_SPECIFIER="\$IOS_PROFILE_NAME"/)
})

test('OTA withdrawal stays opt-in while the failure signal is unmeasurable', () => {
  const workflow = read('.github/workflows/ota-health.yml')
  assert.match(workflow, /withdraw_on_unhealthy:\n\s+required: false\n\s+default: false/)
  assert.match(workflow, /"\$STATUS" != "unhealthy" \|\| "\$WITHDRAW" != "true"/)
  // An unhealthy observation must still turn the run red, withdrawal or not.
  assert.match(workflow, /STATUS" == "unhealthy"/)
})

test('build source selection is exclusive and shell syntax remains valid', () => {
  const build = read('build.sh')
  assert.match(build, /SYNAPLAN_OPENAPI_FILE/)
  assert.match(build, /Set exactly one of SYNAPLAN_OPENAPI_URL or SYNAPLAN_OPENAPI_FILE/)
  assert.match(build, /SYNAPLAN_OPENAPI_SOURCE/)
  execFileSync('bash', ['-n', join(ROOT, 'build.sh')])
  const conflict = spawnSync('bash', [join(ROOT, 'build.sh'), '--web-only'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SYNAPLAN_OPENAPI_URL: 'https://example.test/openapi.json',
      SYNAPLAN_OPENAPI_FILE: 'openapi.json',
    },
    encoding: 'utf8',
  })
  assert.equal(conflict.status, 2)
  assert.match(conflict.stderr, /Set exactly one/)
  const missing = spawnSync('bash', [join(ROOT, 'build.sh'), '--web-only'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SYNAPLAN_OPENAPI_URL: '',
      SYNAPLAN_OPENAPI_FILE: '',
    },
    encoding: 'utf8',
  })
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /Set exactly one/)
  assert.match(build, /openapi-contract\.sha256/)
})

test('Capacitor config exposes only public self-hosted OTA settings', () => {
  const config = read('capacitor.config.ts')
  for (const variable of [
    'SYNAPLAN_OTA_UPDATE_URL',
    'SYNAPLAN_OTA_CHANNEL_URL',
    'SYNAPLAN_OTA_STATS_URL',
    'SYNAPLAN_OTA_PUBLIC_KEY',
    'SYNAPLAN_OTA_DEFAULT_CHANNEL',
  ]) {
    assert.match(config, new RegExp(variable))
  }
  assert.match(config, /must use HTTPS for production builds/)
  assert.doesNotMatch(config, /CAPGO_TOKEN|PRIVATE_KEY|API_SECRET/)
  for (const safetySetting of ['autoUpdate', 'resetWhenUpdate', 'appReadyTimeout']) {
    assert.match(config, new RegExp(`${safetySetting}:`))
  }
})

test('Capacitor config applies updates in the background and refuses a dev server in prod', () => {
  const config = read('capacitor.config.ts')
  // A launch must never wait for the update check: download while the app keeps
  // running, activate on the way to the background, live on the next open.
  assert.match(config, /autoUpdate: 'atBackground'/)
  assert.match(config, /keepUrlPathAfterReload: true/)
  assert.match(config, /periodCheckDelay: \d+/)
  // app/synaplan-native.js owns the splash screen. autoSplashscreen would hide it
  // only after the update check returned — on a cold start the plugin never arms
  // autoSplashscreenTimeout, so a slow update server froze the launch for ~20s.
  assert.doesNotMatch(config, /^\s*autoSplashscreen[A-Za-z]*:/m)
  assert.match(config, /launchAutoHide: false/)
  // Deprecated in favour of the autoUpdate string modes.
  assert.doesNotMatch(config, /directUpdate:/)
  assert.match(config, /SYNAPLAN_DEV_SERVER must not be set for a prod build/)
})

test('keyboard overlay is shared: iOS must not resize, Android must not shrink the WebView', () => {
  const config = read('capacitor.config.ts')
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  // iOS: Capacitor `resize` is iOS-only. `none` keeps the WKWebView full height.
  assert.match(config, /resize: 'none'/)
  // Android: `resizeOnFullScreen: true` would shrink the WebView AND the SPA
  // still translates by --keyboard-inset-height → the page slides up.
  assert.match(config, /resizeOnFullScreen: false/)
  assert.match(manifest, /android:windowSoftInputMode="adjustNothing"/)
})

test('release dispatch skips a duplicate push run after the commit already succeeded', () => {
  const workflow = read('.github/workflows/release-dispatch.yml')
  assert.match(
    workflow,
    /actions\/workflows\/release-dispatch\.yml\/runs\?head_sha=\$\{GITHUB_SHA\}/
  )
  assert.match(workflow, /select\(\.id != \$\{GITHUB_RUN_ID\} and \.conclusion == \\"success\\"\)/)
  assert.match(
    workflow,
    /needs\.route\.outputs\.skip != 'true' && needs\.route\.outputs\.classification == 'ota-candidate'/
  )
  assert.match(
    workflow,
    /needs\.route\.outputs\.skip != 'true' && needs\.route\.outputs\.classification == 'store-required'/
  )
})

test('canary confirmation counts devices on the bundle and never withdraws', () => {
  assert.equal(evaluateCanary({ onBundle: 0, required: 1 }).status, 'inconclusive')
  assert.equal(evaluateCanary({ onBundle: 1, required: 2 }).status, 'inconclusive')
  assert.equal(evaluateCanary({ onBundle: 2, required: 2 }).status, 'healthy')
})

test('the canary stage is opt-in and production waits for a confirmed canary', () => {
  const workflow = read('.github/workflows/release-dispatch.yml')
  // Unset keeps the direct path; the two publish jobs can never both run.
  assert.match(workflow, /\(vars\.OTA_CANARY_DEVICES \|\| '0'\) == '0'/)
  assert.match(workflow, /\(vars\.OTA_CANARY_DEVICES \|\| '0'\) != '0'/)
  assert.match(workflow, /promote:\n(?:.*\n)*?\s+needs: \[canary, canary-gate\]/)
  assert.match(workflow, /"\$STATUS" != "healthy"/)
  // Production receives the bundle the canary ran, not a second build.
  assert.match(
    workflow,
    /operation: promote\n(?:.*\n)*?\s+promote_bundle: \$\{\{ needs\.canary\.outputs\.bundle_version \}\}/
  )
})

test('a promotion moves an existing bundle and the version floor is optional', () => {
  const workflow = read('.github/workflows/ota.yml')
  assert.match(
    workflow,
    /promote\)\n\s+npx --yes @capgo\/cli@[\d.]+ channel set "\$\{common\[@\]\}" \\\n\s+--bundle "\$PROMOTE_BUNDLE"\n/
  )
  assert.match(workflow, /floor=\(--min-update-version "\$OTA_MIN_UPDATE_VERSION"\)/)
  assert.match(workflow, /\$\{floor\[@\]\+"\$\{floor\[@\]\}"\}/)
  // Build steps stay publish-only, so a promotion cannot rebuild the bundle.
  assert.doesNotMatch(workflow, /Build web assets\n\s+if: inputs\.operation != 'publish'/)
})
