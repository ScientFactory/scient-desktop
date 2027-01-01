# Scient desktop release runbook

This runbook describes release machinery. It does not authorize a release.
Observed source, promoted source, packaged artifacts, signed artifacts,
published artifacts, installed updates, and accepted migration behavior are
separate states and must be reported separately.

For the automatic, isolated Beta lane and its updater checks, see
[Beta releases](./beta-releases.md). The workflow defaults to Stable, preserving
the stable scheduler and production gate.

## Authority and invariants

- `main` is the reviewed integration branch.
- `release/stable` contains an exact commit already present on `main`; promotion
  creates no commit and changes no tree.
- `.github/workflows/promote-release.yml` is the only normal promotion path.
- `.github/workflows/release.yml` is manual-only. Its Stable default is a build-only
  proof and creates no tag or release. Selecting Beta authorizes automatic
  publication without release notes or a second approval.
- `.github/workflows/scheduled-stable-candidate.yml` may dispatch those two
  guarded workflows at 04:00 Asia/Jerusalem, but it has no direct publication
  or branch-write authority. The existing promotion and production gates remain
  authoritative.
- Stable publication additionally requires the protected `production` environment and
  repository variable `SCIENT_DESKTOP_RELEASES_ENABLED=true`.
- Never publish from an arbitrary branch, an unreviewed commit, or a dirty local
  build.
- Release preflight requires the selected source SHA and the checked-out
  `release/stable` SHA to be identical, not merely tree-equivalent.
- Never rerun the full source test suite merely to reproduce evidence already
  green on the exact source SHA. Release jobs verify that exact CI provenance,
  then perform native build, signing, manifest, checksum, and distribution work.
- Desktop builds cache the Windows dependency store, compiled resource
  monitor and, on macOS, the pinned SyncTeX runtime. They omit
  unused Claude SDK platform executables and package only the target Windows
  `node-pty` architecture. These optimizations do not relax the exact-source CI,
  signing, assembly, or publication gates. The macOS runtime cache is keyed by the
  pinning scripts and the runner's toolchain, written only by `main`, and the
  packer verifies each receipt and every file before staging it.
- Jobs wait only for the inputs they use. Each macOS package builds its own native
  runtimes, so packaging holds two macOS runners, not four. Linux and Windows
  packages set up while their prerequisites build, then wait for their own
  target's. The remote server asset starts once every target's SyncTeX runtime
  and resource monitor exist, and fails if any is missing. The Windows payload
  verifier first generates the Windows server bytecode once the staged Windows
  app exists, then verifies once the Windows package exists. Each wait names the
  exact upload it found; the three Windows bytecode and verifier handoffs download
  that artifact by ID, while the SyncTeX and resource monitor downloads still
  select by name. GitHub's artifact reads agree only a moment after an upload is
  first listed, so a download begun at once can fail with `None of the provided
  artifact IDs were found` or `Not Found`. A wait therefore names an upload only
  once the REST download endpoint has served it twice, five seconds apart, and
  every download after a wait passes the job's token so it reads that same API.
  A failed API request during a wait is retried a few times before it fails the
  wait. An upload the endpoint still refuses two minutes after its first refusal,
  or after 30 polls, also fails it; each check is cut at 10 seconds.
  Assembly still requires every build job to succeed.
- `Compute on Intel Mac` runs Compute's checks on the exact commit, because pull requests
  mostly skip that computer. It starts with the builds and takes about as long as the
  Intel package. Publication waits for it; if it failed on a download, rerun the failed
  jobs.
- The macOS updater ZIP uses 7-Zip Deflate level 5 rather than electron-builder's
  default 7: about 2.5 times faster for under 1% more bytes. Its blockmap and
  updater manifests are generated from the archive as before.
- macOS packages run on matching host architectures: Intel uses `macos-26-intel`
  and Apple Silicon uses `macos-26`. Intel's prepared server bytecode is generated
  natively, without Rosetta, under the same cache-generation timeout and checks.
- Windows packaging runs on Ubuntu 24.04 with pinned `cargo-xwin` and `jsign`.
  Both Linux-hosted packaging targets install `libsecret-1-dev` and `pkg-config`:
  the desktop build task compiles the Linux browser helper on its host, including
  when the eventual installer target is Windows. ImageMagick stays Linux-target-only.
  The Windows 2025 prerequisite lane builds publication helpers from
  the same source commit and records their target architecture and checksums.
  The Linux packager verifies that receipt before staging the helpers outside
  ASAR, alongside SyncTeX and the resource monitor. Missing target prerequisites
  fail packaging; a cross-build is not native Windows acceptance.
  The unpacked artifact is transferred to Windows 2025 for native verification.
  Structural validation runs on every host; native probes require both the
  matching operating system and architecture.
