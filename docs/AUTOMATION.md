# Release Automation

> How a release of `metadist/synaplan` reaches an installed app, what the guard rails are, and how
> to stop a rollout.
>
> Publishing the GitHub release is the one deliberate step; everything after the publish is
> unattended.

Related: [`OTA_POLICY.md`](./OTA_POLICY.md) for what may ship over the air,
[`COMPATIBILITY.md`](./COMPATIBILITY.md) for the pin record, [`SECRETS.md`](./SECRETS.md) for the
credentials this chain needs.

## The chain

| # | Where | Workflow | What it does |
|---|-------|----------|--------------|
| 0 | `synaplan` | `release-tag.yml` | A maintainer starts it when a release is due. It refuses a commit without a successful CI run, creates the patch tag `vX.Y.Z`, and prepares a **draft** GitHub release with generated notes. The tag feeds the platform jobs (`ci.yml`, Docker images, version pins) but never the apps. |
| 1 | `synaplan` | — | A maintainer reviews and **publishes** the draft release. This is the deliberate step that starts the mobile chain — merges and tags alone never reach the apps. |
| 2 | `synaplan` | `mobile-release-artifacts.yml` | Runs on `release: published`. Verifies a green CI run for the released commit, classifies everything merged since the previously published release with `scripts/mobile-impact.mjs`, publishes the attested `mobile-release-<tag>-<sha>` artifact, and — only for `ota-candidate` or `store-required` — starts `sync-synaplan.yml` in this repository. `backend-only` and `no-app-impact` releases end here. |
| 3 | `synaplan-apps` | `sync-synaplan.yml` | Verifies the artifact and its attestation, moves the submodule pin, updates `COMPATIBILITY.md` and `IDENTIFIERS.md`, opens a PR and enables auto-merge. A `store-required` release also sets the app version to the Synaplan version (see the version scheme in `IDENTIFIERS.md`); an `ota-candidate` release keeps it. |
| 4 | `synaplan-apps` | `ci.yml` | Builds the web bundle and runs the drift gate on the PR. Green means the auto-merge fires. |
| 5 | `synaplan-apps` | `release-dispatch.yml` | Reads the classification recorded by the sync PR and routes it: `ota-candidate` to `ota.yml`, `store-required` to `store-rc.yml`. |
| 6a | `synaplan-apps` | `ota.yml` | Builds, signs and publishes the bundle to the production channel. |
| 6b | `synaplan-apps` | `store-rc.yml` | Reads App Store Connect before building and refuses an iOS version that is not above the highest closed train. Refuses an Android build while a foreground service type is not declared in the Play Console (`.github/play-declarations.json`). Then builds signed binaries and uploads them to TestFlight and the Play internal track. |
| 7 | `synaplan-apps` | `ota-health.yml` | Watches the freshly published bundle and rolls back automatically when it fails to become healthy. |

The classification is written to `.github/release-route.json` by the sync workflow, so step 5 routes
on a value that was verified against the signed source manifest instead of re-deriving it.

## Cutting a release

```bash
# Preview: reports the classification and the tag without creating anything
gh workflow run release-tag.yml -R metadist/synaplan -f dry_run=true

# Tag + draft release
gh workflow run release-tag.yml -R metadist/synaplan

# Then: review the draft on GitHub and PUBLISH it — that starts the mobile chain
```

Releasing is deliberate rather than per-merge or per-tag: publishing one release collects every
merge since the previously published release into a single classification and at most one delivery.
Ordinary backend work classifies as `backend-only` (nothing ships to the app) and ordinary frontend
work as `ota-candidate` (ships over the air) — a store submission happens only when the release
contains a `store-required` change: native, forced-update logic, or the update mechanism itself,
or purchase, sign-in transport, or native-contract code whose pull request was not approved for
delivery over the air ([`OTA_POLICY.md`](./OTA_POLICY.md), "How a change is routed"). The dry run names the
pull requests that still lack the `mobile-ota-approved` label; the label can be added after the
merge and before the release is published.

## What is still manual

- Deciding when to cut a release and when to publish the draft.
- Submitting a store build for App Store review and answering review questions. Everything up to
  the TestFlight and Play internal builds is automatic, provided the internal TestFlight group
  stays on automatic distribution ([`STORE_SETUP.md`](./STORE_SETUP.md)).
- The one-time credential setup below.
- Pinning against a `synaplan` feature branch that has not been merged yet. See
  [`DEVELOPMENT.md`](./DEVELOPMENT.md); no pin is needed to build and run locally.
