# Managed provider runtime updates

This runbook owns release discovery and publication for the qualified provider
runtimes that Scient can install privately. It does not own provider login,
runtime selection, download/extraction policy, local install/update/repair/remove
transactions, or system/custom installations. Those remain in the
[provider lifecycle architecture](../internals/provider-lifecycle.md) and
`@scientfactory/provider-runtime`.

## What is published

`automation/managed-runtime-catalog-v1` is a generated data branch. Its
`apps/server/src/scient/providerLifecycle/managed-runtime-catalog.json` file is
the remote last-known-good catalog read by the new catalog client. The app imports
`bundled-managed-runtime-catalog.json` in the same directory as its offline/minimum
fallback. A weekly workflow snapshots the qualified feed into that **new bundled file**
(see [Bundled snapshot](#bundled-snapshot)); requalify changed runtime policy.

The older `managed-runtime-catalog.json` on **main** is a compatibility snapshot
still read directly by v0.6.9. Do not overwrite it during release preparation:
those clients cannot extract the newer, larger Cursor packages. The identical
filename on the **generated branch** is the current feed, not this legacy snapshot.

The generated branch may change only immutable release facts for an existing
app-approved provider and target: version, artifact name, HTTPS URL, checksum,
and byte size. The app and CI both re-apply policy compiled on `main`; the branch
cannot introduce a provider or target, change extraction or smoke behavior,
widen an allowed host or path family, or increase a support tier.

## Installer compatibility

`MANAGED_RUNTIME_POLICY` in `@scientfactory/provider-runtime` owns the current
contract revision for each release family. The app, discovery, native qualification,
and publication use this registry. Each bundled provider entry must declare the
same revision; its version and artifact receipts must remain previously qualified.

A new family may ship compiled packaging policy before its first release. Scient Agent does
this for macOS, Linux (glibc) and Windows on x86-64 and ARM64: its policy fixes the repository,
stable version floor, each platform's asset name,
checksum algorithm, executable, and qualification behavior, but the bundled catalog contains
no Scient entry. Discovery keeps it absent when GitHub reports no stable release. Only a real
release that passes native qualification can add the first entry. No placeholder checksum or
download URL is an installable artifact. A cached qualified release and a durable installation
receipt remain usable after an offline restart; the receipt can also select the repair artifact.

Muse's official stable channel and manifest identify six raw executables with
SHA-256 and exact size. The app binds the download host, pathname, channel, full numeric
`major.minor.patch-Rrevision[.subrevision]` identity and target filename. Native
qualification checks exact revision, read-only MSP initialization, `model/list`,
close, activation and removal, plus repair in qualify-only runs. These checks do not verify authentication
or account entitlement; private filesystem paths alone do not isolate OS stores.
Muse revisions compare numerically (`R10` follows `R9`), never lexically.
Contract 2 raises Muse's download limit from the shared 512 MiB to 1 GiB, because Muse
1.4.24's Windows executables are 532 MiB (arm64) and 578 MiB (x64). The app refuses a larger
artifact when the catalog offers it and again while downloading. Contract 1 remains
historical, so older Scient builds keep the Muse they can download.

When a provider's new releases require changed extraction or execution policy,
advance only that family's revision and list the previously published revision
as historical. Published historical entries are preserved as data, without
interpreting them as candidates for the new installer or relabeling them during
another provider's update. Unknown revisions are rejected for the selected family;
structurally valid sibling entries, including future contracts, remain untouched.
The root schema still fails closed. A malformed sibling is reported and omitted,
without preventing healthy families from discovering or publishing. Discovery collects a
fresh complete candidate under the current policy, including when the release
version has not changed. Every required native runner must qualify it before
publication may replace the historical entry. A contract-only transition may
preserve the same release, but cannot change or remove its existing artifacts.

Older Scient builds reject the new contract and retain their compatible cached
or bundled release. Their installed runtime keeps working; they must update Scient
to receive runtimes requiring the new contract. Updated builds use their bundled
floor until a compatible qualified feed is available. Other release families
continue updating independently. Remote catalog metadata never changes an app's
installer policy. Keep the legacy main-branch compatibility snapshot unchanged.

Codex contract 4 resolves required companion executables from app-owned stable-version
rules. Packages before 0.163.0 still require the patched `codex-resources/zsh/bin/zsh`;
0.163.0 and newer use OpenAI's standard shell executor and no longer bundle it.
The code-mode host, ripgrep, Linux bubblewrap and Windows sandbox executables remain
required. The same rules apply during discovery, qualification, installation and
receipt-based repair. Feed metadata cannot change them.
Contract 5 raises the expanded-data limit from 512 MiB to 768 MiB, because Codex 0.166.0
unpacks to 516 MiB on Linux x64 and 560 MiB on Windows x64. Contract 4 and earlier
remain historical, so older Scient builds keep their compatible cached or bundled Codex
instead of attempting a package their limit would reject. The bundled fallback's
release version and bytes are unchanged by this contract transition.

The Codex extraction policy accommodates the official voice payload and reserves bounded
headroom for later package growth: all Codex targets allow up to 128 entries
and 768 MiB of expanded data. The shared extraction default
remains 32 entries for other providers. Changing these Codex-specific
limits requires code review and native qualification, not a feed edit.
Extraction errors report the entry at rejection, the running entry/byte counts,
and their limits; the counts are observed so far, not a scan of the entire archive.

Antigravity has one active channel, `antigravity`. Google publishes the CLI with ACP built in.
The historical `antigravityAcp` entry stays read-only for older clients. Discovery and promotion
preserve it unchanged. Contract 1 remains readable as history. Contract 2 describes the final
paired releases. Explicit custom paths keep their routing.

### Cursor builds on the same date

Cursor's `YYYY.MM.DD-hash` suffix identifies a build; its hashes are not ordered.
Same-date replacements carry a bounded `supersedes` set of earlier builds qualified
that day (at most 64, without duplicates or cycles). Discovery binds a candidate to
the published Cursor predecessor's complete identity. Publication rechecks that
predecessor and the official stable pointer after native qualification; changes
require rediscovery. The candidate-only predecessor fingerprint is not published.
Same-version target expansion preserves both artifact bytes and ordering metadata.

Clients use the same comparator for refresh, Update eligibility, atomic cache
restore, and durable install receipts. Known older same-date entries cannot replace
cached successors. Repair preserves a newer installed receipt, including a same-date
legacy receipt whose order is unknown. Fresh installs use the qualified feed. Both
app and release qualification require the native Cursor `--version` to match the
pinned identity. Older apps safely lack this new same-date update capability.

## Automated path

`managed-provider-runtime-updates.yml` also accepts the `scient-agent-release-published`
repository dispatch from Agent publication. It qualifies only Scient. The payload
`{tag, sha, repository: "ScientFactory/scient-agent"}` is a notification, not a
catalog override: discovery still resolves the official stable release, and all native
qualification and full candidate mirror checks still precede publication. A delayed
notification cannot publish an older release. Agent needs a token scoped to dispatch to
this repository; its own `GITHUB_TOKEN` cannot cross repositories. The Agent sender's
`DESKTOP_QUALIFICATION_TOKEN` must be provisioned separately; adding the receiver does
not configure that credential. Desktop's existing release app credentials still own
catalog publication. No runtime activates without its existing local qualification.

`managed-provider-runtime-updates.yml` runs every two hours and may also be
started manually. It invokes `managed-provider-runtime-update-provider.yml`
once for each of Codex, Claude, Antigravity, Cursor, Droid,
Grok, Pi, Oh My Pi, Scient Agent, and Muse. The release-family runs are intentionally independent:

1. Read the latest generated catalog, or the bundled catalog before the branch
   exists.
2. Read only that provider's official stable pointer.
   Droid uses Factory's native `factory-cli/LATEST` download channel, not the
   independently maintained changelog RSS. Pi uses the official `earendil-works/pi`
   stable GitHub release. Oh My Pi uses the `can1357/oh-my-pi` stable GitHub release
   and selects the newest supported release up to `OMP_SUPPORTED_MAJOR` in
   `@scientfactory/provider-runtime`. Contract 2 accepts 18.2.8 through 19.x. Contract 1
   clients keep their cached or bundled 18.x runtime. Qualifying a new major requires
   a code change because publication only accepts newer versions.
   Scient Agent uses `ScientFactory/scient-agent` stable GitHub releases and their raw
   executables, one per target (`scient-agent-darwin-arm64`, `-darwin-x64`, `-linux-x64`,
   `-linux-arm64`, `-windows-x64.exe`, `-windows-arm64.exe`), each with its `.sha256`
   companion. The macOS executables are signed and notarized. A release is approved only when
   it carries every target. A missing stable release is an unchanged result, not a failed
   installation or permission to use an unsigned CI artifact.
3. If the version is newer, its installer contract changed, or an older feed is
   missing a subsequently approved target, collect complete immutable metadata
   for every app-approved target.
4. Exercise the normal managed-runtime engine on hosted macOS Apple-silicon,
   macOS Intel, Linux x64/ARM64, and Windows x64/ARM64 runners. Each runner downloads,
   verifies, materializes, checks package contents, smoke-tests, activates, and
   removes its native artifact in a temporary private root.
   Pi uses all six runners. In addition to the shared lifecycle checks, each native
   Pi binary runs the isolated live Pi integration suites once against synthetic local
   model endpoints. Those suites verify runtime/RPC behavior, custom-model protocols,
   secret isolation, and preservation of Pi-owned configuration before repair and removal.
   Oh My Pi uses all six runners; its musl builds are not approved. After
   install and after repair, `apps/server/scripts/qualify-omp-rpc.ts` runs the app's own
   managed-activation check against the installed binary: the RPC v2 handshake, the
   reported version, and `get_state`, in an isolated home without a session, tools,
   extensions, skills or rules. Its server dependencies are installed for that step.
   Scient Agent runs its own runtime-info identity check, then RPC v2 and `get_state`, on all
   six runners. The same qualification runs during app activation.
   Both the early executable smoke test and RPC qualification use temporary Scient-owned
   state and an empty home. A synthetic model configuration permits startup without an
   account; no model request is sent. Installation qualification is independent of sign-in.
   Droid uses all six runners for the shared lifecycle checks. On the two macOS runners the
   installed binary also runs the live Droid suites once (`--droid-live-tests`), against
   local stubs with a fixture key and a private home, so no Factory account or network is
   involved. They cover ACP startup and the session controls the app reads (model, autonomy
   level, reasoning effort), turns over every custom-model protocol, status probes, and the
   guards for custom-model keys, background generation and request loops. The fixtures use
   POSIX shells and are verified on macOS only; Linux and Windows binaries of the same
   release are qualified by the shared lifecycle checks.
   Pi and Droid live suites run from the server workspace with its test configuration,
   not the repository's multi-project entrypoint. Their filtered dependency installation
   need not link unrelated desktop, mobile, or web workspaces.
   Antigravity runs both the generic CLI lifecycle checks and the app's ACP installer on
   x64 and ARM64 macOS, Windows and Linux. Google stopped publishing its musl CLI after
   1.6.1, so new releases carry no musl build and none is qualified. The ACP check uses the
   candidate directly, initializes the agent without signing in, checks the selected
   executable, repairs it, verifies activation in a fresh service and removes it.
   A missing CLI artifact fails qualification even when the app has a bundled fallback.
5. Queue every publication (`queue: max`) under one shared writer lock, re-read
   the latest catalog, validate only the selected family on the immutable
   discovery commit, and merge only the provider that passed.
6. Confirm that current `main` still descends from the discovery commit and that
   managed-runtime policy, discovery, qualification, and publication code did
   not change while the candidate was running. For Droid, qualification code
   also includes everything its live protocol suites load: the provider and
   text-generation code, the server modules those import (settings, custom
   models, source control, VCS, auth, telemetry and the like) and the workspace
   packages behind them. Those paths are folders, so a module added to one of
   them is covered, and `scripts/managed-provider-runtime-workflow.test.ts`
   follows the suites' imports and fails when a module they load lies outside
   the guard. Droid and Pi also guard the live-suite runner and server test
   configuration, including the modules that configuration loads.
   ACP and Scient's server qualification inputs likewise invalidate
   only their own families, with import-graph regression coverage. Common policy,
   discovery, shared package, artifact-qualification and publication changes
   still invalidate all families. Other `main` changes do not block publication; a
   guarded change requires a fresh run.
7. Publish with a normal fast-forward push using the release GitHub App. If an
   external writer advances the data branch, retry at most three times, rereading
   and remerging the selected family each time. Policy code stays on the immutable
   discovery checkout; a separate temporary Git worktree owns the data commit.

A failed provider is red in its own matrix entry and does not stop other
providers. Failed discovery, incomplete metadata, a failed native check, a
downgrade, a same-version repack, or a publication race leaves the current
catalog untouched. Same-version contract transitions and target expansions require
complete native qualification and preserve every previously published artifact
byte-for-byte. The workflow never force-pushes and never opens a catalog
PR, so an unrelated monorepo test cannot suppress a qualified provider update.

An older feed may omit an app-approved family, such as subsequently added ACP or Pi, or approved
targets added after that provider first published. Validation preserves those omissions so other
providers can continue independently. Discovery uses that family's bundled policy baseline, but
collects and qualifies the complete official release even if its version matches the bundle.
Publication may add only approved missing targets while preserving every existing same-version
artifact exactly. Only that family's successful publication expands the feed; no unrelated provider
run seeds unqualified entries.
The runtime package owns the shared release-family list. A workflow contract test
keeps the scheduled matrix and manual choices aligned with that list.

### Bundled snapshot

`bundled-managed-runtime-snapshot.yml` runs every Sunday (and on demand). It runs
`node scripts/snapshot-bundled-managed-runtime-catalog.ts`, which moves each provider in
`apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json` to the
release the generated branch offered seven days earlier (`--soak-days`), or to an older
one the branch fell back to since, because a step down is a withdrawal; either must itself
have been published before that point. If the selected release has a valid subset of today's
approved targets, the snapshot reports which targets are missing and keeps that provider's
entire bundled entry until a complete release qualifies. Other providers can still advance.
Retired targets are left out, because their publisher may already have deleted the downloads.
The bundle is the rollback floor, so it never moves
back, and a provider it does not carry (Scient Agent) stays unbundled. A feed withdrawal
cannot reach below a release once an app bundles it: that app keeps offering the bundled
release for fresh installs, repairs and **Update** from an older install until a newer
release is published. Installed runtimes are never downgraded either way. The soak keeps that exposure to releases the feed has served for a
week. Any change goes to the `automation/bundled-runtime-snapshot` pull request, opened with
the release app and set to merge once the required checks pass. Every run first closes the
previous snapshot pull request, which also takes it out of the merge queue. Live update
availability does not wait for this snapshot, but it keeps a newly installed app close to
the current qualified floor before its first network refresh. The same command updates a
local checkout; it needs `origin/automation/managed-runtime-catalog-v1` fetched.

A bundled version must not bypass native qualification: a failed feed publication does
not withdraw an artifact already present in the bundle. Qualify the exact bundled
candidate with the intended installer before shipping; if it fails, hold that release
or retain the last qualified provider entry as a whole (do not mix artifact versions).

## App behavior

Released apps start a non-blocking catalog refresh with the server, use ETags,
and revalidate at most hourly after a successful fetch. A failed attempt is
eligible for retry after five minutes. The atomic disk cache and bundled catalog
keep the provider screens available while offline. Disabling **Provider update
checks** prevents network refresh; re-enabling it asks for an immediate refresh.
Each network refresh has one ten-second deadline covering response headers and
the catalog body. A stalled response is aborted and leaves the last good catalog
and ETag intact; later refreshes remain eligible under the existing retry policy.

When one provider entry changes, Scient recomputes only that provider's managed
runtime summary. It does not reload provider processes, interrupt sessions,
change credentials, switch runtime sources, or install anything. If the active
source is an older healthy Scient-managed runtime, the existing **Update** action
appears. Clicking **Install** or **Update** runs the existing server preflight and starts
the transaction with that plan's exact catalog revision, without a second confirmation.
The local machine independently repeats integrity, package, smoke, and atomic
activation checks. **Repair** refreshes the same catalog and selects the latest known
qualified release, including when that version is already installed. If the catalog
cannot be refreshed, the last good catalog/bundle is used; a compatible newer installed
receipt is not downgraded. ACP rejects an older offer when its installed registry
receipt is newer, rather than guessing missing archive metadata. Repair does not revoke credentials or modify external installs.
Removal uses only local state and does not depend on a current download offer.

On Windows, installer-owned directory moves and removal tolerate transient file locks
with bounded backoff (up to fifteen seconds per operation). The first attempt is
immediate; permanent failures remain failures. Activation retries never deliberately
overwrite a destination that appeared during the wait. Cancellation stops activation
retries, while restoration/cleanup keeps its own bounded opportunity to finish.
The activation journal and backup remain available if restoration cannot complete.
ACP scoped cleanup preserves both the original operation failure and a cleanup failure;
qualification cleanup does likewise. These are filesystem retries, not repeated
downloads or CI attempts that discard failed runs.

## Credentials and branch authority

The existing release GitHub App needs only repository **Contents: read and
write** for publication. The scheduler's default token remains read-only. Do
not add pull-request, Actions, administration, or secrets permissions for this
workflow. Only the bundled snapshot workflow mints **Pull requests: write** from
the same app, to open its pull request.

Treat the generated branch as automation-owned during normal operation. Do not
hand-edit or force-push it. A routine correction must first be encoded in
discovery, policy, or validation on `main`, then qualified through the same
workflow. If the branch is deleted, the next successful provider run recreates
it from its immutable `main` source and the bundled catalog; until every provider
runs again, previously published releases may remain unavailable to fresh apps.

## Operating and recovery

- Open **Actions > Promote managed provider runtime updates** to inspect the
  release-family results or start a manual run.
- Open the failed provider's reusable-workflow run to identify whether stable
  discovery, metadata collection, a native runner, or publication failed.
- A transient provider or runner failure needs no rollback; retry that workflow
  after the external condition clears.
- If an official stable endpoint or artifact layout changed, update only that
  provider's discovery and app-owned manifest policy, advance its contract when
  the release needs changed installer behavior, add focused fixtures, and re-run
  every approved native family before publication.
- If an incorrect entry was somehow published, disable provider update checks
  only as temporary client-side containment. The break-glass withdrawal is a
  reviewed, normal (non-force) commit that restores only the affected provider's
  last qualified entry on the generated branch. Then run **Snapshot bundled
  provider runtimes**, which closes any open snapshot pull request that could
  still bundle the withdrawn release. Fix discovery or policy on `main` before
  re-enabling automation. Never replace bytes under an existing version.
- After this replacement workflow lands and its first generated-branch
  publication succeeds, close the superseded
  `automation/managed-runtime-catalog` PR/branch. It is not an input to the app.

## Local qualification

Before merging runtime-policy changes, run **Promote managed provider runtime
updates** on the feature branch, choose the affected `provider`, and enable
`qualify_only`. Branch runs always prohibit publication, even if that checkbox
is left off. They qualify the caller's immutable commit, never current `main`,
and do not mint a publication token. Qualification-only runs include repair and
repeat the Windows install/repair/remove cycle five times; every attempt must
pass (these are not retries that hide a failure).

```sh
gh workflow run managed-provider-runtime-updates.yml \
  --ref <feature-branch> -f provider=pi -F qualify_only=true
```

Cursor's complete 2026.09.02 Unix packages expand to 511–570 MiB, so its
app-owned tar budget is 768 MiB. Windows retains its 384 MiB ZIP budget; both
remain capped at 768 entries. Do not remove bundled executables to fit an older
budget or increase the shared defaults. The extractor permits an explicitly
reviewed budget up to 768 MiB independently of the 512 MiB default download
ceiling and default expansion budget. Native probes must finish closing
before activation or failure cleanup moves the payload.

The v0.6.9 production app still reads the catalog from `main` and has the older
Cursor extraction budget. Keep that legacy Cursor entry unchanged until a
separately reviewed compatibility transition; qualify newer Cursor packages on
the generated branch for builds containing the new reader and budget. A release
snapshot updates only the separate bundled file; it must not advertise an incompatible
package at the legacy main URL.

Use temporary files; do not edit the bundled catalog merely to test discovery:

```sh
node scripts/update-managed-runtime-catalog.ts \
  --provider claudeAgent \
  --input apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json \
  --output /tmp/managed-runtime-candidate.json

node scripts/qualify-managed-runtime-catalog.ts \
  --provider claudeAgent \
  --catalog /tmp/managed-runtime-candidate.json

node scripts/promote-managed-runtime-catalog.ts \
  --provider claudeAgent \
  --current apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json \
  --candidate /tmp/managed-runtime-candidate.json \
  --output /tmp/managed-runtime-promoted.json
```

For Antigravity, discover with `--provider antigravity` and run both checks on the same candidate.
These checks stop before Google approval. When qualifying a new CLI for automatic return on macOS
or Windows, also sign in with a test account in an isolated desktop profile. Restart with the same
profile and verify that the account and models load without another sign-in. This checks that the
browser flow and the normal runtime still share file storage.

```sh
node scripts/qualify-managed-runtime-catalog.ts --provider antigravity --repair \
  --catalog /tmp/managed-runtime-candidate.json
node apps/server/scripts/qualify-antigravity-acp-catalog.ts \
  --catalog /tmp/managed-runtime-candidate.json
```

This proves discovery, current-host qualification, and merge behavior. It does
not replace the provider's complete hosted runner matrix, and it does not publish.
