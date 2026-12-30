# Scient Local Dev App

Status: Active maintainer runbook
Owner: ScientFactory
Last updated: 2026-10-18
Purpose: Defines the isolated worktree runtimes used to develop and review changes safely, and points to the standing stable review app.

## Contributor Quickstart

This guide belongs to the `scient-desktop` repository and travels with its
code. You do not need a maintainer's personal skill installation, profile, or
signing credentials to follow it. Use your own provider authentication when
testing agent turns.

Install the Node and package-manager versions declared in `package.json`; see
[development setup](./00_development.md#first-checkout). Before installing native
dependencies on Windows, read the [Windows prerequisites](./local-dev-app-windows.md#prerequisites).
From your existing clone, create a separate feature worktree (replace the
example branch and directory names):

```sh
git fetch origin main
git worktree add -b your-feature ../scient-desktop-your-feature origin/main
cd ../scient-desktop-your-feature
pnpm install --frozen-lockfile
```

Do not switch or reset a checkout that already owns a running app. The linked
worktree gives the dev runner an isolated `.scient-next` state directory and
its own port preferences. Check the actual resolved paths and ports in output.

- **macOS:** follow [Daily Commands](#daily-commands). The managed app runs in
  the background; ordinary feature review does not require installing or
  replacing the stable launcher.
- **Windows:** follow [Windows dev app](./local-dev-app-windows.md). Keep its
  PowerShell terminal open; background-service and clickable-launcher commands
  below are macOS-only.
- **Other hosts:** use the [development guide](./00_development.md), including
  native prerequisites. Do not assume macOS lifecycle support.

### Verify and hand off

Before reporting ready, record the worktree, branch, exact commit, dirty status,
state root, and selected ports. Confirm the desktop renderer loads (it can stay hidden on macOS), the backend
is ready, and the web origin and backend `/.well-known/t3/environment` endpoint
respond on the ports reported for this run. Check that the processes/listeners
belong to this candidate, not another app. A running window or status message
alone does not prove feature behavior or exclude orphan processes.

Keep the candidate running while the user reviews it. Stop with the owning
platform's procedure only when requested or review is finished; verify its
processes and listeners have exited without affecting other candidates. Report
startup, feature tests, and manual acceptance separately. Microphone access,
OAuth callbacks, and packaged-release behavior need their own checks.

## Testing without taking focus

Candidate starts and automatic restarts leave DevTools closed. On macOS,
`pnpm dev:app:start` loads the window out of sight. Select the candidate in
the Dock or use Command-Tab to show it. Opening the app yourself brings it
forward once. Later rebuilds stay quiet. On Windows and Linux, `pnpm dev:desktop` shows the
window without requesting focus. The window manager controls placement and
may still activate it, especially on Wayland.

For parallel tests, use one worktree per candidate. Give each a different
free `T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT` at launch. Connect automation
to that candidate's page and capture the page directly. Avoid activating
the app, using the system keyboard or capturing the whole desktop. For
web-only checks use a headless browser.

For tests of native focus, keyboard shortcuts or on-screen capture, start
with `SCIENT_DEV_FOREGROUND=1` in the launch environment. This restores
foreground startup and detached DevTools for that run. You can also open
DevTools from the View menu. The stable review app retains its usual behavior.

## Agent-Assisted Development

The optional shared [scient-dev-app skill](../../.scient/skills/scient-dev-app/SKILL.md)
guides lifecycle work; this runbook and its platform instructions remain the
source of truth for commands. Humans can follow the same guide without a skill.

In Scient, open the checkout as an initialized project. Project-owned skills
are discovered from `.scient/skills`; after discovery, `scient-dev-app` can be
selected automatically or explicitly as `$scient-dev-app`, subject to its
Settings policy. See [project skill discovery](../internals/scient-skills.md#project-owned-skills).
This does not install or replace anyone's personal skills.

Other agents need not support Scient's skill discovery. Ask them to read
`.scient/skills/scient-dev-app/SKILL.md` in this checkout explicitly, or use
their supported repository-skill mechanism. Do not assume that a skill hosted
on GitHub has been installed or activated in every agent tool.

Example request:

> Read `.scient/skills/scient-dev-app/SKILL.md`. Launch an isolated development
> app from this feature worktree, verify readiness, and leave it running for
> my review. Do not change other running candidates.

Use this skill for lifecycle operations, not as a claim of visual acceptance.
Browser/UI testing is a separate task; where the required tools are available,
the existing [test-t3-app skill](../../.agents/skills/test-t3-app/SKILL.md) covers
that workflow. Neither skill grants new tools, permissions, or release authority.

## Outcome And Boundary

The managed roles, services, clickable launchers, and signing instructions
below describe macOS. Windows shares the isolation and review principles but
uses the separate foreground procedure linked above.

There are two deliberately different local-development roles:

1. **Scient (Dev) Stable** is the one standing, clickable development app,
   switched to the branch, pull request or commit under review with
   `pnpm dev:app:review`. See [reviewing in Scient (Dev) Stable](./dev-app-review.md);
   it covers macOS and Windows.
2. **Scient (Dev)** is a disposable candidate runtime started from a separate
   feature worktree when a change needs to be reviewed. It never owns or
   silently replaces the stable launcher.

Both are live Electron development runtimes, not installed release snapshots.
The owning checkout runs the backend, renderer, and Electron shell together
with rebuild and reload behavior.

Both roles stay separate from the current Scient app and from future release
identity:

- stable launcher display name: `Scient (Dev) Stable`;
- candidate worktree display name: `Scient (Dev) · <worktree label>`, with the label also in the
  sidebar in the place of "Scient";
- development protocol: `scient-next-dev://`;
- worktree-specific macOS bundle identifier;
- worktree-specific ports;
- candidate state below `<worktree>/.scient-next/`; and
- stable state below `~/.scient-next/scient-dev-stable/`.

“Stable” here describes the local development role only. It is not a release
channel, signing status, production guarantee, or permission to publish.

Cloud, telemetry delivery, product background-service installation, product
updater polling, release signing, and publication remain disabled by the
candidate safety envelope. Switching the stable review app between references
is not a product updater. A working local dev app does not authorize release,
cutover, or user-data import.

## Stable Review App

`Scient (Dev) Stable` is installed once with `pnpm dev:app:stable install` and
then switched with `pnpm dev:app:review <#123 | branch | commit:<sha>>`. Its
lifecycle, state profiles and safety rules are in
[reviewing in Scient (Dev) Stable](./dev-app-review.md). The commands below are
for candidates; `--stable` on them is refused in favour of
`pnpm dev:app:stable <start|stop|status|logs>`.

## Daily Commands

Run from the checkout whose code must be tested:

```sh
pnpm dev:app:start
pnpm dev:app:logs
pnpm dev:app:status
pnpm dev:app:stop
```

`dev:app:start` first builds and signs the macOS app bundle in the calling
terminal when it needs it (the first launch, or after Electron, the icon or the
app identity changes), then asks the per-worktree macOS service to launch and
returns; compilation continues in the background. The initial cold build can
still take tens of seconds. Use status and logs instead of keeping an agent
shell or terminal open. `pnpm dev:app` remains available when a maintainer
explicitly wants the same lifecycle attached to the foreground terminal.

The candidate launcher supports native pnpm executables and JavaScript entry
points. Native binaries run directly; only JavaScript entries run through the
pinned Node executable.

Each checkout and role has its own deterministic service label, state root,
ports, app identity, and visible name. Different worktrees can therefore run
concurrently, while a second instance of the same worktree is refused.
`dev:app:logs` prints the last 200 background-launch lines. `dev:app:stop`
validates and stops only that checkout's recorded service, runner, Electron
app, and backend PIDs, waits for those processes to exit, and removes its launch
files. If any of them is still running after the forced stop, it fails with an
error and keeps the launch records instead of reporting success. Never stop
Electron, Node, pnpm, or ports by name or pattern.

The desktop renderer hot-reloads, but its local backend runs from the server
bundle built when the candidate starts. After changing `apps/server`, an HTTP
contract used by the server, or a workspace package bundled into the server,
stop and rerun that candidate before testing the change. Do not trust renderer
reload alone. Contract-derived features may explicitly report that the app and
server are out of sync, but logic-only server changes cannot always be detected
from the renderer.

Automatic desktop restarts wait for the new app and backend to register before
processing another rebuild. If the previous instance cannot be stopped, the
launcher refuses to start a replacement rather than overlapping two instances.

The lower-level command remains available when its managed lifecycle is not
needed:

```sh
pnpm dev:desktop
```

## Reviewing A Change In A Worktree

A single installed app can represent only the checkout embedded when it was
installed. It cannot automatically become an arbitrary pull request or
uncommitted branch.

For a candidate change:

1. identify the owning worktree, branch, exact head, and cleanliness;
2. read that worktree's `AGENTS.md` and install its locked dependencies;
3. run `pnpm dev:app:start` from that exact worktree;
4. report the worktree, head, state root, and resolved ports shown by
   `[dev-runner]`; and
5. inspect `pnpm dev:app:logs` when startup details are needed; and
6. stop it through `pnpm dev:app:stop` when inspection is complete.

The development backend prefers the publication helper staged beside its bundle
in `apps/server/dist/file-exchange/`, before cached builds in `native/file-exchange/`.
After changing the native helper protocol, stop and start the owning candidate to
rebuild both artifacts. A renderer reload does not update the backend or its helper.

Do not reinstall or replace the stable launcher for ordinary feature review. A
linked worktree automatically receives isolated `.scient-next` state and a
unique development bundle identifier. This prevents experimental migrations,
settings, sessions, and browser state from contaminating the stable baseline.

Concurrent candidates are supported by default. The stable role is identified
by its `Scient (Dev) Stable` name; each candidate shows a short worktree label.
Still confirm the worktree, state root, ports, and exact Git head before acting;
never infer code or data ownership from a window title alone.

### Scratch conversations in a dev candidate

The dev runner derives `SCIENT_DEV_SCRATCH_ROOT` from the resolved candidate state
root, overwriting any inherited value. Scratch files live under
`~/.scient-next/dev-scratch/<sha256 of candidate state root>/scratch`, outside the
checkout. Databases, settings, credentials, and Electron state keep their existing
worktree-local locations; this does not move or import a profile.

The desktop primary forwards this location only for development. WSL and production
launches scrub it, and the server accepts it only with a dev URL and the candidate
safety envelope. The selected scratch parent is still checked for Git inheritance;
detection failures hide the option. Advertisement and Scient workspace admission
use the same configured root, with each conversation scoped to its own direct
canonical subfolder. Stop/restart the owning candidate after changing this setup.

## macOS Identity And Microphone Access

The generated candidate app launches through macOS LaunchServices instead of
being spawned as an anonymous child of Node. When an Apple Development signing
identity is available, the launcher signs the generated Electron bundle with a
stable per-worktree bundle identity. That gives macOS a stable identity to
which microphone permission can be attached. Set
`SCIENT_DEV_CODESIGN_IDENTITY` only when a specific development certificate is
required. If no development identity exists, the launcher falls back to ad hoc
signing and warns that macOS may request microphone permission again after the
bundle changes.

The bundle is signed only in the foreground: by `dev:app:start` before it hands
off, or by `pnpm dev:app`. macOS can refuse the background service permission
to sign it (`Operation not permitted`), so the service never signs. If it finds
the bundle needs rebuilding, it stops before copying anything and
`dev:app:status` reports what to run. The signed bundle stays identical between
launches: its native Electron executable loads a static bootstrap inside the
bundle, while volatile environment values live in a private file beside it in
`apps/desktop/.electron-runtime/`. Each
bundle there has its own build record, so a production-mode smoke build in the
same checkout does not invalidate the dev app. A rebuild is staged beside the
bundle and replaces it only after signing succeeds.

Each bundle identity also has its own storage key in the login keychain,
`scient-next-dev-<worktree> Safe Storage`, which the app creates on its first
launch. macOS lets an app read an entry it created without asking, so a new
candidate does not ask for the login password. The key protects that
candidate's saved connections and browser sign-ins, so it stays in the keychain
when the app is uninstalled; remove it in Keychain Access once the worktree and
its state are gone. A candidate last built before this rule shared one key with
every other candidate: its first launch afterwards starts a fresh key, and
sign-ins it saved under the shared key have to be made again.

Grant microphone access to the visible `Scient (Dev) · <label>` entry in
System Settings when macOS asks. Reloading the renderer cannot repair an
incorrect app identity or permission grant; stop and start the exact candidate
after changing either one.

## One Identity For Every Dev App

Each developer can share one local identity across trusted worktrees. It has two
sources, and nothing a candidate changes goes back to either:

- **The installed app** supplies models, favorites, providers, preferences,
  browser profiles, keybindings, themes and personal skills.
- **The identity home** supplies Accounts & secrets, keys, connectors, the
  Overleaf token and website sign-ins. It is one dev app with its data in
  `~/.scient-next/dev-identity`.

File-based candidates read both sources at startup. Protected candidates read
them only on explicit sync and reuse their local state at launch. A home that
was never seeded from this installation supplies its own settings instead.

Each import replaces model and provider settings. Make lasting changes to
those settings in the installed app. Other preferences, profiles and personal
files follow the installed app until you edit or delete them in a candidate.
When you delete one in the installed app, the next import removes its unchanged
copy. On the first upgrade, an older candidate follows changes to personal
files that still match the identity home. It keeps files that differ.
Imports leave disabled agent access to accounts, the browser and devices
disabled. To enable it, use the candidate's own settings.

Imported themes and skills are independent files. The importer resolves links
in them, skips broken or recursive links and ignores Python caches and Finder
metadata. A skill linked only in the candidate to its own source stays linked.

Set it up once, from an up-to-date checkout:

```sh
pnpm dev:identity setup     # options: --checkout <folder>/scient-desktop-identity, --ref <commit>
pnpm dev:identity seed      # optional, once: copy from the installed Scient app
cd ~/scient-desktop-identity && pnpm install && pnpm dev:app:start
```

- `setup` creates a detached worktree at `origin/main` (`--ref` picks another commit
  that has `scripts/dev-identity.mjs`), named so the app shows as
  `Scient (Dev) · identity`. Its `.scient-next` is a link to
  `~/.scient-next/dev-identity`, so removing or recreating that checkout keeps
  the home. Use [the update and rollback commands](#maintain-the-identity-home)
  to change its code. Running `setup` again keeps the existing checkout at its
  current commit.
  Only that registered checkout may run on the home: any other checkout whose
  app data, or the state folder inside it, leads into the home is refused by
  `pnpm dev:app:*` before it touches anything, and by `pnpm dev:desktop` and
  `pnpm dev:server`. Started during a seed, any of them exits and asks you to
  start it again when the seed finishes; one that finds a stopped seed finishes
  it first. A seed refuses to start while a home runner lives or any process
  still has the home's databases open. `setup` will not move the home to
  another checkout while the home app runs, and never gives the home a new key
  over records its old key sealed.
- Run `seed` only from a checkout you trust. For an installed Keychain vault,
  Scient Development Import asks you to confirm the transfer with macOS
  (Touch ID or the Mac login). If Keychain asks about this helper, choose
  **Allow** for this import. The helper re-encrypts a snapshot without giving
  Node the installed master key. Cancelling leaves the previous home intact.
  The command skips website sessions that would require a Safe Storage
  prompt. Sign in again inside the app for any missing sessions.
- Refresh the home when a password, key or connector changed in the installed app.
  At startup a file-based candidate compares record names, dates and connector
  settings without opening installed secrets. It logs changes in
  `pnpm dev:app:logs` and sends one macOS notification per change per candidate.
  Removal notices for connectors start after a seed or refresh with this version.
  A new model or provider whose key is missing waits for the refresh.
  `pnpm dev:identity refresh` shows the last import date and
  installed provider and profile counts without opening Keychain.
  Stop the identity app in its registered checkout, run
  `pnpm dev:identity refresh --apply`, then restart the home and candidates.
  The installed app is read only. Each developer uses their own Mac account.
- Refresh replaces the shared providers, model and agent configuration,
  connectors and matching saved secrets. Preferences and browser profile
  details follow the source while unchanged. Local edits and existing website
  sessions stay. A copy made before preference tracking keeps existing values.
  To take the installed values even for edited settings, add
  `--replace-preferences` to the home refresh. To do the same in a candidate,
  use `SCIENT_DEV_IDENTITY=replace-preferences pnpm dev:app:start` for one
  launch. Both options overwrite matching local preferences. In a candidate that
  includes keybindings, themes and personal skills.
- For protected sync on macOS, update both checkouts to protocol 4. In a
  fresh candidate run `SCIENT_DEV_IDENTITY=off pnpm dev:app:start`. Open
  Accounts & secrets. If the vault uses a file or legacy key, choose **macOS Keychain →
  Manage → Use Scient Credentials**. You can do the same in the identity home.
  Each protected vault has a separate key. Older checkouts cannot open it.
  The identity home and its copies omit the standard Keychain move because
  identity sync cannot use that format.
- Stop the candidate with `pnpm dev:app:stop` there. From the registered
  identity checkout run `pnpm dev:identity trust /path/to/candidate`, then
  `pnpm dev:identity sync /path/to/candidate`. Check the destination in the
  Mac confirmation each time. The signed development tool uses a temporary
  transfer key over private pipes. Restart the candidate. Repeat only the
  stop, sync and start steps for later updates. After the first grant the
  launcher skips automatic copies for all candidates using this home.
- Run `pnpm dev:identity revoke /path/to/candidate` in the home to stop
  future syncs. Revocation preserves data already copied. Review existing
  sign-ins and connector access separately. Trust extends to anyone who can
  edit the checkout or run code as your Mac user. The registry prevents
  accidental copies and cannot contain malicious code running as you.
- File-based copies keep a key in each app's own `secrets/` folder. Use
  `SCIENT_DEV_IDENTITY=off pnpm dev:app:start` in a **fresh** checkout for
  signed-out testing. Turning off future imports leaves earlier copies in place.
- Website sign-ins travel as cookies. A site that keeps its sign-in in local
  storage asks again in a new dev app.
- Not copied: Scient account sign-in (dev builds carry no Clerk key), the
  Scient-managed Codex sign-in (it refreshes in place; Cursor's fixed key is
  copied), signing keys, cloud links, databases, threads, projects and the
  environment id. An MCP server, device host, cloud voice or usage-limit entry
  that needs a saved token stays out of candidates too, since its token does.
  A dev app keeps its own accounts key, saved secret-request
  answers, Accounts senders, per-thread profile choices, profile sharing and the
  browser profiles only it has. An account whose changed password still waits
  to be copied to a password store stays the dev app's, password included,
  until that copy is written. The home's records are re-encrypted under the dev
  app's key. If a key is missing, keep the original
  data intact and recover access before syncing. Connector folders
  inside the home are copied with the connector. Repeat starts compare file
  metadata and package listings to skip unchanged folders. A folder elsewhere
  is used in place and never deleted by a dev app.
- Website sign-ins are read and decrypted only in a private
  `dev-identity-staging` folder inside the receiving app's own data, removed
  when the copy ends and on the next start if a copy stopped.
- The home may keep running: its files are read as one snapshot, read again if
  it saves partway through. A seed that starts, finishes or stops in the home
  while a candidate reads it voids that copy, and a seed that stopped partway
  blocks copies until the home app or a new seed finishes it. A candidate
  changes nothing until every replacement file is ready; if the home never
  settles, the candidate starts with the identity it already had and says so.
  The copy records its steps before it publishes them, so a copy cut off partway
  is finished on the next start; if it cannot be finished, or a candidate's data
  folder links into the home or the installed app, the candidate does not start.
- Connector sign-ins (OAuth grants) never travel: a refresh token works for one
  app only, so a copy would sign the others out. `seed` copies each connector
  and the owner's own OAuth client, and leaves it needing a sign-in in the
  home. A candidate borrows each connector the home signed in: while the
  identity app runs, the candidate asks its server for a short-lived access
  token, and only the home refreshes. While it is closed, those connectors
  pause in the candidate and say so; they never ask for a sign-in there. A
  sign-in made in a candidate, on a connector the home has
  too, is that candidate's own and is kept across restarts (the home's
  connector list still replaces the candidate's). The first start of this version retires, in that app only, the
  grants older copies left (the home's included); nothing is revoked at the
  service, so the installed app stays signed in, and the home then needs one
  sign-in per connector. Older checkouts still copy grants until they update.
- `SCIENT_DEV_IDENTITY=off pnpm dev:app:start` starts a candidate with only its
  own accounts. `pnpm dev:identity status` shows the home.

### Maintain the identity home

Use a separate, up-to-date worktree of the same repository. Start with a preview.

```sh
git fetch origin main
pnpm dev:identity status
pnpm dev:identity check
pnpm dev:identity update
```

`status` shows the registered checkout, commits, identity protocols, database
migration, vault format, copy mode and last import from the installed app.
Run it in a candidate to see its last copy from this home. Pending database
writes can hide the migration number until the home stops.
`check` compares the home with the last fetched `origin/main`. The launcher
checks protocol compatibility after an import or a protected start. A newer
commit alone appears only in `check` and `status`. Neither command fetches or
updates code. If protocols differ, automatic copies pause and candidates
keep their existing accounts. Use matching versions for seed, refresh, trust
and protected sync.

1. In the registered home checkout, run `pnpm dev:app:stop`. Close any other
   home runners. Keep the checkout detached and preserve any tracked edits first.
2. In the separate worktree, run `pnpm dev:identity update --apply`. This
   verifies a private copy of `scient-next-dev` before advancing the checkout
   to the local `origin/main`. Allow space for a full copy and time for several
   reads of large attachments and profiles. The backup skips transient sockets
   and named pipes. An untracked runtime download can stay unless a tracked file would replace it.
3. In the home checkout, run `pnpm install --frozen-lockfile` and
   `pnpm dev:app:start`. Check the home and run `pnpm dev:identity status`
   again. Refresh accounts and change vault protection separately, after
   confirming the update works.

Starting newer code can migrate the database. To undo the latest update,
stop the home and run `pnpm dev:identity rollback` in the separate worktree.
Review the paths, then run `pnpm dev:identity rollback --apply` there.
Repeat step 3 with the restored checkout. If Git reports a file collision,
move the local file aside and retry. If rollback stops partway through, leave
the app stopped and resume with the same rollback command. A changed checkout, vault format
or switch to protected sync can prevent automatic rollback.

Treat `~/.scient-next/dev-identity/identity-backup-*` as private app data.
These folders can contain sign-ins and local keys. Keep them out of Git
and shared storage. Rollback keeps the newer state under `after-update`.
Older backups stay on disk. Rollback leaves sibling `worktrees/`, `workflows/`
and `caches/` folders in place. The restored database may lack records created
after the backup. Check those folders before removing anything that appears
unused. Keychain items, worktree grants, other apps and external files stay
in place. Rollback cannot undo remote account changes or renew an expired sign-in.

### Optional shared ChatGPT sign-in for Scient Agent

This is separate from the Codex provider and from connector sign-ins. On macOS,
each developer can sign in once to a dedicated Scient Agent auth broker:

```sh
broker="$HOME/.local/share/scient-dev-chatgpt"
(umask 077; mkdir -p "$broker")
SCIENT_AGENT_ROOT="$broker" scient-agent auth-broker login openai-codex
SCIENT_AGENT_ROOT="$broker" scient-agent auth-broker serve --bind "unix:$broker/broker.sock"
```

Use a Scient Agent build that lists `unix` in `authBrokerTransports` in
`scient-agent --runtime-info` for both the broker and the dev apps. Older
agents ignore the shared sign-in. The broker listens only at the private
socket. If updating an existing broker, stop the old process before changing
its bind address; keep its root and sign-in.

To opt in, create `share-with-dev-apps` in that directory with mode `0600`.
Restart the managed dev app. Its agent reads the bearer beside the socket; the
setup does not copy or link that file or the OAuth vault into app state. The
agent may cache short-lived access tokens locally, encrypted with the broker
bearer. This also applies to the managed Stable review app on a supporting ref.
Installed apps and headless servers do not opt in. An explicitly configured
broker takes precedence. For automatic sharing, only ChatGPT uses the shared
vault; other provider logins stay local to the app.

Every enabled dev app can use the account and its quota. Manage the account at
the broker; signing out of a shared account from a client affects other clients.
Remove `share-with-dev-apps` and restart the dev app to disable automatic
discovery. For a clean sign-in test, use fresh app state and
`SCIENT_DEV_IDENTITY=off`; disabling discovery does not clear a profile or
remove a broker the profile was explicitly configured to use.

If sharing is on but nothing answers at the socket, each candidate sends a
macOS notification once per outage and logs the problem at each start in
`pnpm dev:app:logs`.

## State And Project Safety

- Never point `SCIENT_NEXT_HOME`, `--home-dir`, or `--base-dir` at `.t3`, the
  current Scient application, or another worktree's state.
- The stable app keeps one state profile per reviewed reference under
  `~/.scient-next/scient-dev-stable/profiles/`
  ([state profiles](./dev-app-review.md#state-profiles)). Candidate worktrees
  always use their own isolated state roots.
- Do not copy data into a stable profile by hand.
- Use synthetic or deliberately created candidate state for tests. The owner's
  identity workflow above is the only exception for installed Scient data.
  Never copy live app state by hand or use live T3 data.
- A project folder may be opened by the dev app, but app sessions, settings,
  browser partitions, credentials, and databases remain in the owning dev
  state root. The identity workflow reads the installed preferences and the
  identity home without writing back to either during candidate startup.
- Provider CLI authentication remains external-provider state. Do not copy
  production credentials into the repository or dev state; the identity home's
  `seed` and `refresh` commands import the owner's installed-app accounts only
  on the owner's request.

## Status, Recovery, And Removal

If the launcher opens but the Electron app does not appear, inspect the
managed log with `pnpm dev:app:logs`. It identifies dependency, build, port,
and backend startup failures without guessing.

If the desktop app cannot launch (for example its bundle must be re-signed),
the runner stops and `dev:app:status` prints the recorded reason and the command
that fixes it.

If a shell, service, or app exits abnormally, `dev:app:status` validates the
recorded command and checkout before treating state as live. A later
`dev:app:start` or `dev:app:stop` removes stale service files and handles any
exactly identified app or backend process; it never performs a global cleanup.

To remove the clickable launcher owned by the current checkout:

```sh
pnpm dev:app:uninstall
```

The command refuses to remove an unrecognized app or one owned by another
checkout. Removing the launcher does not delete repository files or dev state.
Any later state deletion is a separate, explicitly confirmed operation.

## Test first-run provider setup on macOS

Run `pnpm dev:app:fresh` once in an unused candidate checkout with dependencies installed.
It refuses a populated state directory and the stable role. The candidate skips dev identity
import, uses a separate backend home and system-only search path, and holds off automatic
Scient Agent installation until you choose it. The external browser still uses your real
profiles. Claude uses the macOS account home to reach the login Keychain while its
`CLAUDE_CONFIG_DIR` stays inside the candidate. Provider websites and OS sign-in
services can remember accounts. Never reset the login Keychain for a test.

Use `pnpm dev:app:stop` and `pnpm dev:app:start` to resume that candidate. The fresh-user
marker keeps it isolated across starts. Use another unused checkout to repeat first launch.