- Counting the app version up when a store build is not opened by a `store-required` sync. The
  preflight in `store-rc.yml` stops that build; it does not pick the next version itself.

## When the App Store train is closed

Apple closes a version for new builds once that version is approved. `store-rc.yml` checks this
before it builds, so a closed train fails in about a minute instead of after the signed archive.
The check only reads App Store Connect. A dry run warns and still builds, because it never uploads.
A real upload stops.

The failure names the App Store state. To open the next train:

```bash
npm run release:version -- --dry-run
npm run release:version
```

That writes `package.json`, `package-lock.json`, `docs/COMPATIBILITY.md` and `docs/IDENTIFIERS.md`.
Commit them on a branch, merge, then start Mobile Store RC again:

```bash
gh workflow run store-rc.yml -R metadist/synaplan-apps -f dry_run=false
```

## One-time setup

Creating the apps needs organization-level rights. Until that is done, the chain stops after step 2
and `mobile-release-artifacts.yml` reports a skipped dispatch.

> **Doing it for the first time?** [`AUTOMATION_SETUP.md`](./AUTOMATION_SETUP.md) walks through the
> same setup click by click. This section is the reference for what has to exist and why.

### 1. Three GitHub Apps

| App | Installed on | Repository permissions | Secrets stored in |
|-----|--------------|------------------------|-------------------|
| Release tagger | `metadist/synaplan` | Contents: read and write | `synaplan`: `MOBILE_TAG_APP_ID`, `MOBILE_TAG_APP_PRIVATE_KEY` |
| Dispatcher | `metadist/synaplan-apps` | Actions: read and write, **no Contents** | `synaplan`: `MOBILE_APPS_APP_ID`, `MOBILE_APPS_APP_PRIVATE_KEY` |
| Synchronizer | `metadist/synaplan-apps` | Contents + Pull requests: read and write | `synaplan-apps`: `MOBILE_SYNC_APP_ID`, `MOBILE_SYNC_APP_PRIVATE_KEY` |

App tokens are required rather than the default `GITHUB_TOKEN` in two places: a tag created with
`GITHUB_TOKEN` does not start a workflow run, so nothing would ever be built, and a merge performed
with it would record the release route without ever acting on it.

Three apps rather than one keeps the write scope for the app repository out of the public
repository, and keeps the tagger's write access to `synaplan` away from the app repository.

### 2. Repository settings in `synaplan-apps`

Enable **Allow auto-merge** under Settings → General → Pull Requests. Without it
`gh pr merge --auto` fails and the chain stops at an open pull request.

Repository-level secrets (Settings → Secrets and variables → Actions):

| Secret | Why it cannot live in an environment |
|--------|--------------------------------------|
| `MOBILE_SYNC_APP_ID` / `MOBILE_SYNC_APP_PRIVATE_KEY` | `sync-synaplan.yml` runs without an environment |
| `SYNAPLAN_ARTIFACT_TOKEN` | Also read by `ci.yml`, which runs without an environment. Only needed if `GITHUB_TOKEN` cannot read Actions artifacts and attestations from `metadist/synaplan` |

### 3. Environments in `synaplan-apps`

Create `canary`, `production` and `store-qa` under Settings → Environments.

Do **not** add required reviewers to `canary` or `production`: a reviewer there reintroduces the
manual approval this chain removes, and `production` is shared with `ota.yml`. A store submission
is a human decision anyway, so `store-qa` may keep reviewers — the automatic build still runs, only
the upload waits.

`canary` and `production` (used by `ota.yml` and `ota-health.yml`):

| Name | Kind | Value |
|------|------|-------|
| `CAPGO_API_KEY` | secret | Upload-scoped key of the self-hosted deployment |
| `CAPGO_SUPA_ANON` | secret | Anonymous key that routes the CLI to the self-hosted backend |
| `CAPGO_BUNDLE_PRIVATE_KEY` | secret | Bundle signing key; keep an encrypted offline backup |
| `CAPGO_SUPA_HOST` | variable | Self-hosted Supabase host, e.g. `https://sb.capgo.<domain>` |
| `CAPGO_CHANNEL` | variable | **Must equal the environment name** — `ota.yml` refuses a mismatch |
| `CAPGO_UPDATE_URL` | variable | Updater endpoint, HTTPS, e.g. `https://api.capgo.<domain>/updates` |
| `CAPGO_CHANNEL_URL` | variable | Channel endpoint, HTTPS, e.g. `https://api.capgo.<domain>/channel_self` |
| `CAPGO_STATS_URL` | variable | Statistics ingest endpoint the app reports to, e.g. `https://api.capgo.<domain>/stats` |
| `CAPGO_BUNDLE_PUBLIC_KEY` | variable | Counterpart of the signing key, compiled into the binary |
| `CAPGO_STATS_API_URL` | variable | Statistics **query** root for `ota-health.yml`, e.g. `https://api.capgo.<domain>/statistics`; needs a read-scoped key. A value containing `{appId}` or `{bundle}` is used verbatim instead |

