# OTA (Over-the-Air) Update Policy

> OTA lets us push **web-layer changes** to installed apps without a store review, so a store
> submission is only needed when a change genuinely requires a new binary. This power is bounded by
> store rules — misuse risks an **app ban**. Read this before shipping any OTA bundle.

## TL;DR

- ✅ The **web layer of the bundled SPA** ships over the air: application code (Vue/TypeScript),
  styling, translations, assets, generated API schemas, and web dependencies — including new
  frontend features, as long as they stay within the app's approved purpose.
- ❌ A **store binary** is needed only for what an installed app cannot get from a web bundle:
  native code and capabilities, forced-update logic, and the update mechanism itself.
- ⚠️ **Each pull request decides** on three kinds of web change, because what the change does
  matters and a file name cannot tell: purchase and paywall code, sign-in transport, and a new
  native call from the web layer. Until the decision is recorded they go through a store review.
- The forced-update gate (Epic 8.2, already implemented) is the complementary lever: when an app
  is too old for the backend contract, the server blocks it with a "please update" screen instead
  of trying to OTA-fix it.

## How a change is routed

The route follows from what an installed binary can pick up, not from which screen a file belongs
to. Everything in the `synaplan` repository is web code that runs in the system WebView; the
native half of the app lives only in this repository.

| Change | Route | Why |
|--------|-------|-----|
| Web layer (`frontend/src/**`, assets, translations, schemas), including sign-in screens and the session and config stores | over the air | Interpreted code in the WebView, within the reviewed purpose |
| Native projects, plugins, permissions, `capacitor.config.*` | store | Compiled into the binary |
| Forced-update logic (`*MobileVersion*`) | store | It is the lever for a binary that is too old; a bundle must not move it |
| Update mechanism (`otaUpdates.ts`, service worker, web manifest) | store | A broken updater cannot be repaired by the updater |
| Purchase, paywall, subscription, IAP, Stripe code | **decision** | Apple 3.1.1 and Play Billing judge the behavior: a copy fix is fine, a new price, an external payment link, or a changed unlock is not |
| Sign-in transport (OAuth redirects, native sign-in, token storage, biometric lock) | **decision** | A regression locks users out before a bundle can repair it |
| Files that talk to the native shell (`native*`), the forced-update screen | **decision** | A new method on an existing plugin or bridge is not in the contract list |
| `frontend/native-contract.json` (a new native plugin or `window.Synaplan*` bridge in the web layer) | **decision** | The call must degrade on installed binaries that lack the native half |

A **decision** is one of two labels on the pull request in `synaplan`: `mobile-ota-approved` or
`mobile-impact:store-required`. The author of the pull request sets it — a person or a coding
agent, following the "Mobile delivery" rules in that repository's `AGENTS.md` — and gives the
reason in the pull request body. The reviewer who merges checks the label like the code.
`mobile-ota-approved` means: the change keeps the reviewed purchase and sign-in behavior, and a
new native call degrades on a binary without it.

A forgotten label cannot pass unseen, and it cannot open the air:

- The `Mobile Impact` check on the pull request is red while such a path has no label.
- The labels are read again when the release is published, from every pull request that changed
  such a path since the previous release. One undecided pull request, or a commit without a pull
  request, keeps the release `store-required`. The label can still be added after the merge.

These paths are found by file name. That is a tripwire, not a proof: purchase behavior also lives
in files with ordinary names, for example a component that hides an upgrade link inside the native
app. The rules under "What MUST NOT be approved for OTA" apply to every change, and
`mobile-impact:store-required` is there for the ones the names do not catch.

`mobile-ota-approved` lifts only these paths. It never reaches a path that needs a store binary.
`mobile-impact:store-required` forces the store route for the whole release, whatever the paths
say. Use it also outside these paths when a change alters what the app is for, or what App Review
saw.

The default is not the other way round on purpose. If no label meant "over the air", a forgotten
label on a pricing or token change would reach every installed app without a review, and nothing
would show that a decision was skipped.

## What MUST NOT be approved for OTA

The label is a statement about behavior. Do not set it for:

- A new or changed price, plan, unlock, entitlement check, or restore flow.
- Stripe or web checkout, an external purchase link, or pricing steering inside the native app
  (Apple anti-steering, Play Billing). Server-enforced cross-channel protections stay in place.
- A change to how tokens are obtained, stored, or sent, unless it was tested on a real device on
  both platforms.
