# Compatibility Matrix

> Single source of truth for **which app version works with which platform**. The forced-update
> gate (Epic 8) and the joint release gate (Epic 11) read from this table. Update it on **every**
> release.

## Matrix

| App version (UA `Synaplan Mobile Vx.x`) | Pinned `synaplan` submodule tag | Min. backend API contract | Current OTA bundle | Min. supported app version | Notes |
|-----------------------------------------|---------------------------------|---------------------------|--------------------|----------------------------|-------|
| 6.5.0 | `v6.5.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.5.0 |
| 6.4.3 | `v6.4.3` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.4.3 |
| 6.4.1 | `v6.4.1` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.4.1 |
| 6.4.0 | `v6.4.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.4.0 |
| 6.1.0 | `v6.2.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.2.0 |
| 6.0.0 | `v6.0.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v6.0.0 |
| 5.10.2 | `v5.10.5` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.10.5 |
| 5.8.9 | `v5.10.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.10.0 |
| 5.8.0 | `v5.8.8` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.8.8 |
| 5.7.2 | `v5.7.2` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.7.2 |
| 5.7.1 | `v5.7.1` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.7.1; first-launch OTA apply in the bootstrap |
| 5.6.7 | `v5.6.7` | unchanged from 4.0.0 | `v5.7.1` | _empty (gate off)_ | Store binary built from v5.6.7; v5.7.0 and v5.7.1 went out over the air |
| 5.4.2 | `v5.5.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.5.0 |
| 5.4.1 | `v5.4.2` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.4.2 |
| 5.4.0 | `v5.4.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.4.0 |
| 5.3.2 | `v5.3.2` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.3.2 |
| 5.3.1 | `v5.3.1` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.3.1 |
| 4.0.4 | `v5.3.1` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v5.3.1 |
| 4.0.3 | `v5.3.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Approved on the App Store; its version train is closed |
| 4.0.2 | `v4.5.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Released on the App Store; its version train is closed |
| 4.0.1 | `v4.3.0` | unchanged from 4.0.0 | — | _empty (gate off)_ | Reviewed mobile baseline v4.3.0 |
| 4.0.0 | `v4.2.4` | v4 runtime config (`client`, `branding`, `mobile`) + Sign in with Apple, content moderation, native-channel IAP anti-steering, `GET /api/v1/subscription/plans` (public) | — | _empty (gate off)_ | Reviewed mobile baseline v4.2.4 |

## Pin history

Newest first. The sync automation rewrites the matrix row above but not this prose, so a section
titled after "the current pin" goes stale on the next release — append here instead of editing.

### App 5.7.1 — a fresh install applies the waiting OTA bundle before its first paint

App-owned; the `synaplan` pin stays at `v5.7.1`, which `main` already records.

A freshly installed 5.6.7 could not sign in on its first start: the store binary bundles the
`v5.6.7` SPA, which runs the human check inside the WebView, and the fix
([metadist/synaplan#2994](https://github.com/metadist/synaplan/pull/2994), in `v5.7.1`) reached
devices only over the air. In `atBackground` mode the updater downloads that bundle at the first
launch and activates it at the next background, so the first start ran the stale SPA and sign-in
failed with "we could not confirm you are human"; reopening the app fixed it. Both platforms share
the exposure (`localhost` is not, and must not be, on the Turnstile widget).

Two changes:

1. This binary bundles `v5.7.1`, so the builtin SPA carries the fix.
2. `app/synaplan-native.js` keeps the launch screen up on the first launch of a binary (fresh
   install, native update) until the updater has answered — 4 s for the check, 12 s in total once
   a download runs — and applies a bundle that is pending by then with `reload()` under the launch
   screen. The native version is remembered (`localStorage` `synaplan.ota.nativeSeen`); every later
   launch hides on the first paint as before and a running session is never reloaded. The
   instant-apply modes of the updater are still not used: they reload whenever the download
   finishes, including mid-input, and `autoSplashscreen` does not arm on a cold start.

- Release classification: **store-required** — the update mechanism itself (`docs/OTA_POLICY.md`),
  and the binary exists to refresh the builtin bundle.

### App 5.6.7 — one store binary for the queued releases

Synchronizations v5.5.1 through v5.6.6 stayed open because Mobile CI rejected the CarPlay relay
contract. They are included in this pin. v5.6.0, v5.6.2, and v5.6.3 changed authentication and
subscription screens, so the jump from the installed `v5.5.0` pin is store-required. One binary
covers that queue. Those screens do not go out over the air.

- Release classification: **store-required** — authentication and subscription changes since `v5.5.0`.

### Unreleased — live conversations in CarPlay (LV8)

Not a store build yet. The CarPlay voice screen can open a full-duplex relay socket when the
server says live voice is available, the driver has allowed it, and the monthly budget is not
used up. CarPlay always uses the relay: the server ignores the WebRTC admin switch for
`client: carplay`. A dropped socket can resume the same session for 20 seconds
(`POST /api/v1/voice/live/sessions/{id}/ticket`). A used-up budget is one spoken sentence and
the conversation ends. A busy or down live service is one spoken sentence, then the existing
turn-based loop. The voice screen is full screen and shows only the phase title, which follows
the reply audio. Call tones mark opening, ready, question sent, hang-up, and failure. Live
provider audio plays as one resampled stream, so packet boundaries do not click.

The resume-ticket route, the CarPlay relay rule, and the SPA's native live-voice seam are in the
`v5.4.2` pin; no newer Synaplan release is required.

A head-unit echo and barge-in pass is still open. J-LV-7 was not walked.

- Release classification: **store-required** — CarPlay voice behavior in the binary.

### Unreleased — live conversations in the apps (LV7)

Not a store build yet. Recorded here so the binary is not cut without the matching SPA seam.

The new binary registers an app-local plugin, `SynaplanLiveVoice`, on iOS and Android. The
bundled SPA shows the waveform button only when that plugin is present. Older binaries keep
the button hidden, including after an OTA of the bootstrap. Audio stays in the WebView
(`getUserMedia` on the relay socket). Capacitor's WebChromeClient grants
`RESOURCE_AUDIO_CAPTURE` from the existing `RECORD_AUDIO` permission. The iOS microphone
purpose string names live conversations. No new IAP product: the conversation draws on the
plan budget, and a spent budget opens the existing store subscription screen.

A conversation goes on when the app leaves the screen. On iOS the `audio` background mode
keeps the capturing WebView running. On Android the plugin runs `LiveVoiceCallService`, a
foreground service of type `microphone`, from the moment the conversation is up until it
ends, the activity is destroyed, or the task is swiped away. It shows a silent notification
that leads back to the conversation. From Android 13 on the system hides that notification
until the person allows notifications, so the manifest declares `POST_NOTIFICATIONS` and the
first conversation asks for it once, after the service is up. A refusal is not asked again
and changes nothing else: the service runs and the system shows its microphone indicator.
The SPA reports the start and the end through
`window.SynaplanLiveVoice.setCallActive`; an SPA without that call leaves both platforms as
they were. While a conversation runs the bootstrap also holds the activation of a downloaded
OTA bundle (a `kill` delay condition), because that activation reloads the WebView at the
next background. The hold ends with the conversation, at the next page load, and at the next
app start.

A native audio plugin is not part of this step. Loudspeaker echo cancellation in WKWebView
is still unmeasured (`STATUS.md` in the live-voice plan). Add that plugin only if the
measurement says the WebView path is too weak.

- Release classification: **store-required** — native plugin, purpose string, privacy labels,
  the iOS `audio` background mode, the Android foreground service and its two permissions,
  the Android notification permission.

### Store builds check the App Store train first

`store-rc.yml` reads App Store Connect before it builds and refuses an iOS binary whose version
is not above the highest closed train. `npm run release:version` writes the compatibility row for
the version it sets, so the strict release check does not depend on a hand-edited matrix line. The
matrix above is unchanged by this note.

### App 5.3.1 — app version follows Synaplan, version display

From this release on the app version follows the Synaplan release it bundles (scheme in
[`IDENTIFIERS.md`](IDENTIFIERS.md#version-scheme)), so 4.0.4 is followed by 5.3.1 for the
`v5.3.1` pin. The bundle records its Synaplan release as `window.__SYNAPLAN_WEB_VERSION__`, and
`window.SynaplanAppInfo.getVersions()` reports it together with the installed binary's version
and build for the Settings display (needs a Synaplan pin with that display; without it nothing is
shown).

### App 5.3.1 — CarPlay voice conversations

App-owned only; built against the `v5.3.1` pin (the `pinned` chat field needs `v5.2.0`+ and is
optional on older servers).

Adds a native CarPlay surface (iOS 26.4+): a list of recent chats and a full-screen
voice-only conversation that speaks the answers. Details in [`CARPLAY.md`](CARPLAY.md).

- Capacitor `8.4.1` → `8.5.3` and the UIScene lifecycle (`SceneDelegate` + scene manifest with a
  CarPlay role) — required by Xcode 27 regardless of CarPlay.
- Uses existing endpoints only: `GET/POST /api/v1/chats`, `POST /api/v1/messages/stream`,
  `GET /api/v1/tts/stream`, `POST /api/v1/messages/upload-file` (`purpose=dictation`),
  `POST /api/v1/auth/refresh`, runtime-config `speech.speechToTextAvailable`. Guarded by
  `tests/carplay-contract.test.mjs` against the pinned submodule.
- Optional backend improvement, not a pin requirement:
  [metadist/synaplan#2396](https://github.com/metadist/synaplan/pull/2396) (backend-only) lets
  Piper servers answer the client's `format=mp3` with WAV, so the user's voice replaces the system
  voice fallback.
- The entitlement `com.apple.developer.carplay-voice-based-conversation` is granted and lives in
  `App.entitlements` for every build. The App Store distribution profile in the `store-qa`
  secret was regenerated with it on 2026-10-09.
- Release classification: **store-required** — native code, scene manifest, entitlement, a new
  privacy purpose string (`NSSpeechRecognitionUsageDescription`) and an app-local plugin.

### App 4.0.4 — reopen the version train after 4.0.3 was approved

App-owned only. The reviewed pin is `v5.3.1`, which the source repository classified
`store-required` (OIDC sign-in restrictions among the changes since `v5.3.0`).

4.0.3 is approved on the App Store, which closes its pre-release train. The store release
candidate for the `v5.3.1` sync
([run 37770419436](https://github.com/metadist/synaplan-apps/actions/runs/37770419436))
uploaded build 193 and App Store Connect rejected it:
`Invalid Pre-Release Train … closed for new build submissions (90186)` and
`CFBundleShortVersionString [4.0.3] … must contain a higher version than that of the
previously approved version [4.0.3] (90062)`. A higher build number cannot reopen that
train. 4.0.4 is the next marketing version, the same release mechanic as 4.0.3 after 4.0.2.

The `v5.3.1` bundle never reached TestFlight, so the approved 4.0.3 binary stays recorded
against `v5.3.0`.

- Release classification: **store-required** — it exists to produce a new store binary.

### App 4.0.3 — reopen a version train after the App Store release

App-owned only; the `synaplan` pin is unchanged from the 4.0.2 row. No user-visible change.

4.0.2 is live on the App Store, which closes its pre-release train: App Store Connect answers
`Invalid Pre-Release Train … closed for new build submissions (90186)` and rejects every further
upload for that version string, no matter how high the build number is. The marketing version is
the only way to reopen a train, so a store release has to be followed by a version bump before the
next release candidate can reach TestFlight.

The bump is release mechanics, not a feature claim — the same reason 4.0.2 exists. The App
Shortcuts binary below ships under this version.

- Release classification: **store-required** — it exists to produce a new store binary.

### App 4.0.2 — iOS App Shortcuts

App-owned native work plus a thin SPA seam. The reviewed `synaplan` pin is unchanged
until the Shortcuts seam PR is tagged; this history records the capability so a later
store build does not ship the binary without the matching SPA handlers.

Adds three iOS 16+ App Shortcuts — Open Synaplan, Start dictation, Analyze photo —
wired through an app-local Capacitor plugin, `app/synaplan-native.js`
(`window.SynaplanShortcuts` / `window.SynaplanCamera`), and a default-off MOBILE-APP
SEAM in the bundled SPA. `@capacitor/camera` is the capture path; the Simulator
falls back to the photo library. iOS 15 keeps working and simply has no Shortcuts.

- Release classification: **store-required** — new native Swift, an App Intents
  surface, and a native plugin (`docs/OTA_POLICY.md`). The SPA seam alone would be
  an OTA candidate, but it is useless without the binary.

### App 4.0.2 — launch screen ownership and OTA apply timing

App-owned only; the `synaplan` pin is unchanged from 4.0.1. The version bump exists because a store
build derives its build number from the commit count, which the history squash reset below what
TestFlight already holds for 4.0.x — a new version string may start its build numbers over.

Fixes a launch that hung on the blue launch screen
for ~20 seconds on devices that had been closed for days, while the SPA behind it was already
interactive.

1. `capacitor.config.ts` — `CapacitorUpdater.autoUpdate` moves from `'always'` to `'atBackground'`
   and `autoSplashscreen`/`autoSplashscreenTimeout` are removed. The instant-apply mode held the
   launch screen until the update check returned, and on a cold start the plugin never armed its own
   timeout, so an unreachable update server cost the full network timeout (`responseTimeout`, 20s).
   `keepUrlPathAfterReload: true` keeps the user on the same screen across the background reload.
2. `app/synaplan-native.js` — the bootstrap is now the sole owner of the launch screen: hidden one
   frame after the SPA's first paint into `#app`, when the server-recovery overlay opens, and at a
   5-second ceiling armed before any other native initialization.