`store-qa` (used by `store-rc.yml`):

| Name | Kind | Value |
|------|------|-------|
| `ANDROID_KEYSTORE_BASE64` | secret | Upload keystore, base64 encoded |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | secret | Keystore credentials |
| `IOS_DISTRIBUTION_CERTIFICATE_BASE64` | secret | Distribution `.p12`, base64 encoded |
| `IOS_DISTRIBUTION_CERTIFICATE_PASSWORD` | secret | Password of that `.p12` |
| `IOS_PROVISIONING_PROFILE_BASE64` | secret | App Store provisioning profile, base64 encoded |
| `APPLE_TEAM_ID` | secret | Apple Developer team identifier |
| `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID` | secret | App Store Connect API key identifiers |
| `APP_STORE_CONNECT_PRIVATE_KEY` | secret | Contents of the `.p8`, downloadable only once |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | secret | Play service-account JSON |
| `CAPGO_UPDATE_URL`, `CAPGO_CHANNEL_URL`, `CAPGO_STATS_URL`, `CAPGO_BUNDLE_PUBLIC_KEY` | variable | Compiled into the binary, so a store build targets the reviewed deployment |
| `CAPGO_PRODUCTION_CHANNEL` | variable | Default channel of a store build, normally `production` |
| `TESTFLIGHT_INTERNAL_GROUP` | variable | TestFlight group that receives the build, default `Internal` |

`store-rc.yml` deliberately declares no `workflow_call` secrets: the credentials are resolved from
this environment, so an automatic call cannot substitute them.

### 4. Verification run

```bash
gh workflow run sync-synaplan.yml \
  -R metadist/synaplan-apps \
  -f synaplan_ref=v4.0.6 \
  -f synaplan_sha=<the 40-character sha of that tag>
```

A successful run opens a synchronization pull request. The chain is live once that PR merges by
itself.

## Guard rails

- **Classification is fail-closed.** `.github/mobile-impact-policy.json` in `synaplan` routes every
  path that is not explicitly allow-listed to `store-required`, so an unclassified change can never
  reach a device over the air. New paths are classified in the same PR that introduces them.
- **A decision is read from the pull requests.** Purchase, sign-in transport, and native-contract
  paths ship over the air only when every pull request that changed them since the previous
  release carries `mobile-ota-approved`. A failed label lookup fails the classification; it never
  approves. `mobile-impact:store-required` on any pull request of a release forces the store route.
- **Only a published release starts the chain.** Merges to `main` and tags feed the platform jobs
  at most; nothing reaches an installed app without a maintainer publishing a GitHub release.
- **Only `ota-candidate` reaches `ota.yml`.** The workflow re-checks the classification against the
  release route file and refuses anything else.
- **Bundles are signed.** `ota.yml` signs each bundle with `CAPGO_BUNDLE_PRIVATE_KEY`; the app
  verifies against the public key compiled into the binary.
- **The device reverts by itself.** A bundle that does not call `notifyAppReady()` within
  `appReadyTimeout` is discarded and the previous bundle is restored.
- **The channel is watched.** `ota-health.yml` polls the published bundle and rolls back
  automatically when the healthy share stays below the configured threshold.
- **Store binaries stay tied to their build.** `store-rc.yml` records a SHA-256 for every signed
  artifact and `production-promotion.yml` re-checks it before touching a rollout. Signed provenance
  would be the stronger guarantee, but GitHub only offers it for private repositories on Enterprise
  Cloud; the OpenAPI artifact from the public `synaplan` repository is still attested and verified.

## Canary stage and version floor

Both are switches. Unset, the chain behaves as before: one build, straight to `production`, every
binary of the same major version receives it.

### Canary stage

Set the repository variable `OTA_CANARY_DEVICES` to the number of devices that must run a bundle
before everyone gets it (`1` is a sensible start). `release-dispatch.yml` then:

1. publishes the bundle to the `canary` channel only,
2. waits up to `OTA_CANARY_WAIT_MINUTES` (default `60`, at most `120`) until that many devices
   report the bundle to the statistics API,
