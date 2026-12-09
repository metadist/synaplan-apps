/*
 * A foreground service type needs a declaration in the Play Console, or Google
 * rejects the release at the end of the store build. The ledger in
 * .github/play-declarations.json has to name every type the manifest uses, so
 * a pull request that adds one cannot merge without saying so.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  LEDGER_PATH,
  MANIFEST_PATH,
  checkDeclarations,
  foregroundServiceTypes,
  pendingMessage,
} from '../scripts/play-declarations.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8')

const manifestWith = (body) => `<manifest><application>${body}</application></manifest>`
const MICROPHONE_SERVICE =
  '<service android:name=".S" android:foregroundServiceType="microphone" />'

test('the ledger names every foreground service type of the shipped manifest', () => {
  const { problems } = checkDeclarations(read(MANIFEST_PATH), JSON.parse(read(LEDGER_PATH)))
  assert.deepEqual(problems, [])
})

test('types are read from the service attribute and from the permission', () => {
  const manifest = manifestWith(
    `<service android:name=".A" android:foregroundServiceType="microphone|mediaPlayback" />
     <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
     <uses-permission android:name="android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE" />`
  )
  assert.deepEqual(foregroundServiceTypes(manifest), [
    'connectedDevice',
    'mediaPlayback',
    'microphone',
  ])
})

test('a type inside an XML comment does not count', () => {
  const manifest = manifestWith(`<!-- ${MICROPHONE_SERVICE} -->`)
  assert.deepEqual(foregroundServiceTypes(manifest), [])
})

test('a type without a ledger entry is a problem', () => {
  const { problems, pending } = checkDeclarations(manifestWith(MICROPHONE_SERVICE), {
    foregroundServiceTypes: {},
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /"microphone".*has no entry/)
  assert.deepEqual(pending, [])
})

test('an entry that is not declared yet is pending, not a problem', () => {
  const { problems, pending } = checkDeclarations(manifestWith(MICROPHONE_SERVICE), {
    foregroundServiceTypes: { microphone: { declared: false } },
  })
  assert.deepEqual(problems, [])
  assert.deepEqual(pending, ['microphone'])
  assert.match(pendingMessage(pending), /type "microphone" is not declared in the Play Console/)
})

test('a declared entry needs the date of the declaration', () => {
  const manifest = manifestWith(MICROPHONE_SERVICE)
  const without = checkDeclarations(manifest, {
    foregroundServiceTypes: { microphone: { declared: true } },
  })
  assert.match(without.problems[0], /without a "declaredOn" date/)

  const dated = checkDeclarations(manifest, {
    foregroundServiceTypes: { microphone: { declared: true, declaredOn: '2026-12-09' } },
  })
  assert.deepEqual(dated, { used: ['microphone'], problems: [], pending: [] })
})

test('an entry for a type the manifest dropped is a problem', () => {
  const { problems } = checkDeclarations(manifestWith(''), {
    foregroundServiceTypes: { location: { declared: true, declaredOn: '2026-01-01' } },
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /"location", which .* no longer uses/)
})