**Changed user-visible behavior:** an OTA bundle is downloaded in the background while the app keeps
running on the current one, activated when the app moves to the background, and live the next time
the app is opened. A published fix therefore arrives one app restart later than before, and a
running session is never reloaded out from under the user. Urgent changes go through the
forced-update gate, not through a faster OTA apply.

- Release classification: **store-required** — native configuration, an app-owned native seam, and
  the update mechanism itself are never OTA-eligible (`docs/OTA_POLICY.md`).

### `v4.0.11` — TestFlight build 122

Tags `71481dff124b3c83cedf35d1fb0848ed3ce46d3c`. Two of the changes are store-compliance fixes found
while preparing the first submission:

1. [metadist/synaplan#1425](https://github.com/metadist/synaplan/pull/1425) — the subscription page
   states the renewal terms and links to the terms of use and the privacy policy. App Store Review
   Guideline 3.1.2 requires both on the surface that sells the subscription; only the paywall modal
   had them, and the page is what the review screenshots point at.
2. [metadist/synaplan#1427](https://github.com/metadist/synaplan/pull/1427) — a blank
   `APP_ADMIN_EMAIL` no longer breaks the abuse-report flow. `??` returned the empty string rather
   than falling through, the recipient was rejected while building the mail, and the reporting user
   got a 400 — the Guideline 1.2 mechanism, visibly broken.
3. [#1423](https://github.com/metadist/synaplan/pull/1423) — store webhooks answer 503 instead of
   acknowledging a notification the server could not process, so Apple and Google retry.
4. [#1419](https://github.com/metadist/synaplan/pull/1419),
   [#1420](https://github.com/metadist/synaplan/pull/1420) and
   [#1424](https://github.com/metadist/synaplan/pull/1424) — chat planner performance and a batch of
   unrelated fixes.

- Release classification: **store-required** — purchase-screen billing copy is a payment-path
  change and must never ship as an OTA bundle.

### `v4.0.10` — TestFlight build 120

The pin pointed at `3e23862b2df58a9e6a979bb48cca8941dbc53ad4`. It added two changes on top of
`v4.0.9`:

1. [metadist/synaplan#1421](https://github.com/metadist/synaplan/pull/1421) — the subscription page
   localizes the plan benefits instead of printing the English `features` list the API returns. The
   paywall modal already did; the two surfaces now share one implementation. Without this the
   German store screenshots and the running app disagree on the very screen Apple inspects for IAP.
2. [metadist/synaplan#1422](https://github.com/metadist/synaplan/pull/1422) — the Apple IAP
   verifier says which part of its configuration is missing instead of failing blindly, and refuses
   an unknown `IAP_APPLE_ENVIRONMENT` rather than silently falling back to Production.

- Release classification: **store-required** — subscription copy and IAP configuration handling
  are payment-path changes and must never ship as an OTA bundle.

## How to read / maintain

- **App version** is the human `MAJOR.MINOR.PATCH` carried in the WebView User-Agent (Epic 2)
  and surfaced to the backend. It is the same value the forced-update gate compares against.
- **Pinned submodule tag** is the exact `synaplan` release tag the app's bundled `dist/` was
  built from. Always a tag/SHA, never a moving branch.
- **Min. backend API contract** notes which backend runtime-config fields the app relies on, so
  a backend deploy never silently breaks a released app.
- **OTA bundle** is the latest Capgo web-asset bundle shipped on top of this store build
  through the self-hosted service (conforming changes only — see `OTA_POLICY.md`, Epic 8).
- **Min. supported app version** is the value the backend emits in runtime config; apps below it
  get the blocking "please update" screen. _Empty = gate disabled_ (the default), so no install is
  ever blocked until an operator sets a value.

## Forced-update gate — implementation reference (Epic 8.2)

The gate is fully server-driven. There is **nothing to build into the app per release** beyond the
version it already advertises in the User-Agent.

- **Config source:** BCONFIG group `MOBILE` (ownerId `0`), editable in Admin → System Config →
  *Mobile App*:
  - `MIN_APP_VERSION` — minimum supported version (e.g. `4.0` or `4.1.2`); empty disables the gate.
  - `UPDATE_ENFORCE_AFTER` — optional ISO-8601 grace-period deadline; invalid or future values
    fail open, and empty means immediate enforcement after `MIN_APP_VERSION` is set.
  - `IOS_APP_URL` / `ANDROID_APP_URL` — store links for the update button.
- **Backend:** `App\Service\Client\MobileVersionService` compares the parsed UA version
  (`ClientContext`, Epic 2) against `MIN_APP_VERSION` with PHP `version_compare`.
- **Runtime config:** `GET /api/config/runtime-config` returns a `mobile` block:
  `{ minVersion, updateRequired, updateEnforceAfter, iosAppUrl, androidAppUrl }`.
  `updateRequired` is computed server-side only after the grace-period deadline.
- **Frontend:** `ForceUpdateScreen.vue` shows a blocking overlay when `isNativeApp()` **and**
  `config.mobile.updateRequired` and a store URL are available; the CTA deep-links to that URL.

## Update procedure (per release)

1. Tag the reviewed `synaplan` platform release.
2. Confirm that the tag contains the approved mobile seams, then pin this app's submodule to that
   exact tag.
3. Bump the app version + `versionCode`/`CFBundleVersion`.
4. Build the app schemas from the same reviewed OpenAPI contract as the pin and verify parity.
5. Add a new row to the matrix and a new entry at the top of the pin history. Only after the store
   version is available, set the minimum version and a grace-period deadline for a genuine security
   or API incompatibility.
6. Reference this table in `docs/RELEASE_GATE_v4.md` (Epic 11).