- Packages ship prepared server bytecode: V8's compile cache for the server
  modules the backend loads first (the CLI entry and the server's declarative
  layers, a subset of startup), so the first launch after an install or update
  does not compile those from source. Only the packaged engine can generate it: macOS
  and Linux packages do so while packaging, and the Linux-hosted Windows packager
  logs `Skipping unexecutable target win32/x64` while staging the input below.
  That staging builds an unsigned `dir` app from the release bundles and hands it
  to the Windows verifier, which generates the bytecode with that app's own
  `Scient.exe` (`scripts/native-server-compile-cache.mjs generate`) and records
  the SHA-256 of each covered server module. The signed package reuses the same
  bundles (`--skip-build`); its afterPack hook installs the bytecode only for the
  same Electron version, platform, architecture and module bytes, and otherwise
  fails the build. The verifier then requires the packaged engine, loaded through
  the backend's own preload, to accept every prepared module (`check`), in the
  unpacked app and again after silently installing the release installer. Its
  last step reports that installer's SHA-256, and assembly fails unless the
  release's Windows installer has the same digest, so a package rerun whose
  installer bytes changed needs its verifier rerun too. Windows Packaging runs
  the same check on its installed slim app. Payload validation allows at most 64
  prepared-bytecode files.
  A user's machine benefits only when its engine's identity matches the
  manifest's, including V8's `cachedDataVersionTag`, which also reflects V8 flags
  and detected CPU features, and, on Windows, when the prepared files can be
  hard-linked into the user's cache (same volume). Otherwise, and for a missing,
  damaged or stale entry, the modules compile from their shipped source. A Windows
  backend never exits normally, so it flushes the compile cache after startup even
  when prepared bytecode was used; otherwise modules outside the prepared set
  would compile on every launch.
- On pull requests, CI selects Windows Packaging from the same immutable diff. Both installer
  tiers build the slim NSIS installer, whose build runs the release verifier's own check, run
  the packaged resource monitor, upload the installer, install it into a fresh folder, launch
  the app, require a usable workspace, exercise the installed app's terminal and Cursor
  helpers and check its server bytecode.
- The pull request tier skips the separate checks of the unpacked app: the release verifier,
  the terminal and Cursor helpers and the server bytecode. It does not test an upgrade, an
  existing install, shared or linked folders, uninstalling, installer times, a forced stop
  with a window open, or the update check.
- The full tier adds an upgrade from the checksum-pinned 0.6.21 installer, checks that the
  upgrade removes its WSL payload and protects the original folder, and exercises uninstall,
  shared folders and junctions. Pull requests take it for installer, updater, ACL, native
  helper, staging, qualification and release dependency changes, and when the diff cannot be
  read. Main pushes, nightly and manual runs always take it.
