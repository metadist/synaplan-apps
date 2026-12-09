#!/usr/bin/env node
/**
 * Refuse an Android store upload that Google Play will reject for a missing
 * Play Console declaration.
 *
 * A foreground service type in the manifest needs a declaration in the Play
 * Console (App content → Foreground service permissions). Without it Google
 * accepts the bundle and then rejects the release, which is the last step of
 * store-rc.yml and comes after the iOS upload. The Play Developer API cannot
 * read that declaration, so `.github/play-declarations.json` records it by
 * hand: one entry per foreground service type the manifest uses.
 *
 *   node scripts/play-declarations.mjs                     ledger matches the manifest
 *   node scripts/play-declarations.mjs --require-declared  and nothing is pending
 *   node scripts/play-declarations.mjs --require-declared --warn-only
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const MANIFEST_PATH = 'android/app/src/main/AndroidManifest.xml'
export const LEDGER_PATH = '.github/play-declarations.json'

const TYPE_ATTRIBUTE = /android:foregroundServiceType="([^"]*)"/g
const TYPE_PERMISSION = /android\.permission\.FOREGROUND_SERVICE_([A-Z_]+)"/g
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** `CONNECTED_DEVICE` (permission suffix) → `connectedDevice` (manifest type). */
function typeOfPermission(suffix) {
  return suffix.toLowerCase().replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
}

/** Every foreground service type the manifest uses, by attribute or by permission. */
export function foregroundServiceTypes(manifest) {
  const withoutComments = manifest.replace(/<!--[\s\S]*?-->/g, '')
  const types = new Set()
  for (const match of withoutComments.matchAll(TYPE_ATTRIBUTE)) {
    for (const type of match[1].split('|')) {
      if (type.trim()) types.add(type.trim())
    }
  }
  for (const match of withoutComments.matchAll(TYPE_PERMISSION)) {
    types.add(typeOfPermission(match[1]))
  }
  return [...types].sort()
}

/**
 * Compare the manifest with the ledger.
 *   problems  the ledger is wrong: a type without an entry, an entry without a
 *             type, or an entry marked declared without a date
 *   pending   types whose declaration has not been made in the Play Console yet
 */
export function checkDeclarations(manifest, ledger) {
  const entries = ledger?.foregroundServiceTypes ?? {}
  const used = foregroundServiceTypes(manifest)
  const problems = []
  const pending = []
  for (const type of used) {
    const entry = entries[type]
    if (!entry || typeof entry !== 'object') {
      problems.push(
        `Foreground service type "${type}" is in ${MANIFEST_PATH} but has no entry in ${LEDGER_PATH}. Add it with "declared": false and declare it in the Play Console before the next store release.`
      )
      continue
    }
    if (entry.declared !== true) {
      pending.push(type)
      continue
    }
    if (!ISO_DATE.test(String(entry.declaredOn ?? ''))) {
      problems.push(
        `Foreground service type "${type}" is marked declared in ${LEDGER_PATH} without a "declaredOn" date (YYYY-MM-DD).`
      )
    }
  }
  for (const type of Object.keys(entries)) {
    if (!used.includes(type)) {
      problems.push(
        `${LEDGER_PATH} lists foreground service type "${type}", which ${MANIFEST_PATH} no longer uses. Remove the entry.`
      )
    }
  }
  return { used, problems, pending }
}

export function pendingMessage(pending) {
  return `Google Play will reject this release: the foreground service ${pending.length === 1 ? 'type' : 'types'} ${pending.map((type) => `"${type}"`).join(', ')} ${pending.length === 1 ? 'is' : 'are'} not declared in the Play Console (App content → Foreground service permissions). Declare ${pending.length === 1 ? 'it' : 'them'}, then set "declared": true and "declaredOn" in ${LEDGER_PATH}. See docs/STORE_LISTINGS.md.`
}

function report(level, message) {
  console.log(`::${level}::${message}`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n\n`)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const requireDeclared = process.argv.includes('--require-declared')
  const warnOnly = process.argv.includes('--warn-only')
  try {
    const manifest = readFileSync(join(ROOT, MANIFEST_PATH), 'utf-8')
    const ledger = JSON.parse(readFileSync(join(ROOT, LEDGER_PATH), 'utf-8'))
    const { used, problems, pending } = checkDeclarations(manifest, ledger)
    for (const problem of problems) report('error', problem)
    if (problems.length > 0) process.exitCode = 1
    if (pending.length > 0 && requireDeclared) {
      report(warnOnly ? 'warning' : 'error', pendingMessage(pending))
      if (!warnOnly) process.exitCode = 1
    } else if (problems.length === 0) {
      const state = pending.length > 0 ? `pending: ${pending.join(', ')}` : 'all declared'
      console.log(
        `[play-declarations] ${used.length} foreground service type(s) in the manifest, ${state}.`
      )
    }
  } catch (error) {
    report('error', error instanceof Error ? error.message : 'Play declaration check failed')
    process.exitCode = 1
  }
}