- A native call that throws or leaves a dead control on a binary that lacks it.
- Anything that alters the app's primary purpose or circumvents store review (Apple 2.5.2/4.2,
  Google "Device and Network Abuse" / deceptive behavior).

## The native contract

`synaplan/frontend/native-contract.json` lists the native surface the web layer calls: the plugin
packages it imports and the `window.Synaplan*` bridges it reads. A test in `synaplan` keeps the
list equal to the code. `tests/native-contract.test.mjs` in this repository compares the list of
the pinned revision with what this binary provides — the plugin dependencies in `package.json` and
the bridges in `app/synaplan-native.js` — checks that both sides use the same major version of
each plugin, and names what is still missing in `PENDING_IN_BINARY`.
That ledger only shrinks: an entry leaves it when the plugin ships in a store binary.

A web bundle is always ahead of some installed binaries, so every native call in the web layer is
guarded: without the native half the feature stays hidden or does nothing.

## Store binaries still have to happen

Routing more over the air does not remove the store binary; it removes the binaries nobody needed.
A fresh install starts on the bundle that was compiled into its binary and only then fetches the
current one (see "First launch of a binary" below), so an old binary means an old first start for
every new user. Build a store binary whenever the native layer changes, and otherwise on a regular
cadence so that the builtin bundle does not fall far behind.

## Why (store rules)

- **Apple Developer Program License Agreement 3.3.1(B), "Executable Code"** (3.3.2 before the
  agreement was renumbered) — interpreted code may be downloaded as long as it does not change the
  app's primary purpose, does not create a store for other code, and does not bypass signing,
  sandbox, or other OS security features. Web code running in `WKWebView` satisfies all three,
  which is exactly what the bundled SPA is.
- **Apple App Store Review Guideline 2.5.2** — apps may not "download, install, or execute code
  which introduces or changes features or functionality of the app". Read strictly this covers any
  new feature, in any file; Apple applies it at its discretion. The rule is about what a bundle
  does, which is why this policy routes on behavior and not on the name of a file.
- **Apple App Store Review Guideline 3.1.1** — unlocking features or content inside the app goes
  through in-app purchase. This is a rule about the content of a change, whatever way it ships.
- **Apple App Store Review Guideline 4.2** — the submitted app must provide sufficient lasting
  utility; OTA cannot be used to turn a minimal shell into a materially different product.
- **Google Play** — the Device and Network Abuse policy exempts code interpreted in a WebView or
  runtime; updates must not significantly deviate from the reviewed app or introduce payment flows
  for digital goods outside Play Billing.

Bottom line: OTA ships the web layer of the already-approved product. It never changes the app's
purpose or native behavior, and it changes purchase or sign-in transport code only after the
decision is recorded on the pull request.

## Unattended publishing

OTA bundles are published automatically once an `ota-candidate` synchronization merges — see
[`AUTOMATION.md`](./AUTOMATION.md) for the full chain. Nothing in this policy is relaxed by that:

- The classification that decides `ota-candidate` versus `store-required` is produced by
  `.github/mobile-impact-policy.json` in the source repository and is **fail-closed**: any path
  that is not explicitly allow-listed is `store-required`, the forced-update and update-mechanism
  paths are pinned to `store-required`, and the purchase, sign-in transport, and native-contract
  paths are `store-required` until the approval label is on every pull request that changed them.
  A file that is renamed is judged by both of its names. That file is the single gate protecting
  every rule above, so a change to it is a change to this policy. New paths are classified in the
  same PR that introduces them.
- `ota.yml` refuses any class other than `ota-candidate`, whoever starts it.
- `ota-health.yml` observes every published bundle and turns the run red when no device picks it up.

The immediate protection against a broken bundle is on the device and needs no workflow: a bundle
that does not call `notifyAppReady()` within `appReadyTimeout` is reverted locally and the device
reports the previous version again.

Automatic **withdrawal** from the channel is opt-in (`withdraw_on_unhealthy`) because of what the
statistics API can measure. It reports device counts per bundle from a daily rollup and exposes no
failure counter at all, so shortly after publishing "no device runs the new bundle yet" and "the
rollout is still reaching devices" look identical. Enabling withdrawal on a channel that is too
quiet would remove healthy releases.

The manual `pause`, `resume` and `rollback` operations remain available at all times and are the
kill switch for the automation.

## Safety mechanisms (required for any OTA rollout)

