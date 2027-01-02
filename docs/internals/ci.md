# CI quality gates

> For maintainers. Using Scient? See [docs/user](../user/).

Branch protection requires both the product and documentation status contexts. Both workflows
therefore run on every pull request and every push to `main`; workflow-level path filters could
otherwise leave a required context permanently pending. The lightweight
[`documentation.yml`](../../.github/workflows/documentation.yml) workflow checks:

- whitespace errors in the change;
- formatting of changed Markdown files;
- existence of changed Markdown files' local link targets; and
- the local-link checker's own Node test suite.

External links and in-document anchors are outside this fast check. When no Markdown file changes,
the workflow still reports whitespace and checker-test results without inventing documentation
work. The full product suite also runs for documentation-only changes so every protected context
is present and the repository cannot merge around its own branch policy.

A pull request or merge group targeting `main` that changes only literal entries in
`apps/web/src/scient/releaseNotes/catalog.ts` runs **Release notes** in place of the workspace,
web and server test matrices and Windows and remote-server packaging. It tests the shipped catalog,
dialog and history in Chromium, and the release machinery. Lint, type checking and the desktop
build still run. A failed or missing focused check blocks the merge. A change to any other file,
an expression in the catalog, a change outside the array or an uncertain diff keeps normal CI.

The queue can land several entries together when the last one passes (HEADGREEN). Before using
the shortcut, CI verifies that the queue comparison base has already landed on `main`. An earlier
entry still in the queue therefore keeps the normal tests even if only the catalog changed on top
of it. A missing main ref also keeps normal CI. Other target branches, including `release/stable`,
retain their usual matrix checks.

The existing exact-content reuse rules apply. A focused receipt records no web or server shard
reports. Nightly runs, manual runs and main pushes without exact queue evidence run the full suite.

For every pull request, merge-queue candidate (`merge_group`), and push to `main`, [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) runs these quality
gates (a queue candidate or main push may reuse an exact earlier qualification, described below):

- **Check**: `knip:check` rejects unused files/dependencies repository-wide and unused exports in the enabled application/runtime workspaces. `brand:check` verifies Scient product identity on shipped code and `docs/user`; its reviewed exemptions live in `scripts/scient-brand-allowlist.json`, each with a reason, and an entry that no longer exempts anything fails the check. `vpr check` (format and lint, with the Effect rules, through `effect-tsgo vp check`; this repo sets `typeCheck: false` in its lint options),
  then `vpr typecheck` for the workspace type check. The same job
  builds the desktop pipeline (`vp run build:desktop`) and verifies the preload bundle exists,
  imports only modules that Electron's sandbox can load, and still exports callable expected APIs.
  The verifier first parses imports, then executes the trusted artifact with controlled bridge stubs.
- **Test**: `vp run --parallel --concurrency-limit 2 --no-bail ... test` across workspace packages
  except the server, web app, mobile, and monorepo root, dropping the dependency-ordering wait that only
  bought idle runner time. Two packages at once already fill a runner, as each starts a worker per
  core, and a failing package does not stop the others. Three runners share it: `Test` runs every
  package the others don't name, so a new package always runs; `Test 2` runs client-runtime, shared,
  then mobile's `test:runtime` and `test:compiler` tasks as steps of their own, and the client wire
  benchmark; and `Test 3` runs desktop, scripts,
  provider-runtime, the relay, SSH, Library sources, sheets and the OpenCode, Pi and Cursor
  providers, with desktop's Electron runtime, browser secret helper libraries and export smokes.
  They are balanced for a run that includes mobile's React Compiler check, described next. Identical
  work takes up to 1.5 times longer on a slow hosted runner, so compare several runs, or a step that
  did not change, before moving packages.
  Mobile's React Compiler check compiles every mobile source file. On pull requests and in the
  queue it runs only when `.github/scripts/mobile-compiler-ci-gate.mjs` finds a change to those
  files or the tools that compile them, or when that cannot be told. Nightly, manual and fresh main
  runs always run it. The 20-minute job ceiling is wider than upstream's 10 because Scient's suite is
  roughly three times larger on a runner with half the vCPUs.
