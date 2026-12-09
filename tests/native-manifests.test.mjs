/*
 * Gate 3 (parse/validate) for the native manifests. Dependency-free: Node's test
 * runner + a tiny XML well-formedness check. Catches the store-fatal breakages
 * early — a missing iOS purpose string crashes/rejects, a dropped Android
 * permission silently disables a feature, and a broken plist fails upload.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { assertWellFormed } from '../scripts/xml-wellformed.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8')

const INFO_PLIST = 'ios/App/App/Info.plist'
const PRIVACY = 'ios/App/App/PrivacyInfo.xcprivacy'
const ANDROID_MANIFEST = 'android/app/src/main/AndroidManifest.xml'

// ── iOS Info.plist ───────────────────────────────────────────────────────────

test('Info.plist is well-formed XML', () => {
  assertWellFormed(read(INFO_PLIST), 'Info.plist')
})

test('Info.plist declares every permission purpose string (missing → crash/reject)', () => {
  const plist = read(INFO_PLIST)
  const required = [
    'NSCameraUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSPhotoLibraryUsageDescription',
    'NSPhotoLibraryAddUsageDescription',
    'NSFaceIDUsageDescription',
    'NSSpeechRecognitionUsageDescription',
  ]
  for (const key of required) {
    const m = plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))
    assert.ok(m, `Info.plist missing <key>${key}</key>`)
    assert.ok(m[1].trim().length > 0, `Info.plist ${key} purpose string is empty`)
  }
  assert.match(
    plist,
    /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]*live conversation[^<]*<\/string>/
  )
})

test('Info.plist keeps the Epic 10.1 build-setting variables (version/bundle id wiring)', () => {
  const plist = read(INFO_PLIST)
  assert.match(
    plist,
    /<key>CFBundleIdentifier<\/key>\s*<string>\$\(PRODUCT_BUNDLE_IDENTIFIER\)<\/string>/
  )
  assert.match(
    plist,
    /<key>CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/
  )
  assert.match(
    plist,
    /<key>CFBundleVersion<\/key>\s*<string>\$\(CURRENT_PROJECT_VERSION\)<\/string>/
  )
  assert.match(plist, /<key>CFBundleDisplayName<\/key>\s*<string>[^<]+<\/string>/)
})

test('Info.plist keeps the OAuth deep-link scheme (Epic 3)', () => {
  assert.match(read(INFO_PLIST), /<string>com\.synaplan\.app<\/string>/)
})

test('Info.plist uses the scene lifecycle with separate phone and CarPlay roles', () => {
  const plist = read(INFO_PLIST)
  assert.doesNotMatch(plist, /<key>UIMainStoryboardFile<\/key>/, 'storyboard moves into the scene')
  assert.match(plist, /<key>UIApplicationSceneManifest<\/key>/)
  assert.match(plist, /<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/)
  assert.match(
    plist,
    /<key>UIWindowSceneSessionRoleApplication<\/key>[\s\S]*?<string>\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate<\/string>[\s\S]*?<key>UISceneStoryboardFile<\/key>\s*<string>Main<\/string>/
  )
  assert.match(
    plist,
    /<key>CPTemplateApplicationSceneSessionRoleApplication<\/key>[\s\S]*?<string>CPTemplateApplicationScene<\/string>[\s\S]*?<string>\$\(PRODUCT_MODULE_NAME\)\.CarPlaySceneDelegate<\/string>/
  )
})

// ── iOS entitlements ─────────────────────────────────────────────────────────

const CARPLAY_ENTITLEMENT = 'com.apple.developer.carplay-voice-based-conversation'

test('Every build signs with the CarPlay entitlement from one entitlements file', () => {
  const entitlements = read('ios/App/App/App.entitlements')
  assertWellFormed(entitlements, 'App.entitlements')
  assert.match(entitlements, new RegExp(`<key>${CARPLAY_ENTITLEMENT}</key>\\s*<true/>`))
  assert.match(entitlements, /<key>com\.apple\.developer\.applesignin<\/key>/)

  const pbx = read('ios/App/App.xcodeproj/project.pbxproj')
  const base = pbx.match(/\bCODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g)
  assert.equal(base?.length, 2, 'Debug and Release entitlements')
  // An SDK-conditional override would let device and Simulator builds diverge again.
  assert.doesNotMatch(pbx, /"CODE_SIGN_ENTITLEMENTS\[sdk=/)
})

// ── iOS privacy manifest (Epic 9.2) ──────────────────────────────────────────

test('PrivacyInfo.xcprivacy is well-formed XML', () => {
  assertWellFormed(read(PRIVACY), 'PrivacyInfo.xcprivacy')
})

test('PrivacyInfo.xcprivacy declares the required-reason API structure', () => {
  const p = read(PRIVACY)
  for (const key of [
    'NSPrivacyTracking',
    'NSPrivacyCollectedDataTypes',
    'NSPrivacyAccessedAPITypes',
  ]) {
    assert.match(p, new RegExp(`<key>${key}</key>`), `PrivacyInfo missing <key>${key}</key>`)
  }
  // Every accessed-API entry must pair a type with at least one reason code.
  assert.match(p, /<key>NSPrivacyAccessedAPIType<\/key>/)
  assert.match(p, /<key>NSPrivacyAccessedAPITypeReasons<\/key>/)
})

// ── Android manifest ─────────────────────────────────────────────────────────

test('AndroidManifest.xml is well-formed XML', () => {
  assertWellFormed(read(ANDROID_MANIFEST), 'AndroidManifest.xml')
})

test('AndroidManifest declares the required permissions (Epic 7)', () => {
  const m = read(ANDROID_MANIFEST)
  for (const perm of [
    'android.permission.INTERNET',
    'android.permission.RECORD_AUDIO',
    'android.permission.MODIFY_AUDIO_SETTINGS',
    'android.permission.CAMERA',
  ]) {
    assert.match(
      m,
      new RegExp(`<uses-permission android:name="${perm.replace(/\./g, '\\.')}"`),
      `missing ${perm}`
    )
  }
})

test('AndroidManifest uses the Epic 10.1 ${appLabel} placeholder (env-aware launcher name)', () => {
  const m = read(ANDROID_MANIFEST)
  const count = (m.match(/android:label="\$\{appLabel\}"/g) || []).length
  assert.ok(count >= 1, 'AndroidManifest should label the app via ${appLabel}')
  assert.doesNotMatch(
    m,
    /android:label="@string\/app_name"/,
    'app_name label should be replaced by ${appLabel}'
  )
})

test('AndroidManifest keeps the OAuth deep-link intent filter (Epic 3)', () => {
  assert.match(
    read(ANDROID_MANIFEST),
    /<data android:scheme="com\.synaplan\.app" android:host="oauth"\s*\/>/
  )
})

test('the live-voice capability is registered in both binaries', () => {
  const main = read('android/app/src/main/java/com/synaplan/app/MainActivity.java')
  assert.match(
    main,
    /registerPlugin\(SynaplanLiveVoicePlugin\.class\);(?:\s*registerPlugin\([^)]+\);)*\s*super\.onCreate/
  )
  assert.match(
    read('android/app/src/main/java/com/synaplan/app/SynaplanLiveVoicePlugin.java'),
    /@CapacitorPlugin\(\s*name = "SynaplanLiveVoice"/
  )

  const bridge = read('ios/App/App/SynaplanBridgeViewController.swift')
  assert.match(bridge, /registerPluginInstance\(SynaplanLiveVoicePlugin\(\)\)/)
  assert.match(
    read('ios/App/App/LiveVoice/SynaplanLiveVoicePlugin.swift'),
    /jsName = "SynaplanLiveVoice"/
  )
  const pbx = read('ios/App/App.xcodeproj/project.pbxproj')
  assert.match(pbx, /SynaplanLiveVoicePlugin\.swift in Sources/)
})

test('a live conversation keeps the microphone when the app leaves the screen', () => {
  // iOS: without the audio background mode WebKit mutes a WKWebView's
  // microphone in the background and the system suspends the app.
  const plist = read(INFO_PLIST)
  assert.match(
    plist,
    /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>\s*<\/array>/
  )

  // Android: a foreground service of type microphone, for the call only.
  const manifest = read(ANDROID_MANIFEST)
  for (const perm of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE']) {
    assert.match(
      manifest,
      new RegExp(`<uses-permission android:name="android\\.permission\\.${perm}"`)
    )
  }
  const service = manifest.match(/<service\b[^>]*android:name="\.LiveVoiceCallService"[^>]*\/>/)
  assert.ok(service, 'LiveVoiceCallService is not declared')
  assert.match(service[0], /android:exported="false"/)
  assert.match(service[0], /android:foregroundServiceType="microphone"/)

  const java = 'android/app/src/main/java/com/synaplan/app/'
  const serviceSource = read(`${java}LiveVoiceCallService.java`)
  assert.match(serviceSource, /FOREGROUND_SERVICE_TYPE_MICROPHONE/)
  assert.match(serviceSource, /START_NOT_STICKY/)
  assert.match(serviceSource, /onTaskRemoved/)

  const plugin = read(`${java}SynaplanLiveVoicePlugin.java`)
  assert.match(plugin, /public void startCall\(PluginCall call\)/)
  assert.match(plugin, /public void endCall\(PluginCall call\)/)
  assert.match(plugin, /handleOnDestroy/)
  assert.match(plugin, /Manifest\.permission\.RECORD_AUDIO/)
})

test('the notification of a live conversation can be shown on Android 13 and later', () => {
  // Without POST_NOTIFICATIONS the system hides the foreground service's
  // notification, and the person has no way back into the conversation.
  const manifest = read(ANDROID_MANIFEST)
  assert.match(manifest, /<uses-permission android:name="android\.permission\.POST_NOTIFICATIONS"/)

  const plugin = read('android/app/src/main/java/com/synaplan/app/SynaplanLiveVoicePlugin.java')
  assert.match(plugin, /Manifest\.permission\.POST_NOTIFICATIONS/)
  // Asked once, after the service is up; a refusal is never asked again.
  assert.match(plugin, /PermissionState\.PROMPT\b/)
  assert.match(plugin, /requestPermissionForAlias\(NOTIFICATIONS, call, "notificationsAnswered"\)/)
  assert.match(plugin, /Build\.VERSION_CODES\.TIRAMISU/)
})

test('the notification of a live conversation is translated in every locale', () => {
  const keys = [
    'live_voice_channel_name',
    'live_voice_notification_title',
    'live_voice_notification_text',
  ]
  for (const dir of ['values', 'values-de', 'values-es', 'values-fr', 'values-tr']) {
    const file = `android/app/src/main/res/${dir}/strings.xml`
    const xml = read(file)
    assertWellFormed(xml, file)
    for (const key of keys) {
      const m = xml.match(new RegExp(`<string name="${key}">([^<]+)</string>`))
      assert.ok(m && m[1].trim().length > 0, `${file} misses ${key}`)
    }
  }
})

// ── well-formedness checker self-test (so the gate itself is trustworthy) ─────

test('assertWellFormed rejects unbalanced/mismatched XML', () => {
  assert.throws(() => assertWellFormed('<a><b></a></b>', 't'), /mismatched/)
  assert.throws(() => assertWellFormed('<a><b></b>', 't'), /unclosed/)
  assert.doesNotThrow(() => assertWellFormed('<a x="b>c"><b/></a>', 't'))
  assert.doesNotThrow(() => assertWellFormed('<?xml version="1.0"?><!-- c --><a/>', 't'))
})