- **Signature verification** on every bundle (reject unsigned / tampered bundles).
- **Bundle versioning** tied to the app + backend version (see `docs/COMPATIBILITY.md`).
- **Staged rollout** (small % → wider) and a **rollback** path to the last-good bundle.
- **No silent behavior drift:** an OTA bundle is built from a pinned `synaplan` submodule commit
  and recorded in the compatibility matrix.

## Versioning & the compatibility matrix

Every OTA bundle is recorded in `docs/COMPATIBILITY.md` against the store app version it sits on
top of and the pinned `synaplan` submodule tag it was built from. The bundle version never
implies a new *behavior* contract — if behavior must change, ship a store build and (if needed)
raise the forced-update minimum version.

## Status & setup (Capgo)

Decisions taken: **auto-update** behavior, native-version-bound **canary** and **production**
channels, **signature/E2E encryption enabled**, and hosting on the approved **self-hosted Capgo**
deployment. The native configuration receives `updateUrl`, `channelUrl`, `statsUrl`, the public
signing key, and the default channel through protected release-environment variables.

### Done (code-first — inert until an account/bundle exists)

- ✅ `@capgo/capacitor-updater` added to `package.json` (native plugin) **and** the shared frontend
  `synaplan/frontend/package.json` (so the SPA can call `notifyAppReady()`).
- ✅ `CapacitorUpdater` configured in `capacitor.config.ts`: `autoUpdate: 'atBackground'` with
  `keepUrlPathAfterReload`, `periodCheckDelay`, `resetWhenUpdate`, `appReadyTimeout`, auto-delete
  failed/previous. A published bundle is downloaded in the background while the app keeps running on
  the current bundle, activated when the app moves to the background, and live the next time the
  user opens the app — a launch never waits for the update check and a session is never reloaded out
  from under the user. Urgent changes go through the forced-update gate, not through OTA.
- ✅ A running live conversation holds the background activation (`setMultiDelay` with `kill`,
  set and cleared by `app/synaplan-native.js`), so the reload does not end the conversation.
  The bundle activates at the first background after the conversation.
- ✅ **First launch of a binary** (`app/synaplan-native.js`, `initFirstLaunchOtaApply`): a fresh
  install or a native update starts on the builtin bundle, so every fix published over the air since
  the binary was built would be missing on that one start — the human-check fix of `v5.7.1` was,
  and sign-in failed on the first start of a freshly installed 5.6.7 until the app was reopened.
  On that launch only, the launch screen stays up while the updater answers (4 s for the check,
  12 s in total once a download runs) and a bundle that is pending by then is applied with
  `reload()` under the launch screen. Either ceiling hands over to the builtin bundle and the
  download installs at the next background as usual. The native version is remembered in
  `localStorage` (`synaplan.ota.nativeSeen`), so no later launch waits and no running session is
  ever reloaded. A sign-in or first-run blocker fixed over the air still warrants a store binary:
  the OTA repairs the first start only when the device reaches the update server in time.
- ✅ The launch screen is owned solely by `app/synaplan-native.js` (`launchAutoHide: false`, no
  `autoSplashscreen`): hidden on the SPA's first paint, with a hard ceiling as a safety net. The
  updater's `autoSplashscreen` is deliberately unused because it hides only after the update check
  returns and never arms its own timeout on a cold start, which froze launches for the full network
  timeout when the update server was slow or unreachable.
- ✅ The SPA confirms each launch via `notifyAppReady()` (`src/services/otaUpdates.ts`, native-only)
  so Capgo auto-reverts a bad bundle.
- ✅ `ota.yml` builds from a commit-matching OpenAPI artifact, signs the unique bundle, targets the
  configured self-hosted Supabase host, and supports publish, pause, resume, and rollback.
- ✅ npm scripts prepare deterministic manifests/checksums without publishing as a side effect.
- ✅ Secrets documented (`docs/SECRETS.md`); `.capgo_key_v2` gitignored.

Until the app is registered and a bundle is published, the update check finds nothing and the
builtin `dist/` bundle is always used — i.e. the wiring is a safe no-op.

### Environment setup and first release drill

1. Configure `CAPGO_SUPA_HOST`, the three updater endpoint URLs, the public signing key, and the
   channel name as protected environment variables for `canary` and `production`.
2. Configure `CAPGO_SUPA_ANON`, `CAPGO_API_KEY`, and `CAPGO_BUNDLE_PRIVATE_KEY` as environment
   secrets. Keep the signing-key backup outside GitHub as well.