- Locally, preview package selection and CI gates with `vp run test:affected --dry-run`.
  Package sweeps default to cached batches of four files with isolated workers. `--group-size 1`
  selects individual cache entries. Web and server require `--include-heavy` or `--all` even
  with caching. See [local test commands](./scripts.md#build-check-test) for opt-outs and package coverage.
- **Test Web**: seven shards of `vp run --filter @t3tools/web test --shard N/7`, each on its own
  runner, covering both unit tests and `*.browser.test.{ts,tsx}` in headless Chromium. This keeps
  the large web suite from competing with other workspace packages. The last shard first builds
  and boots the production web client and runs the editor timing budgets, on the runner's clean
  start, then clears what they cached and runs its tests whatever they found, so a failure names
  its own step and the shard's tests still report. Before the tests, each shard restores the browser
  dependencies Vite bundles, which otherwise delays its first test. Main saves them: the first
  web shard of a full run, or `Browser test dependencies` when a push changes their key. Vite
  compares its record of the installed lockfile and its configuration, and bundles them again when
  either differs. The Test step sets
  `SCIENT_BROWSER_LIFECYCLE_DIAGNOSTICS`, so the Playwright provider
  (`apps/web/src/testUtils/browserLifecycleDiagnostics.ts`) records page close/crash, navigation
  category, browser disconnect and browser-API socket open/close/error as fixed event names and
  per-process ordinals, never URLs, payloads or error messages. It marks the first close no
  shutdown or page replacement explains and keeps that window. Separately, the job's log names the
  step of a page that spends 90 s on it, or 180 s after finishing its file while no page moves on,
  and says whether the page still answers. A failed shard uploads the record, and a cancelled one
  tries to, as `browser-lifecycle-<shard>-attempt-<n>` for 14 days. A job cancelled at its time
  limit may keep only the log. The record is evidence for investigating a
  lost browser connection, not a qualification input, and does not change test results. Raw
  TCP close carries no WebSocket close code or reason.
- **Test Server**: six shards of `vp run --filter t3 test --shard N/6 --fileParallelism
  --maxWorkers=4`. The server config keeps `fileParallelism: false` for local runs; CI runs four
  files at a time, each in its own process, and spends no Electron download on these shards.
  The last shard first runs the compute session Python bridge tests and the server timing
  budgets the same way. Both suites split by the durations of recent main runs (see
  [Shard weights](#shard-weights)). Transcription tests use static Linux FFmpeg and ffprobe from
  the same ffmpeg-static release. Verify both compressed downloads against their pinned SHA-256
  values even on a cache hit. The cache key includes both digests, so changing either selects a new cache.
  Chromium is installed explicitly for the server browser integration tests. Exactly one shard writes the thread transfer budget
  report; a presence-gated upload keeps a single `thread-transfer-results` artifact, the exact name
  [`thread-transfer-report.yml`](../../.github/workflows/thread-transfer-report.yml) resolves when
  it posts the PR comment. Web and server shards also preserve their normal human-readable output
  while uploading native Vitest JSON results for 14 days. The reports expose exact discovered,
  passed, failed, and skipped tests for performance and failure investigations; report upload does
  not control the test command's result.
- **Checkouts**: GitHub takes about 20 s to prepare the repository's files for a job that has none.
  Lint, Build, Release notes, Release Smoke and the package, web and server tests therefore start
  from a cached `.git` with main's files and fetch only what differs. `Main files for checkouts`
  saves it on main pushes and nightly runs: at most every six hours, about 110 MB, the newest two
  kept. Plain Git builds it, because `actions/checkout` leaves its credential settings behind. Each
  job first reads the whole copy offline and accepts only the settings main writes; otherwise it
  deletes the copy and checks out from nothing. It then requires the tested commit and unmodified
  files. Server shards have no history; only a changed Compute recipe fetches it.
- **Dependency caches**: `.github/actions/setup-ci-deps` restores the pnpm store and lockfile
  verification record. Merge-queue runs never save them: a `gh-readonly-queue/...` ref's caches
  serve only reruns of that entry, and their ~1 GB stores would evict main's within the 10 GB limit.
  Lint writes the full Linux store on fresh CI runs. Jobs that need the whole workspace restore it
  (Build, Release notes and `Test`), as does packaging. Unpacking it takes about 45 s, so jobs whose tests
  load only part of the workspace install that part from the registry instead
  (`install-args` with `restore-pnpm-store: "false"`). A test that starts importing a package outside its
  job's filter fails with `Cannot find package`; add the package to the filter.
  Pull requests and queue runs never save the Windows Vite+ toolchain. A reused main push saves main's store in `Main dependency store`, which first looks up the
  exact store and verification record without downloading them and refreshes only when one is
  missing. The same job looks up the Windows resource monitor by Cargo inputs (including
  `build.rs`) and cross-compiles it on a miss for Windows qualification and release.
  Other Scient workflows install without a store: setup-vp's own `cache: true` saves a second whole
  store per lockfile, platform and pull request, evicts main's caches (Windows packaging then
  reinstalls its MSVC libraries, about three minutes), and restores no faster than a cold install.
  Only releases and T3's mobile and preview workflows still use it. Packaging's 700 MB speech probe
  cache is saved only from main for the same reason.
  `Test` and `Test 3` install build-essential only when the image's `cc` cannot build
  and run a pthread program (`.github/scripts/pthread-cc.sh`), then require that it can.
- **Rust**: `cargo fmt --check` and `cargo test --locked` for the native resource monitor, split
  out of Check and Test so neither lane pays a ~7-9s Rust toolchain install for checks that take
  under 3s.
- **Mobile Native Static Analysis**: `vp run lint:mobile` on macOS, wrapping
  `scripts/mobile-native-static-check.ts`. The Linux **Changes** job gates it:
  the macOS runner only boots when the diff touches `apps/mobile` Swift/Kotlin sources, the
  SwiftLint/detekt/ktlint configuration, the `Brewfile`, the check script, `scripts/package.json`,
  `pnpm-workspace.yaml`, a `@t3tools/scripts`/root dependency change in `pnpm-lock.yaml`, a
  `lint:mobile` or non-script change in root `package.json` (unrelated root script additions do not
  trigger it when diff bounds are readable), or `ci.yml`. Otherwise the job is skipped, which GitHub reports as
  success for the required check. Like the other change gates, it diffs the run's comparison base
  against the tested commit with Git on every event, not a PR's live file list. Renames are matched on both their
  old and new path. The gate fails open in every other case: if the base is missing, the
  changed-file list cannot be resolved, or the gate job itself fails, the lint runs. The macOS job installs only the dependency closure needed
  by `@t3tools/scripts`, does not restore or save the repository-wide dependency cache, and fails if
  SwiftLint, ktlint, or detekt is unavailable before invoking the canonical native checker directly.
  It deliberately avoids `vp run` because Vite+ resolves task configuration for unrelated workspace
  packages before starting a root script, which would reintroduce a whole-repository install.
- **Release Smoke**: exercises release-only workflow steps through `scripts/release-smoke.ts`, so
  release breakage surfaces on PRs rather than at tag time.
- **Overleaf Windows** (required) and **Overleaf macOS** (advisory): each platform file listed in
  `.github/scripts/overleaf-platform-tests.cjs` must run without skips. Files run three at a time,
  each in its own process, rather than the server configuration's one at a time. Neither job
  restores a dependency store: on these hosted runners restoring the whole-workspace store took
  longer than installing the server and desktop closures without one. Both jobs always run on every
  nightly run and every main push that cannot reuse, and on pull requests (plus merge-queue runs for
  required Overleaf Windows) only when the diff can reach what they test:
  `.github/scripts/overleaf-windows-ci-gate.mjs` (Overleaf, workspace, file-publication, Accounts,
  browser, Sources, Electron smokes, native helpers, contracts/shared, and scoped lockfile /
  `package.json`, `apps/server/vite.config.ts`) and `.github/scripts/overleaf-macos-ci-gate.mjs`
  (macOS Overleaf, workspace, file-publication, native helper, Electron smokes including
  `password-reveal-smoke.mjs`, `apps/desktop/src/window/`, and scoped lockfile / `package.json`,
  `apps/server/vite.config.ts`). For Overleaf macOS, its steps cannot fail Changes: unless a passing
  gate says `false`, the job runs. For Overleaf Windows, `Check` enforces that a skipped job has an
  explicit `windows_overleaf=false` from a successful Changes job or an exact queue reuse pass.
- **Packaging qualification (`windows_packaging`, `remote_server_packaging`, `linux_packaging`)**:
  gated independently by `.github/scripts/windows-packaging-ci-gate.mjs` (`windows_changed`,
  `remote_server_changed`, `linux_changed`). The remote tarball contains the server, the
  built web client, and the staged Compute and native helpers. Its gate follows workspace
  dependencies in both Git revisions, including build and optional dependencies. It also covers
  the packaging scripts, brand assets and license inputs used by the build. An unrelated mobile
  or desktop source change can skip the remote install jobs. A diff or dependency graph the gate
  cannot read runs qualification. Lockfile changes are checked against each lane's install
  closure, and root manifest changes against the scripts that lane runs.
  Windows qualification has two tiers. Both build, verify and install the slim installer, launch
  the app and require its workspace to become usable. The PR tier does all of it in one job,
  without looking for updates, because that downloads the published installer.
  The full tier installs in two more jobs: one launches the fresh install, updates it while a
  file is in use and checks the installer's times, the other upgrades 0.6.21 and installs into
  shared and linked folders. Both `need` the build job and take its upload by artifact ID, so
  rerunning a failed check keeps the build, and building again repeats every check.
  Nightly runs, and main pushes that cannot reuse a queue result, always take the full tier.
  Pull requests and queue runs take it when a changed path can reach the installer, its folder
  protection or its update (`windowsPackagingTier`). Web, contract, client runtime, orchestration
  and extension source reaches it only as bundled code and keeps the PR tier, as does a shared
  manifest that only gains `exports` entries.
  The PR tier builds its slim Windows NSIS installer with 7-Zip compression level 1.
  Full qualification and Windows release builds use the builder's default compression.
  The installer job reuses the update launcher that a main run built from the same sources and
  build script. Without one it installs the newest stable Rust and compiles it. Nightly and manual
  CI always compile it.
  On pull requests and in the queue, a Linux job builds the installer's web client, server and
  desktop bundles, as releases do, and a Windows job checks that they build there too. Both are
  required. The installer job takes the Linux copy if it arrives within a minute and otherwise builds the
  bundles itself, as it does on nightly and manual runs and on main pushes that cannot reuse a queue result.
- **Document Lab qualification** ([`.github/workflows/scient-document-lab-qualification.yml`](../../.github/workflows/scient-document-lab-qualification.yml)):
  runs a fast Linux `detect` job (`.github/scripts/document-lab-ci-gate.mjs`) before provisioning
  real LibreOffice on Linux, Windows, and Apple/Intel macOS. Provisioning takes the pinned archive
  from a cache keyed on its SHA-256, then [Scient's mirror](../operations/document-lab-office-mirror.md),
  then The Document Foundation's servers, and only main saves that cache. The gate skips PR runs when `pnpm-lock.yaml`
  changed only outside the `t3` + `@t3tools/scripts` closure. Weekly `schedule` and manual
  `workflow_dispatch` runs always execute every platform.

Inputs that several of these gates share, such as `vite.config.ts` and `vite.package.config.ts`, are
listed once in `.github/scripts/ci-gate-inputs.mjs`. Add a path there when it can change what every
gate using that list runs, and otherwise in the gate concerned. GitHub reads the Document Lab
workflow's `paths` before any script runs, so that list repeats its gate's inputs;
`scripts/ci-gate-soundness.test.ts` fails when the two differ.

Every change gate diffs the tested commit against one comparison base
(`.github/scripts/ci-comparison-base.cjs`): the group's base for a queue run, `main` before the
push for a push, and for a PR run the `main` its tested merge was made on, the merge's first
parent. A PR event's `base.sha` can lag that merge (about one PR run in ten), so it is used only
when the tested commit is not a merge of the PR head, and no receipt is then written.

A fully successful run records a qualification receipt: the exact content it tested (the
commit's tree) and the comparison base its change gates used, with its repository, workflow,
run and attempt. Queue runs and PR runs from this repository record one; fork PRs never do.
The receipt certifies all applicable lanes, including web browser tests and mobile static analysis.

- **Queue candidate.** A `merge_group` run reuses the PR's passing run only when that run
  tested the same content against the same base: nothing has landed on `main` since and nothing
  is queued ahead of it. The queue commit must merge exactly that PR head onto the group base,
  and the PR run's tested merge commit, which its workflow ran from, must have the same tree and
  parents, so every change gate gets the same input. A path-limited history read, Compute recipe
  sealing, would find each merge commit itself when both `main` and the PR changed the recipes;
  that case, like any other mismatch, runs normal CI.
- **Main push.** A push reuses queue qualification when every queue entry it lands qualified
  that exact commit from its first parent, back to the commit `main` held before the push. The
  queue lands up to `max_entries_to_merge` (6) entries in one push; a longer chain runs normal
  CI. A queue run that itself reused PR qualification counts as qualified. A push the queue
  never ran runs normal CI, and the nightly `schedule` run qualifies main's tip fresh on every
  computer.

Documentation and upstream provenance keep their event-specific checks. Required check names and
branch protections stay the same. When CI reuses a run, the summaries link to the source.
Small reporting jobs preserve the names required by `release/stable` because GitHub gives a
skipped matrix only one unexpanded name.

Before confirming reuse, CI validates and republishes each recorded suite's Vitest shard reports
under its own run attempt. It restores `thread-transfer-results` when the server suite ran.
A catalog-only run produces no transfer measurements. Native packaging artifacts remain on
the linked source run. Releases still build their own artifacts.

A source qualifies through its gates, not its overall result: the newest run of that head must
be in progress or completed with success or failure, and its latest attempt must hold exactly one
successful `Check` and one successful `Qualification receipt`. Advisory jobs (Overleaf macOS and
the main caches) may still be running or may have failed. A cancelled, timed-out or
unstarted run never qualifies, and an older run is never used behind a newer one of the same head.

Missing, expired, malformed or mismatched proof/reports, API failures, and restoration failures
run normal CI. A partially restored report is overwritten by the fresh test result on fallback.
Runs without a current receipt are ineligible. Reuse never chains through a push run, and an
unavailable or failed probe cannot suppress the normal suites.

[`.github/workflows/windows-tests.yml`](../../.github/workflows/windows-tests.yml) is a manual
Windows lane (`workflow_dispatch` only) on Scient's GitHub-hosted Windows 2025 runner family. The suite does not
pass on Windows yet, so it is not a required check; it exists so the work to get there can be
iterated against a real Windows box without one on hand. Dispatch it with `gh workflow run
windows-tests.yml --ref <branch>`, optionally with `-f package=<dir>` to run one workspace package
and `-f files="<paths>"` to run specific test files inside it. Once it is green, fold it into
`ci.yml`.

[`.github/workflows/scient-library-deep-tests.yml`](../../.github/workflows/scient-library-deep-tests.yml)
runs the long forms of the Library's rule tests, every seed of the Markdown editor's random edits
(`SCIENT_RANDOM_SWEEPS=full`; pull requests run a few) and the Sources eval's large import on main, on
a schedule or by hand, never on a pull request, and is not a required check. The Sources guide's
[Rules the stores keep](scient-sources.md#rules-the-stores-keep) says what it runs on which
computer and how a failure is reported.

[`promote-release.yml`](../../.github/workflows/promote-release.yml) manually fast-forwards
`release/stable` to an exact green `main` commit. The manual-only
[`release.yml`](../../.github/workflows/release.yml) then builds macOS (`arm64` and `x64`), Linux
(`x64`), Windows (`x64`), and the matching remote-server artifact from that exact commit. A
publishing candidate waits at the protected `production` environment after assembly so its exact
artifact can be accepted before publication. macOS publication requires signing and notarization;
Windows uses Azure Trusted Signing unless an unsigned installer is explicitly approved for that
candidate. Non-publishing rehearsals may be unsigned, but they never create or overwrite a tag or
release. Beta and stable publication both also wait for the Intel Mac's Compute checks, which pull
requests mostly skip.

Preflight shares pnpm's lockfile verification results with the desktop build jobs through a small
artifact. This avoids repeating dependency checks, especially on Windows, without transferring the
large registry metadata cache. pnpm checks the current lockfile and policy before it reuses a result.
If the artifact is unavailable, installation runs the checks again.

See the [Scient release runbook](../operations/scient-release.md) for the full release/signing setup checklist.

## Test growth

**Test growth** keeps Scient's suite from growing back after a cleanup. It fails a pull request that
exceeds either limit, counting only test files T3's tree does not have:

- **Cases:** 25 declared cases, net of removals, or 1.5 for every 100 lines of new code, up to 100.
- **Time:** 40 seconds of added web and server test time, all shards together: about 1% of what those
  suites take. A new file counts in full and a deleted one as time saved; moving or splitting a file
  costs nothing. An existing file counts only once it takes more than 2.5 times its recorded
  [weight](#shard-weights), because one unchanged file can vary that much between runs. So real
  growth below that in a slow file is missed until the weights are updated. A shard on a slow runner
  is scaled back to the weights.

A changed web or server test file that no report timed fails the job, and an exception does not cover
it. An existing file without a recorded weight is named in the summary and not charged.

Replayed on the 293 merges between December 6 and 23, 2026, 29 exceed the case limit. With the
timings of two later CI runs, 11 exceed the time limit in each, 10 of them in both, and 5 exceed only
that one. Those runs time each test file as it is today, so the time figures are estimates. Two pull
requests had made 44% of the growth.

Two jobs apply them: **Test growth (cases)** needs only Git and answers within a minute, and
**Test growth** reads the web and server shards' reports when they finish. To grant an
exception, write why the tests are worth keeping in the description as `Test growth: <reason>`, add
the `test-growth-ok` label, and rerun the failed jobs; the tests themselves do not run again. The
[testing rules](15_testing.md#scient-regression-coverage) say who may add the label. The merge queue
does not check again. Limits and arithmetic are in `.github/scripts/test-growth.mjs`.
The time job also warns, without failing, when a shard's files took at least 1.3 times what their
[weights](#shard-weights) predict, compared with the rest of the suite.

## Shard weights

Server and web shards use longest-file-first allocation with package-relative path tie breaking and
the lowest shard index on equal load. A file without a recorded weight is estimated from the cases
it declares. Web shards balance browser tests: unit files run beside them and end about a minute
earlier, so they count a quarter. Server timings include orchestration stories (`.story.ts`).
Weights schedule tests; they never select or exclude them. They are the
checked-in `apps/{server,web}/src/testUtils/shardWeights.json`, so every shard of a run derives the
same split with no job before the shards. Refresh them from main's newest timings (successful
reports only, medians over up to three runs per suite) after large test changes, or when Test growth
warns that they are out of date:

```sh
out="$(mktemp -d)/weights"
GITHUB_REPOSITORY=ScientFactory/scient-desktop node .github/scripts/ci-shard-weights.mjs "$out"
cp "$out/web.json" apps/web/src/testUtils/shardWeights.json
cp "$out/server.json" apps/server/src/testUtils/shardWeights.json
node .github/scripts/verify-ci-shards.mjs
```

A suite takes a main run only when the `ci.yml` that run ran, read at its commit, had today's
shard count for the suite, and the run has a successful report from every shard, using each shard's
latest attempt, and from no other shard. Reports that a reused run republished count once. A run from before a shard-count change is therefore not
used, even when only its lower-numbered shards passed; otherwise its file is not written and its `cp` fails, so the checked-in weights stay. The verifier loads the actual Vitest configurations, discovers every test
specification, and checks that the configured partitions cover each exactly once. Vitest's
`list --filesOnly --shard` does not apply the sequencer.

## Files that share a test process

Loading a test file's modules usually takes longer than its tests. Short unit files of web, server,
desktop, mobile, client-runtime, contracts and shared that leave nothing behind therefore share a
process (the `unit-pure` Vitest projects), listed in each workspace's `pureUnitFiles.json`.
`.github/scripts/shared-test-files.mjs` names the lists and has the rule: no module mocks, global
stubs, fake clocks or environment changes, no helper that registers hooks, no process started
without waiting for its end, and no real-system or long-running test.

A new file runs in its own process until the lists are rebuilt:

```sh
node .github/scripts/shared-test-files.mjs --write # or only some: --write packages/shared
node .github/scripts/verify-ci-shards.mjs
```

A `.github/scripts` test fails when a listed file stops qualifying; remove it from the list. When a
file passes alone but fails beside others, add it to `NEEDS_OWN_PROCESS` in that script with the
reason, then rebuild.

Each listed file also fails when it ends with the environment, the working directory, the console, a
global, or `Object`'s, `Array`'s, `String`'s or `Promise`'s prototype changed
(`packages/shared/src/testing/leavesNothingBehind.ts`). It cannot see state inside a module or an
object, so the rule above still matters. A library's change, such
as pdf.js filling in browser globals, is reported only for the first file in a process that loads
it, so other files that load the library may need their own process too.

Server files whose cases are all skipped on Linux also share processes in its Linux shards. They are
listed in `apps/server/src/testUtils/skippedOnLinux.json`, and other workflows or a person run them
by name. If a case starts running there it fails and says to take its file off the list.

Server tests that open a database get a private copy of one migrated once per test run
(`apps/server/src/testUtils/databaseImage.globalSetup.ts`). Editing a migration makes a new one.
Tests of the migrations themselves use `layerMemoryMigratedHere`, which runs them for real.

## Native Compute suites

The required `Check` gate includes applicable native Compute suites, selected by
`.github/scripts/compute-ci-gate.mjs`:

- Preview-scanner changes and the real-kernel integration test files run the Linux/macOS/Windows
  real-kernel matrix, without provisioning managed toolkits.
- Managed live-test files and the managed `pyproject.toml`/`uv.lock` fixtures run managed Python
  qualification, without the system-Python matrix.
- Shared runtime, process ownership, persistence and Compute contracts run both. `ManagedPython*.ts`
  is shared too: the existing-Python runtime imports it even when not provisioning an environment.
- Broad inputs (package manifests, workspace and root Vite configuration, server
  configuration and settings, `ci.yml`, workspace code and test infrastructure) run both suites on
  Linux only; the nightly run covers all four computers. Any `apps/server/vite.config.ts` edit
  runs both suites on Apple Silicon, Windows and Linux. `pnpm-lock.yaml` and root `package.json` diffs are scoped to
  the `t3` (plus root `.`) dependency closure and `test*`/`compute*` scripts (including `pre`/`post`
  hooks) via `.github/scripts/lockfile-impact.mjs`.
- Unit tests, which run in the ordinary lanes, and the server's RPC fixture
  `ComputeRpcServerTests.ts` run neither, as do unrelated UI and docs changes. Mixed changes take
  the union; uncertain diffs run everything.
- The Intel Mac runs only for changes to how Compute is installed or set up (`COMPUTE_SETUP` in the
  gate): managed Python, its recipes and toolkits, the R, Julia and bridge kernels, the shared
  download code, and the native jobs themselves. Other Compute changes run on Apple Silicon,
  Windows and Linux. The nightly run finds a problem only the Intel Mac has, and
  [`release.yml`](../../.github/workflows/release.yml) runs the Intel Mac on the exact commit beside
  the builds, so none is published without it.

Both suites stay enabled on every platform by default for reusable callers and manual dispatch,
which can also select either suite. The nightly run, and any main push that cannot reuse queue
qualification, runs both on all four computers.

Managed Python goes through every combination of the three optional toolkits, one change at a time,
and the all-on kernel must still work after the environment returns to base.

Mac runner slots are the scarcest (15 macOS jobs at a time, shared by every repository in the
organization), so a full run uses three of them. `Compute on Mac / macos-15` runs real R and
Julia, managed Python and real Python one after another; `Compute on Mac / macos-15-intel` runs
managed and real Python (3.10 and 3.12), and the Intel Mac's R and Julia keep their own job. Each
role runs the same steps as its own job
(`scripts/compute-ci-workflows.test.ts` compares them) and runs even after an earlier role
failed. R and Julia run the same way on every computer: one job each on Linux, Windows and the
Intel Mac, whose three proofs (plain Python, real files, R and Julia kernels) are roles too. [`compute-roles.mjs`](../../.github/scripts/compute-roles.mjs) starts each one clean: its
own temporary directory, its own R user library (a copy of the one setup made, which no role
writes), per-user package and kernel state (`~/.julia`, Jupyter and IPython folders, `pip --user`
sites, R's default user libraries) as setup left it, and a variable that marks the processes its
steps start. When it ends, the processes it owns are stopped and checked gone: those carrying its
mark, their children, and those orphaned while it ran that launchd did not start. What it added to
per-user directories and the checkout (the sealed recipe metadata) is removed. The real-kernel
role installs the bridge's packages into a disposable environment of its own; after each R and
Julia role the plain Python, and R's shared libraries, are compared with what setup left, package
by package and version by version, and an end that finds a change fails. R and Julia go first, so
their plain-Python proof sees a Python nothing was installed into. Tools a setup step
put on `PATH` stay there for later roles: GitHub cannot take a path back off. The job's last
step names each role that failed, and fails when an expected role did not run.

The separate [Scient upstream provenance workflow](../../.github/workflows/scient-upstream-provenance.yml) runs on pull requests, merge-queue candidates and pushes to `main`. It checks recorded literal upstream ancestry and runs the Scient seam check across all manifests. For a pull request, the seam check reads GitHub's merge of the pull request into its base, so commits that reached main after the branch left it are not counted as its changes. Event-specific base/head references and queue-merge allowances stay in that workflow. The advisory divergence inventory cannot replace those checks or live behavior tests.

Merge-queue candidates and their pushes to `main` may contain several PRs. The provenance
guard admits only the contiguous two-parent integration chain from the event head back to
its exact base. It still checks merges inside every PR history for official upstream,
previously owned ancestry, or an exact recorded historical exception. A broken chain or an
octopus integration merge fails qualification.