- Release verification exercises the full proof against the exact release installer before
  reporting its SHA-256 to assembly. The release still requires the
  [exact source to have passed on `main`](../internals/ci.md#which-main-commits-passed).
- Linux Packaging builds an unsigned x64 AppImage on Ubuntu for desktop,
  native, assembly, or dependency changes. Ordinary renderer/server source
  edits alone do not select it. Unknown diffs run qualification; failure,
  cancellation, or an unexplained skip blocks the required `Check`. It has no signing secrets or publication step.
  The job extracts the real AppImage, checks archived branding and external
  runtimes, verifies x64 executable ELF metadata and dynamic-library resolution
  (static helpers require no interpreter or needed libraries), executes
  SyncTeX, the packaged speech worker, and the resource-monitor protocol. It also
  verifies desktop survival/shutdown and archived-icon registration under
  isolated XDG state, Xvfb, and a private D-Bus session. Capture helper execution
  is checked without claiming live KDE/Hyprland compositor acceptance.
  A second AppImage from the same retained stage restores the four
  duplicate ASAR trees for a controlled compressed-size comparison; retained
  archive bytes and external resource bytes/modes must match. This measures
  the cleanup on identical inputs, not a download comparison between releases.
  The resource monitor and capture helpers reuse release.yml's caches by their
  sources, the receipt-verified SyncTeX input is cached by its staging script
  and runner image; a miss builds as before, and the packaged binaries are executed either way.
- Production Windows releases are slim: `release.yml` builds them with
  `--omit-wsl-runtime`, which leaves out `wsl-runtime.tar.gz`, the Linux sidecar
  natives and Linux Cursor helpers, and stamps `scientWslRuntimeOmitted: true`
  into `app.asar`'s `package.json`. A slim app reports WSL unavailable without
  probing `wsl.exe` or the registry, starts on Windows, and keeps saved WSL
  preferences until the user chooses Switch to Windows. The release verifier runs
  with `--omit-wsl-runtime`; without it the verifier requires the WSL archive.
  Pull requests and main pushes qualify only the slim installer.
  The full WSL package below is built and qualified only by CI's nightly
  `schedule` run and by manual runs (`workflow_dispatch` of CI or of Windows
  Packaging): a verified build, a fresh install with launch smoke, and the Linux
  payload check. A failure fails only that nightly or manual run, never a pull
  request. Shipping WSL again means
  dropping the flag, restoring the release workflow's WSL node-pty and Linux
  SyncTeX inputs, and qualifying the full package on every pull request again.
- The bundled WSL archive excludes Windows canvas, keyring, and Cursor platform
  packages; their Linux variants remain, and the Windows sidecar is separate.
  WSL installation restores execute permissions for Cursor's Linux `rg` and
  `cursorsandbox` helpers in the verified cache because Windows-created archives
  lose those permissions. Windows Packaging runs the same install script and
  executes that exact packaged archive on Linux without installing replacement
  dependencies, checking native loads, terminals, CLI,
  HTTP startup, and shutdown. The installer job generates production's install
  script for a fixed `/tmp` archive path and uploads it with the tarball, bound
  to its attempt and the tarball's SHA-256. The Linux verifier checks that
  binding and runs the script on the pinned Node with only its probe checked
  out and no workspace install. This qualifies the Linux payload; WSL distro and
  Windows/Linux interoperability acceptance remain separate platform checks.
- Windows loose-file validation retains an 80-file core budget. Pinned transcribe-cpp
  and Windows/WSL Cursor inventories are admitted separately only after their
  exact file sets pass validation; missing or extra component files fail even
  below the total cap. Foreign native targets fail independently of the budget.
  Dependency updates that change these inventories require reviewing the runtime
  loaders and updating the inventories and regression fixtures together.

The packaged speech probe installs a pinned catalog model in an isolated
profile and checks CPU fallback, inference and cancellation through the native worker.
Use `node scripts/qualify-packaged-speech.mjs <executable> <resources>` to
exercise a host-native unpacked artifact.

Release versions follow the current stable line. A version does not imply
proximity to `v1.0.0`; semantic versions permit any number of patch and minor
releases before the product earns the `1.0.0` contract.

## Runtime payload checks

The WSL tarball omits `*.map` at every depth, matching the existing desktop
ASAR and Windows server-sidecar source-map policy. Build output retains its
maps for debugging; archive filtering does not delete them or change map
generation. Packaged launchers do not enable source-map loading. Preserve the
corresponding source revision and build output when diagnosing bundled stacks.

Resource monitor, SyncTeX, `scient-file-publication`, the macOS native update
helper (`update-helper/scient-update-helper`), and the Windows versioned-release
updater tools (`windows-launcher/scient-win-launcher.exe` and arch-matched
`windows-launcher/7z.exe` with `7z.dll`) run from external Electron resources.
The T3 speech worker loads its native library from the unpacked server payload.
Overleaf volume probes use that same publication helper.
Their `apps/desktop/prod-resources` staging trees are excluded from `app.asar`
on every platform; Linux also excludes the KDE and Hyprland capture staging
trees. Keep individual exclusions: Linux registration reads
`apps/desktop/prod-resources/icon.png` from the archive, and other branding
files must remain available.

On macOS, `scripts/stage-mac-update-helper.ts` compiles `native/mac-update-helper/main.swift`
for `arm64`, `x64`, or `universal`, and `scripts/sign-macos.ts` signs and
verifies `Contents/Resources/update-helper/scient-update-helper` with hardened
runtime, the matching Apple team ID, and receipt SHA-256 verification before
notarization. On Windows, `scripts/stage-windows-update-tools.ts` builds
`native/windows-launcher` for the target architecture and stages the pinned
SHA-256 arch-matched `7z.exe` and `7z.dll` into `resources/windows-launcher/` (signed
automatically by `scripts/lib/windows-jsign.ts` and enforced by
`validateWindowsPackagedPayload`). The launcher gets the app's icon and name there,
because shortcuts, the installed apps list and `.scic` files show the launcher's.
The installer stages the app on the destination volume before switching
`$INSTDIR\Scient.exe` to launch `$INSTDIR\app-<version>\Scient.exe`
([design](../internals/scient-desktop-updates.md)). Allow space for both
versions during the update. It repairs 0.6.46 shortcuts before removing the
old flat and nested files. If an earlier update already broke Start Menu and
taskbar shortcuts, open the root executable or run the new installer over
the existing installation. No profile deletion or uninstall is needed.

### Native update qualification & rollout gates

`.github/workflows/desktop-update-qualification.yml` and
`scripts/qualify-desktop-update.mjs` qualify installed upgrades across
`upgrade-1..3`, `prepared-upgrade`, `large-profile-upgrade`,
`repeated-launch-coordination`, `stale-session-recovery`, `ordinary-quit`,
`automatic-quit`, `automatic-quit-reopen`, `checksum-recovery`, and
`preparation-recovery`, with a `summarize` job separating prepared vs cold
medians/p95 (>=20 samples required to claim p95) and requiring confirmed
visible `clickToAckMs <= 100ms` on prepared upgrades against
`QUALIFICATION_SLA_TARGETS` (baseline run `52485277206`: Apple Silicon 33–52s,
Intel Mac 65–122s, Windows 48–55s; prepared targets: <5s median / <10s p95
recent fast Mac, <10s / <20s ordinary Apple Silicon, <25s / <45s Intel Mac,
<10s / <20s ordinary Windows, <20s / <40s slower Windows, <100ms visible ack).

Background-inactivity quiet auto-installs (2 hours of Scient inactivity in the
background) default **OFF** (`enabled: false`, `rolloutPercent: 0`) on every
platform in `apps/desktop/src/scient/automaticUpdates/rollout.ts` until signed
native qualification proves quiet fast activation on that platform. Platforms
are enabled explicitly via `SCIENT_BACKGROUND_UPDATE_PLATFORMS` (with
`SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT` percentage rollout and immediate
`0%`/`none` kill switches) and require `preparedForRestart === true`.

The artifact builder inspects emitted ASAR contents and checks every staged
runtime file exists and is nonempty in external resources, including libraries,
provenance, and licenses. On POSIX targets it also checks that executable files
retain executable permission and requires the named runtime binaries to be
executable even if staging already lost their mode. Linux's archived
registration icon is required.
SyncTeX staging restores `0755` on the macOS/Linux executable after verifying
its target receipt, size, and checksum. This handles loose CI artifacts arriving
with mode `0644` without changing the downloaded source, licenses, receipt, or
Windows executable.
Windows validation separately inspects the actual WSL tar members and rejects
maps even when the archive digest is valid.

These are structural checks, not native acceptance. Payload changes still need
macOS voice/resource-monitor/SyncTeX acceptance, Windows/WSL startup, terminal,
provider, search and install/update checks, and Linux capture/runtime/registration
acceptance. Record compressed artifact sizes separately from raw file sizes;
repacking or compression models cannot establish installer download savings.
Keep differential updates enabled and qualify the normal update path.

## Production identity and data safety

Production artifacts use product name `Scient`, bundle/application ID
`com.scientfactory.scient`, protocol `scient://`, and the `Scient` artifact
prefix. Those values are the current supported installation identity.

The app intentionally continues to use its established `scient-next`
application data directory. That name is a compatibility value rather than
product branding; changing it requires a separate versioned data migration.
`Scient (Dev)` retains its separate identity, protocol, state, ports, and
lifecycle and is never a publication source.

## Release graph

### Scheduled candidate path

At 04:00 Asia/Jerusalem, the scheduled candidate workflow checks current
`main`. It does nothing when `main` is already the source of the Latest stable
release or another stable candidate is active or awaiting approval. Otherwise
it requires the exact current `main` commit to have [passed](../internals/ci.md#which-main-commits-passed), derives the next
patch version from the Latest stable tag (`v0.6.2` becomes `v0.6.3`), and
requires an approved What's New entry for that exact version.

After those checks, it invokes the normal exact-commit promotion and starts the
normal release workflow with `publish_release=true`, `allow_note_free=false`,
and the currently approved unsigned-Windows exception. The release workflow
builds, signs, assembles, and attests one immutable candidate, then stops at the
protected `production` environment. Only Yaacov is configured as its required
reviewer. Approval publishes those exact accepted bytes as the public Latest
release; rejection, cancellation, or no decision publishes nothing.

The schedule uses GitHub's named-time-zone support with `Asia/Jerusalem`, so it
remains at local 04:00 across daylight-saving changes. A manual invocation
defaults to a dry run that validates version, notes, and exact-main CI without
promoting a branch or starting release builds.

If a candidate is still awaiting a decision the following night, the scheduler
does not replace it. Approve, reject, or cancel that run first, then manually
rerun the scheduler or wait for the next 04:00 cycle. The scheduler fails closed
when current-main CI is missing, replaced by a newer push's or unsuccessful, the next release note is not
approved, the stable tag history is inconsistent, promotion fails, or a target
tag or release already exists.

### Manual Stable path

1. Select the exact current `main` SHA after it has passed CI, Documentation and upstream
   provenance on `main` ([rule](../internals/ci.md#which-main-commits-passed)).
   Promotion and release preflight each check it once. A run that fails after preflight does
   not stop that release, so look at main's CI again before approving production.
2. Manually run **Promote main to release/stable** with that full SHA. Promotion
   fails unless the SHA is current `origin/main`, has successful CI, and can
   fast-forward `release/stable`.
3. Manually run **Scient desktop release** from `release/stable` with the exact
   version and promoted SHA. For a real release candidate, select
   `publish_release=true`; this builds and assembles the candidate but does not
   publish it until the protected `production` job is separately approved. Use
   `publish_release=false` only for a non-publishing machinery rehearsal, not as
   the candidate for a later rebuilt publication. To try release-workflow changes
   before they reach `main`, push them to a `release-rehearsal/*` branch and run the
   workflow there with `rehearsal=true`: it signs, notarizes and assembles a
   `0.0.<run number>` Stable-shaped candidate from that commit, skips the exact-main
   CI and release-note checks, and never reaches the publication job. Keep `allow_note_free=false`
   unless Yaacov explicitly accepts a note-free release.
   For native restart qualification, complete one signed rehearsal first, then
   run a second rehearsal of the candidate with `upgrade_from_run` set to the
   first run's ID. Both versions must contain the restart-readiness protocol.
   On the first pre-merge run, leave `upgrade_linux_only=false` to qualify the
   full matrix inline through the existing release workflow. Once the new
   qualification workflow is on the default branch, `upgrade_linux_only=true`
   permits an initial Linux trial, followed by a manual dispatch with the same
   run IDs and `linux_only=false` for the mandatory full matrix.
   The second run calls `desktop-update-qualification.yml` after assembly;
   publication remains disabled. Each macOS arm64/x64, Windows x64 and Linux
   x64 target runs three installed upgrades, normal quit with automatic updates
   enabled and disabled, and a corrupt-download/retry upgrade on separate disposable runners.
   Use a source build with the automatic update preference. With it on, verify the
   installed target on disk and the restored workspace on a separate, manual launch.
   On macOS only, if the signed source remains installed after five minutes, require a
   matching `native-unconfirmed` Quit with an unspent ready record and no running app.
   One ordinary launch must then hand off, exit cleanly, install the signed target and
   reopen exactly one usable, settled workspace without another Quit or click. Check the
   restored workspace again on a separate launch. The receipt distinguishes `installedAt:
   next-launch` from `installedAt: quit`. A timeout or an install error is not a pass.
   With it off, verify that quitting leaves the source version in place.
   On each Mac architecture the second upgrade seeds the installed updater’s empty cache
   with the signed source ZIP and its sealed blockmap. Its loopback URL selects
   single-range requests. A full download or a reconstructed ZIP with a different
   SHA-512 fails the run. The other two upgrades start with empty caches and must
   each fetch the complete ZIP. Their JSON receipts include the target ZIP body
   bytes, ranges, loopback transfer time and SHA-512 before restart. To exercise a
   version skip, use an earlier rehearsal as `source_run_id` with the same `target_run_id`.
   Both rehearsals must build the same product code, including the packaging
   rules. Measuring a change in layout across shipped releases requires their
   actual ZIPs and blockmaps.
   The harness checks candidate hashes and source commits, uses a loopback
   managed feed and synthetic project, drives the real restart controls, and
   temporarily freezes autosave to type and confirm an actual unsaved file edit,
   then resumes the renderer's timers before consent so save RPCs can run normally.
   Packaged builds ignore Node's inspector switches (the `enableNodeCliInspectArguments`
   fuse is off in every build, rehearsals included), so the harness starts the installed
   app itself with `--remote-debugging-port=0` and drives its window over Chromium's
   DevTools protocol. Before attaching Playwright, it asks the endpoint for its main process
   over a bare DevTools connection that sends only `SystemInfo.getProcessInfo`, and accepts
   it only if that process is its own launch; otherwise it closes that connection and sends
   nothing else. It requires the endpoint to be written into the synthetic profile and
   records the restart interaction from DevTools screencast frames (the encoder is finished,
   or killed after its deadline, even when stopping the screencast hangs). Its own quits use DevTools'
   `Browser.close` and must show the app's `before-quit received` log and a normal exit
   status; a forced exit is only cleanup and fails the ordinary-quit check.
   The native relaunch passes no switches and is not attached to: its `launched`,
   `backend-ready`, `workspace-ready` and `workspace-settled` receipts (one launch and
   process, with `projectRestored`) mark it ready, and the last two must record that the
   restored project's own control (its chat-header breadcrumb, found by project id) and the
   chat composer were reachable (visible, enabled, outside any inert region and on top at
   their centre, not under an overlay) and the window was not locked for the restart, at
   readiness and again a second later. The
   harness then checks the edit on disk, the single updated main process (any instance of
   the app, from any AppImage mount, counts) and the old process's exit, captures that
   process's window through the operating system, quits it normally, and launches the
   installed target once more the same way to require the same reach for the restored
   project's control and the composer, an unlocked window and the target version. The disposable Linux runner permits
   unprivileged user namespaces so Chromium's sandbox can start under AppArmor.
   macOS additionally requires signature, Gatekeeper and stapling checks. Windows
   requires valid Authenticode signatures, except that the workflow passes
   `--windows-signature optional` until Trusted Signing has a certificate profile:
   an unsigned installer is then accepted (such a build pins no publisher, so its
   updates are not signature-checked, as for users today) and the receipt records
   `signatures: "unsigned"`; a damaged signature still fails. Scient accepts a
   managed feed only over HTTPS, so each job creates a certificate for this run,
   trusts it only on that disposable runner (macOS System keychain, Linux NSS
   database, Windows Root store), deletes its signing key, and serves the
   loopback feed with it. Every platform, Windows included, checks that an unsaved
   file edit typed before consent is on disk after the restart. The Windows jobs
   install directly under the system drive, whose new folders other users may
   change: the installer must protect the install folder (see
   [native publication](../internals/scient-overleaf-engine.md)) or the app cannot
   save there. The drive root is one they cannot replace; a runner's `D:\` root
   has an owner the app does not trust, so no install below it can save.
   The two rehearsals must build the same product code (only the harness and docs
   may differ), because the installed source runs consent, saving and handoff. The
   harness drops only the editor's 500 ms autosave timer while typing the edit, so
   the restart's save barrier is the only thing that can save it, and requires the
   saved file to be newer than the consent receipt. On macOS, once the consent save
   has written that edit while the app still prepares, it types a second edit that
   only the final save before shutdown can save. It requires the old app to
   exit, and the recovery cases accept only their injected fault (a checksum
   mismatch; Squirrel rejecting the damaged signature).
   macOS also rejects a synthetically damaged code signature after a valid
   download checksum, verifies that preparation did not shut down the app,
   then downloads the genuine target and completes a fresh consented restart.

   Retain the per-target `native-update-*` artifacts: the JSON receipt, the
   `before-restart`, `restarted-window` (operating-system capture) and
   `restored-workspace` screenshots, the recorded restart interaction, and the app
   output and desktop logs. Compare repeated
   `confirmToReadyMs`, `preparationAndSaveMs`, `shutdownMs`, `handoffToLaunchMs`
   and `launchToReadyMs` rather than treating process launch as usability.
   These receipts do not establish physical low-end-machine performance,
   interactive UAC behavior, WSL session restoration, or every interrupted
   installer recovery case; qualify those separately before making those claims.

4. Wait for assembly, then inspect the `scient-release-v<version>` artifact from
   that same pending workflow run. It contains macOS arm64/x64, Linux x64,
   Windows x64, updater manifests, the exact server tarball,
   `SHA256SUMS.txt`, and `scient-release-handoff.json`. Assembly fails unless
   every manifest-referenced payload exists and matches its declared size and
   SHA-512, every required architecture is present, and no unattested file is
   included. The Windows installer and both macOS updater ZIPs must ship a
   `.blockmap`, the map electron-updater uses for differential downloads, and
   every blockmap that ships, DMG maps included, must decode and have chunks
   that cover its payload exactly, each matching its BLAKE2b checksum. A missing,
   corrupt, or other build's map fails assembly. The AppImage embeds its map.
   Record the run ID, artifact ID, and artifact digest shown in its summary.
5. Resolve artifact, signing, installed-app, updater, migration, website, and
   rollback gates against that exact candidate. Reject the pending production
   deployment if any gate fails; fix the source and build a new candidate rather
   than approving or rebuilding the rejected bytes.
6. Only after explicit acceptance, approve the pending `production` deployment
   in the same workflow run. Publication fails closed if macOS is unsigned or
   the repository release gate is disabled. Windows is also required to be
   signed unless the operator explicitly set `allow_unsigned_windows=true` when
   creating the candidate; that exception is recorded in the workflow run's
   summary, not the release body, because the app shows the release body as
   release notes. Unsigned installers may trigger an Unknown Publisher or
   SmartScreen warning, which `docs/user/install.md` explains. The workflow
   rechecks public Windows publisher pins after approval; a candidate that passed
   assembly can still be refused if either channel has since shipped a signed app.
   A failed final check leaves a draft; keep it private and build and accept a
   signed replacement with a new release identity. The workflow
   publishes the already accepted assembled artifact, downloads the draft again,
   verifies every uploaded byte, and only then makes the release public and
   Latest. Existing tags or releases are never rebuilt, overwritten, or
   repurposed.
7. Verify the release, fresh downloads, signatures, updater manifests, an
   installed current-to-new update, a clean install, and rollback before
   describing the release as accepted. Automatic migration from the retired
   Synara-derived application is intentionally unsupported.

## Signing configuration

macOS publication requires secrets `CSC_LINK`, `CSC_KEY_PASSWORD`,
`APPLE_API_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. Scient Connect also
requires a Developer ID distribution provisioning profile for the explicit macOS
App ID `com.scientfactory.scient`, with Associated Domains enabled. An iOS,
development, or App Store profile cannot replace this profile.

Configure repository variable `SCIENT_APPLE_TEAM_ID` and repository secret
`SCIENT_MACOS_PROVISIONING_PROFILE_BASE64` (the base64-encoded, Apple-signed
profile). The Team ID must match the distribution certificate. Keep the profile
out of the source repository and logs. For example, pipe it directly into GitHub:

```sh
gh variable set SCIENT_APPLE_TEAM_ID --repo ScientFactory/scient-desktop --body '<Apple Team ID>'
base64 < /path/to/Scient.provisionprofile | gh secret set SCIENT_MACOS_PROVISIONING_PROFILE_BASE64 --repo ScientFactory/scient-desktop
```

Signed or publishing builds in both channels validate the profile's team, application identifier, macOS
platform, expiry, Developer ID distribution and Associated Domains authority
before packaging. The decoded profile stays in a private runner temporary file.
The passkey domain defaults to the Clerk Frontend API hostname from the configured
public key; repository variable `T3CODE_CLERK_PASSKEY_RP_DOMAINS` overrides it only
when required by the Clerk deployment. Clerk's Native API application and its
Apple App Site Association must authorize the same Team ID, application ID and
domains; see [Connect setup](./02_connect-setup.md#desktop-passkeys).

Stable build-only rehearsals without complete macOS signing credentials remain
unsigned and do not require a provisioning profile. A build that has complete
signing credentials still signs and therefore requires the profile, even when
publication is off. Beta always publishes and always requires it.

Retrying a failed job uses the workflow revision of its original run. A correction
to profile secrets can reuse failed macOS jobs, but a workflow-wiring correction
requires a new qualified workflow revision and release run. Never mix artifacts
from different release candidates to avoid that requirement.

Normal Windows publication requires Azure Trusted Signing secrets
`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`,
`AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`,
`AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and
`AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`.

Build-only proof may produce unsigned artifacts when credentials are absent.
It labels them unsigned and cannot publish them unless the explicit
`allow_unsigned_windows=true` publication exception is selected. Beta applies
the same owner-approved Windows exception automatically. That exception applies
only to Windows; macOS signing and notarization remain mandatory.

A signed Windows app pins its publisher: electron-updater installs a later update
only if its installer's signer CN matches the `publisherName` in the installed
`app-update.yml`. So the exception ends once a signed build ships:

- The native Windows verifier requires a signed installer's Authenticode status to
  be Valid, its signer CN to equal `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`, and the
  packaged `app-update.yml` to pin exactly that name. An unsigned build must pin none.
- Each release handoff records `windows: { signed, publisherName }`.
- Assembly checks the newest published Stable and Beta handoffs. After environment
  approval and draft-byte verification, publication reads them again just before
  making the release public and checks the Windows record in the exact downloaded,
  identity-verified candidate handoff. It never rebuilds the installer
  or substitutes a new signing attestation. Failed lookups, missing handoff assets
  and invalid signing records stop publication; only a successful Beta inventory
  with no published Beta means that channel pins nothing.
- Stable and Beta publication jobs share concurrency group
  `scient-desktop-stable-beta-publication`, covering the fresh pin check, draft
  staging, uploaded-byte verification and public promotion. Builds retain their
  separate channel concurrency, and `production`/`beta` protections still apply.
  Scheduled Stable candidates, manual releases and Stable releases promoted from
  accepted Beta source all use this same publication job.
- If either channel pins a publisher, the candidate must be signed by
  that publisher, whatever `allow_unsigned_windows` says: users switch between
  Stable and Beta, so a pin on one binds both. Handoffs from before this record
  pin nothing, so today's unsigned releases are unaffected until the first signed
  one ships. Changing the publisher later needs a planned transition, not a
  release that installed clients would reject.

The local publisher rehearsal runs the production signing helper against synthetic
candidate/public handoffs, including a publisher pin that appears before promotion.
It must withhold public promotion on either a changed upload or an incompatible pin;
the helper is not replaced with a successful stub.

Release jobs expose Apple credentials only to macOS packaging and Azure
credentials only to the Linux-hosted Windows packaging job. Publication additionally verifies the
final Windows Authenticode signature and the final macOS app signatures,
Gatekeeper assessment, and notarization ticket before the signing attestations
can authorize publication. Release-owned third-party actions and native build
tooling are pinned to reviewed revisions.
The retired inherited macOS-preview workflows do not provide a second signing
or publication path.

## Updater and remote-server distribution

Electron Builder derives the active GitHub repository from the release run.
Stable releases publish `latest*.yml` and their installers/blockmaps from
`ScientFactory/scient-desktop`.

Installed apps check the copies at `downloads.scientfactory.com`, which the
website's release mirror worker makes from those GitHub releases. Once a Stable
or Beta publication is verified, the publish job dispatches
[`sync-download-mirror.yml`](../../.github/workflows/sync-download-mirror.yml)
before any later step, so a failed hosted-app deploy cannot skip it. That
workflow runs outside the release lock: it calls the mirror's `POST /sync` for
the channel and waits, within one 20-minute deadline, until all three update
feeds offer the version, calling again a minute apart while they don't. It
needs the repository secrets `RELEASE_MIRROR_SYNC_URL` and
`RELEASE_MIRROR_SYNC_TOKEN` (the website README sets both). Without them, or if
it runs out of time, it only warns: the mirror's own run, every ten minutes,
publishes the release anyway. A failed dispatch warns without failing the
release. To publish an existing release to the feeds by hand, run the workflow
with its channel and tag.

Scient does not publish T3's npm package: upstream's npm launcher sources are
not carried, and the inherited `apps/server/scripts/cli.ts publish` command is
not called by any Scient workflow. Each release instead contains
`scient-server-<version>.tgz`. SSH launches and background-service updates use
that immutable GitHub asset at the exact desktop version. The tarball is built
from the same source SHA and includes native resource monitors from the matrix.
Its manifest shares the CLI bundler's runtime-external dependency boundary with
both desktop backends. Ordinary JavaScript and patched SDKs remain bundled;
only disk-loaded runtime roots and their npm shrinkwrapped closure are installed
on the remote host. The Electron-only FFF ASAR loader patch is unnecessary in
this plain filesystem package.

Desktop packages stage those same roots from `pnpm-lock.yaml`
(`scripts/lib/scient-stage-locked-dependencies.ts`). Every required peer of the staged
closure becomes a root at its locked version, because Electron Builder collects
only dependencies and optional dependencies. A stage that resolves any package
the lockfile does not pin fails the build. macOS arm64 and Linux x64 builds then
start the packaged server from the extracted archive before anything uploads,
so Linux packaging in PR CI catches a missing runtime package before merge.

Required CI qualification builds the real tarball on Linux, installs the same
bytes outside the workspace on Linux, macOS and Windows, probes native file
search, canvas, Cursor helpers and concurrent terminals, then verifies HTTP
startup and POSIX graceful shutdown (Windows process termination) using disposable state. The existing required
`Test` check fails if applicable remote qualification fails or is skipped.
Release packaging repeats the Linux tarball check after adding native assets,
before uploading the candidate.

## What's New ownership

The release gate dynamically loads the established Scient release-note catalog
and calls `validateScientReleaseNotesCatalog`; it does not define a second
schema. The exact version normally requires an approved entry, and the
publisher renders that same approved entry as the GitHub release body rather
than generating a noisy changelog from inherited T3 history.
`allow_note_free=true` is an explicit product decision for Stable, not a missing-work
fallback. Beta intentionally omits catalog notes and publishes automatically; see
[Beta releases](./beta-releases.md).

## Required Stable manual acceptance

The historical non-destructive old-app-to-new-app rehearsal is documented in
the [v0.6.0 migration rehearsal](./v060-migration-rehearsal.md). Current
releases require current-to-new update and clean-install evidence; they do not
authorize copying or deleting an old SQLite database.

When a release adds database migrations, acceptance must prove that a remote
update applies them and reconnects successfully. A failed trial must restore
its isolated pre-update database snapshot and restart the previous server. If
the installed launcher cannot support the target update protocol, verify that
it stops before restarting and that the documented manual update path succeeds.

- macOS Apple Silicon and Intel install, launch, sign, notarize, and update;
- Windows x64 install, SmartScreen/signature, launch, and update;
- Linux AppImage launch and update behavior;
- provider setup and a real Codex/Claude turn on every claimed platform;
- fresh-profile Python setup and execution from the packaged app, plus MATLAB
  helper setup and execution on each supported licensed target, following
  [packaged Compute acceptance](./compute-backend-qualification.md#packaged-application-acceptance);
- current installed app updates without relocating its data;
- retired-app data remains intact unless separately archived or deleted;
- website downloads target the new release and retain a rollback path.

No workflow run substitutes for these product acceptance gates.