3. Run `ota.yml` in dry-run mode, then publish to `canary` after approval.
4. Verify cold-start activation and telemetry on physical devices. Publish a deliberately broken
   canary bundle to prove automatic rollback, then exercise the explicit rollback operation.
5. Promote the same reviewed source to `production` only through the protected environment.

### Self-hosted instance runbook (operator)

Every item below was found the hard way during the first real publish (July 2026). A freshly
deployed self-hosted Capgo does **not** work out of the box for CLI publishing; apply these once
per deployment and re-check them after a Capgo/Supabase upgrade.

1. **Grant RPC execute rights.** The deployment shipped without `EXECUTE` for the `anon` role on
   several `public.*` functions the CLI calls (`get_user_id`, `get_orgs_v7`, `get_org_members`,
   `has_2fa_enabled`, ...). Symptom: the CLI reports *"Invalid API key or insufficient
   permissions"* even with a valid admin key; PostgREST returns error `42501`. Fix on the database
   host (idempotent — it only grants what is missing):

   ```bash
   docker exec supabase-db psql -U postgres -d postgres -Atc "
   SELECT format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO anon, authenticated;',
                 p.proname, pg_get_function_identity_arguments(p.oid))
   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND NOT has_function_privilege('anon', p.oid, 'execute');" \
   | docker exec -i supabase-db psql -U postgres -d postgres
   ```

2. **Mark the organization as paid.** The seeded organization starts on a 14-day trial; after it
   expires every upload fails with *"Plan upgrade required"*. A self-hosted instance has no Stripe,
   so set the plan directly (adjust the `customer_id`):

   ```sql
   UPDATE public.stripe_info
   SET status = 'succeeded', paid_at = now(),
       trial_at = now() + interval '99 years',
       product_id = (SELECT stripe_id FROM public.plans WHERE name = 'Enterprise'),
       subscription_anchor_start = now(),
       subscription_anchor_end = now() + interval '99 years',
       is_good_plan = true
   WHERE customer_id = '<customer_id from public.orgs>';
   ```

3. **Let devices reach the channel.** The app requests the `production` channel itself
   (`defaultChannel` in `capacitor.config.ts`), which the server only honors when the channel has
   **"Allow devices to self dissociate/associate"** enabled (or the channel is the app-wide
   default). Symptom: update checks answer `no_channel` and devices stay on the builtin bundle.
   Keep **"Disable auto downgrade under native"** enabled — bundle versions are deliberately
   next-patch prereleases (`4.0.1-synaplan...` on a native `4.0.0`, see
   `scripts/release-lib.mjs`), so the guard passes them while still blocking stale bundles after
   a store update.

4. **Make device downloads verifiable.** The updater answers update checks with a presigned S3
   URL. Three defaults break that URL on a fresh deployment (symptom: the update check succeeds
   but the download returns `403 SignatureDoesNotMatch`, or the URL is plain `http://...:8000`
   which iOS ATS refuses):
   - `S3_ENDPOINT` for the Capgo edge functions must be the **public HTTPS** storage endpoint
     including the scheme (`https://sb.<domain>/storage/v1/s3`), not the internal
     `kong:8000/...` one — the host is part of the AWS signature, and Kong overwrites the
     `X-Forwarded-*` headers the code would otherwise guess it from.
   - The `storage` service needs `STORAGE_PUBLIC_URL: https://sb.<domain>` so it validates
     signatures against the public host instead of the internal `storage:5000` one.
   - `S3_REGION` of the edge functions must equal the storage service's `REGION` (here `stub`);
     the region is part of the signing key and storage only accepts `auto`, `us-east-1`, or its
     own region.
   Both files live in the Supabase deploy directory on the host
   (`supabase/docker-compose.override.yml` and `functions.env`);
   recreate the `functions` and `storage` containers afterwards
   (`docker compose up -d --force-recreate functions storage`).

5. **CLI routing quirks (already codified, do not undo).** The Capgo CLI silently falls back to
   the Capgo **cloud** (`api./files.capgo.app`) for file uploads unless `localApi`/`localApiFiles`
   are set in the `CapacitorUpdater` plugin config — `capacitor.config.ts` pins both to the update
   endpoint's origin. Direct (signed-URL) uploads return HTTP 403 on this deployment, so `ota.yml`
   uploads with `--tus`. The pinned CLI must stay ≥ 8.31.x; older versions cannot authenticate
   with the hashed API keys this instance issues.