3. puts **the same bundle** on `production` (`ota.yml` operation `promote`; nothing is rebuilt) and
   watches it as before.

If the devices do not report in time, the run turns red and `production` is untouched. The bundle
stays on `canary`. Once a device runs it, promote by hand: **Mobile OTA Candidate** → operation
`promote`, channel `production`, the bundle version from the failed run's summary.

What this needs, and what it does not prove:

- **A device on the canary channel.** A store binary follows `production`. Assign each test device
  to `canary` as a device override in the Capgo console. Without one, every release waits for the
  timeout and then for a person — do not switch the stage on before a device is assigned.
- **Someone opens the app.** A device fetches a bundle when the app comes to the foreground and
  starts it on the next launch: open, send to the background, open again.
- **It proves the bundle starts.** A device that cannot start a bundle reverts and reports the old
  version, so a counted device booted it. It says nothing about whether sign-in or purchases work;
  that still takes a person using the canary device.
- **The statistics come from a daily rollup.** Whether a device shows up within the hour on our
  deployment has not been measured. The first canary run answers that; raise the wait or promote by
  hand if it does not.

### Version floor

A bundle is web code built against one native shell. A binary older than that shell may lack a
plugin the bundle calls. The floor keeps such binaries on the bundle they have.

Set the repository variable `OTA_MIN_UPDATE_VERSION` to the oldest store version (`x.y.z`) whose
binary can run current bundles. `ota.yml` passes it as `--min-update-version` on upload. Raise it
in the pull request that prepares a store release whenever that release adds or changes something
in `frontend/native-contract.json` of the pinned `synaplan` source — a plugin, a bridge, or a plugin major version.
Leave it alone otherwise, or users who have not updated from the store stop receiving fixes.

The variable alone does nothing. The update server only reads the floor on a channel whose
"disable auto update" strategy is **metadata**; set that once for `canary` and `production` in the
Capgo console. Two things there are unverified and need one test before relying on the floor:

- that our self-hosted version honours the `metadata` strategy at all, and
- that a device below the floor is really refused. Check with a binary older than the floor on the
  canary channel: it must keep its bundle.

Until that test has passed, treat the floor as not in force.

## Stopping a rollout

```bash
# Freeze the channel: devices keep what they have, nothing new is served
gh workflow run ota.yml -R metadist/synaplan-apps \
  -f operation=pause -f class=ota-candidate -f channel=production -f dry_run=false

# Roll back to a known good bundle
gh workflow run ota.yml -R metadist/synaplan-apps \
  -f operation=rollback -f class=ota-candidate -f channel=production \
  -f rollback_bundle=<bundle version> -f dry_run=false

# Resume
gh workflow run ota.yml -R metadist/synaplan-apps \
  -f operation=resume -f class=ota-candidate -f channel=production -f dry_run=false
```

Published bundle versions are recorded in the run summary of `ota.yml` and in the
`Current OTA bundle` column of [`COMPATIBILITY.md`](./COMPATIBILITY.md).

To stop the automation entirely, stop publishing releases — or disable
`mobile-release-artifacts.yml` in `synaplan` so nobody can. No published release means no chain.

## Operational dependencies

Every workflow runs on GitHub-hosted machines. There is no build machine to maintain, and **no
contributor ever needs a runner**: cloning the repository and following [`DEVELOPMENT.md`](./DEVELOPMENT.md)
is the whole setup. Release infrastructure is deliberately not part of a development environment —
a runner executes workflow code with repository secrets, which does not belong on a personal laptop.

Two consequences follow from that choice:

- **The Capgo endpoints must be reachable from the public internet.** `ota.yml` and `ota-health.yml`
  run on `ubuntu-latest`, so an upload or statistics endpoint that only answers inside a private
  network would fail there. The updater endpoint is public by necessity anyway, since installed apps
  fetch from it.
- **`store-rc.yml` is pinned to `xcode-27`, not `macos-latest`.** A signed release must not silently
  move to a new operating system and Xcode default. `macos-26` only carries Xcode 26, whose SDK
  does not include the iOS 27 CarPlay overlay API. The `xcode-27` image (arm64, public preview)
  carries Xcode 27 and the Android SDK, so a single job produces both artifacts. The job selects
  `Xcode_27.app` and refuses a beta. macOS minutes are billed at ten times the
  Linux rate; store builds are rare enough for that to be cheaper than owning a Mac, but it is the
  reason the frequent OTA path stays on Linux.

When the pinned image is retired, the explicit Xcode assertion in the workflow fails loudly rather
than producing a build against an unreviewed toolchain.
