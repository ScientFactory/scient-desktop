# Update Scient

Scient keeps the desktop app and the server attached to each environment as
separate versioned runtimes. A local desktop environment is bundled with the
app, while an SSH or manually managed environment may run its own Scient server.

## Update the desktop app

Packaged Scient releases check their selected update track shortly after
startup, every hour while the app is open, and shortly after the computer wakes
from sleep. When a release is available, Scient
downloads it in the background; the update control stays quiet meanwhile, and
its tooltip shows the download. When Windows or Linux NetworkManager marks the
connection as metered, Scient waits for you to choose the update instead.

**Automatically install updates** is on by default in **Settings → About**.
When an update is ready and work can be saved, **Quit** starts the installation
and leaves Scient closed. Closing a window while Scient keeps running in
the background is different from choosing **Quit**.

On a Mac, Scient waits up to five seconds for macOS to prepare the update.
If preparation hasn’t finished by the time Scient closes, it can try again
when you next open the app. Scient can spend up to 45 seconds checking the
saved download, then give macOS up to two minutes to prepare it. You can quit
during this wait. Opening a file or link takes priority over restarting.

Scient can also restart automatically in two idle scenarios when **Automatically install updates** is enabled:

- After **30 minutes without activity on your computer**. Move the pointer or
  press a key during the 30-second notice to postpone it.
- On platforms where the progressive rollout is enabled, after **2 hours of
  continuous Scient inactivity in the background** (while you work in other
  apps, or while Scient is hidden, minimized, or running in the tray) once the
  update is pre-staged for fast activation. Scient rechecks before committing,
  aborts cleanly if you return to Scient beforehand, and relaunches quietly
  without stealing focus or popping hidden/minimized windows to the front. This
  background-inactivity restart rolls out progressively per platform after
  native qualification and starts off until enabled for your platform.

In both cases, Scient waits if it detects running or queued agent work, active
Compute or terminal commands, pending approvals/questions/prompts, an active
remote session or recent WhatsApp conversation, or if it cannot verify the
local server.

If Scient closes another way, for example when the computer shuts down or
Scient is force-quit, the next time it opens it installs the update it had
already downloaded before anything else starts, then reopens. Nothing is
running and no work is open at that moment. If Scient cannot confirm the
update within a few seconds, for example while offline, it opens as usual.
It tries this once for each update, and not when Scient was opened with a
file or link, which it opens first. Quitting while it installs leaves
Scient closed.

Turn the setting off to keep background downloads and choose when to install.
You can always restart manually:

1. When the download is ready, the update control shows **Update**. Its tooltip
   says **Restart and update to** that version.
2. Choose **Update**. A card opens next to the control with **Restart now**.
   Choose it to install that version. The card stays until you use it, close
   it, or choose **Update** again.

Where the update control sits depends on the sidebar's
[icon rail](thread-sidebar.md#icon-rail), which is on by default. With the rail,
**Update** takes the place of the Scient name at the top of the sidebar while an
update is ready, and its cards open below it; there is no check-for-updates
button there, so use **Settings** to check. Without the rail, the control sits at
the bottom of the sidebar and its cards open above it.

When an update has finished downloading and you return to Scient after at least
**1 hour away** — or on your next return once the update has been ready for
**24 hours** — Scient also surfaces a calm inline card (**A new version of
Scient is ready**) in the sidebar: below the **Update** control when the icon
rail is on, or above the footer row when it is off, pushing the thread list
without covering it. The card never appears while local agents, Compute, or
active editing would be interrupted. Choose **Restart to update** to install
that exact version, **Release notes** to read what changed, or dismiss the card
for 24 hours (shared across all Scient windows and restarts).

If a newer release appears before you restart, Scient downloads it in place of
the older one, and **Update** returns once it is ready. **Restart now**
installs only the version its card names: if a newer download replaced it,
Scient tells you instead of installing a different version.

If the background download fails, Scient tries again after 1, 5 and 15
minutes, then hourly and every 4 hours. The control shows **Retry** in the
meantime; choose it to download right away. When that download finishes, a
notice appears next to the control for about five seconds with **Restart
now**; afterwards the control shows **Update**.

In **Settings → About**, choose **Restart to update** to install the version
shown there. Scient restarts immediately without another confirmation.
The **Read more** link in the card opens that version's Scient release notes.
Reading them does not install the update. On Windows, Scient can stay closed
for a few minutes while the update installs, then reopens.

Without the icon rail, on a narrow sidebar, **Import conversation** and
**Usage** move into the three-dot **More sidebar actions** menu while the update
control or the update circle is showing. Widening the sidebar brings their
icons back into the footer row.

Choosing **Restart now** or **Restart to update** can interrupt running agent
turns and terminal commands, so let them finish first.
Threads, settings, and project files remain in their existing locations.

On macOS and Windows, Scient unpacks, natively verifies, and stages downloaded
updates in the background while throttling under battery power, thermal
pressure, high CPU/memory usage, active Compute, or low disk space. Background
staging is completely reversible: it never arms installation on quit, never
overrides **Automatically install updates: Off**, and lets a newer release
supersede an older staged one cleanly before you consent.

- **macOS**: When a pre-staged release is verified, choosing **Restart to
  update** or **Restart now** saves open workspaces and hands off to Scient's
  signed native update helper, which swaps the verified bundle atomically after
  Scient exits and relaunches the new version. If background staging was skipped
  or unavailable, Scient falls back cleanly to the standard native Squirrel
  preparation path while preserving both consent and final save barriers.
- **Windows**: Versioned installations launch through a stable top-level
  launcher (`Scient.exe`) pointing to `releases\app-<version>\`, allowing a
  verified staged update to activate via an atomic pointer switch instead of a
  multi-minute installer pass. Existing flat installations migrate seamlessly
  through the NSIS installer, and any lock, disk-space, permission, or
  verification issue falls back to the standard NSIS installer. The previous
  release is retained until the new version reports healthy; rollback never
  crosses an incompatible database migration.

On every platform, choosing **Restart now** or **Restart to update** immediately
shows an independent progress window that tracks truthful stages (**Saving your
work**, **Preparing update**, **Stopping services**, **Installing update**,
**Starting Scient**, **Restoring workspace**) across both the exiting and
relaunching apps until your workspace is usable again. If you click **Restart**
again, click the Dock/Taskbar icon, or open a file or link while an update is
installing, Scient focuses the progress window and queues the request for the
updated app instead of opening the old version or starting a duplicate launch.
An ordinary **Quit** installs silently and stays closed unless you explicitly
reopen Scient while the install is still running, in which case Scient shows
progress and reopens once finished. If an installation takes unusually long or
cannot complete, the progress window offers reassurance and recovery actions
(**Reopen Scient**, **Open logs**, **Quit**).

If preparation or a workspace save fails, Scient stays open, unlocks editing,
shows the reason beside the update control for a few seconds, and offers **Retry**.
Another window whose file or draft could not be saved says so itself.
A terminal native verification failure requires downloading
the archive again, then choosing **Restart now** again.
A preparation wait ends after five minutes; retrying waits for that same
authorized update rather than starting a competing native operation. On macOS,
native preparation arms installation on quit. Once preparation starts,
quitting can apply that update even if you postpone the restart or turn off
automatic installation afterwards. Changing tracks or replacing an already-authorized native update waits
until that operation ends or you restart Scient.

If an older Mac version did not reopen after an update, open Scient from
**Applications** and add it to the Dock again.

If the app restarts on its old version, Scient tells you the update did not
apply. It does not install that version again on its own, even when another
device asks. Use the update control on that machine to retry.

Choose **Stable** or **Beta** in **Settings → About → Update track**. Existing
Stable installations stay on Stable until you choose Beta. Beta offers previews
from a separate release feed. Before the first Beta is published, choosing Beta
simply reports no available update. Your choice is saved across restarts.

You can return to Stable at any time. If the installed Beta is ahead of Stable,
Scient waits for a stable version at least as new as that Beta; it never
installs an older version automatically. Stable and Beta use the same app and
saved data. Legacy Nightly preferences return to Stable and do not enroll you
in Beta.

Automatic update checks require an official packaged build and a configured
release feed. On Linux they additionally require running the AppImage. If the
updater is unavailable, download the current installer from the
[official Scient download page](https://scientfactory.com/download/).

## On your phone

Open **Settings → Environments** to update a connected computer or its
providers. In **Settings → Providers**, open an account and choose the
computer to update just that installation.

On iPhone or iPad, **Settings → About** can offer a newer App Store
release. You can also rate Scient there. For Android, download the latest
APK from [Scient for mobile](https://scientfactory.com/mobile/).

## Update other machines and providers

On mobile, use **Update all** in **Settings → Environments** or open one machine to update it.
In **Settings → Providers**, you can install a recommended version or copy its update command.
With no project selected, **Update all** updates eligible providers on your selected machines.
It skips machines you can only view and installations Scient can't update.

Updates for connected machines and providers have their own control: a small
light-blue circle with an up arrow, beside the update control. With the icon
rail, the circle sits in the rail above **Settings** instead, as a dashed ring
with a down arrow, and its card opens to the right. It covers servers and
desktop apps on connected machines, provider CLIs Scient can update in one step,
and Scient-managed provider runtimes. Updates Scient can't run itself are
listed in Settings instead. Hover, focus, or click the circle to open its card;
a click keeps the card open.

If Scient cannot check a machine, it retries and tells you which checks failed.
A server that has already refused a version skips that update.

Each row names the item, its machine when that is not this one, and the version
change. Choose **Update** on a row, or **Update all**. Neither restarts this
app, so they start right away. When a server update would stop threads running
on that machine, the card first shows how many, such as **Stops 2 running
threads**; choose **Update** again to go ahead. While a provider on a machine is
still updating, that machine's server shows **waiting** and **Update all** leaves
it for later; it offers **Update** again once the provider is done. While updates
run, the circle shows a spinning ring and each row shows a download percentage
or its current step. A Scient-managed runtime that waits for running turns shows
**waiting for idle** and switches on its own. A failure turns the circle red;
its row shows the reason and **Retry**, which updates a server again to the
version it tried while it is still eligible for it. Finished rows show **done**
until you next open the card, and the circle shows a brief check before it
disappears. Progress and result notifications appear as for updates started
elsewhere.

An SSH machine that Scient starts from this app's own package is not listed; it
moves to the new version the next time it connects after this app updates.

When this app's background download has failed and you choose **Retry**,
the update control includes everything else in one step: outdated providers
first, then servers that are behind, then this desktop app. Servers move to the
version this app is installing, or to your web app's version. A background
service stays on its current release channel, and a remote desktop app installs
the latest release from its own channel. If servers would stop running threads,
a small card next to the control says how many and waits for you to choose
**Update** or **Cancel**; otherwise the step starts straight away. Progress
appears in the circle. Once each server has started its own restart, this app
restarts right away if no agent on this computer is in the middle of a turn and
no Compute code is running. An agent waiting on you, on another thread, or
watching a pull request or a monitor counts as not working; an agent waiting on
work it started itself, such as a build or a subagent, counts as working.
Otherwise the update control shows **Update**, and you restart when you are
ready. A server that is still restarting finishes on its own.

## Keep a connected server in sync

If a connected environment uses a different server version, the sidebar's
update controls and **Settings → Environments** offer to update it.

**Settings → Maintenance → Continue threads after restarts** is on by default. Scient once
shipped it off; the first start of a version with the new default turns it on everywhere, including
where it was switched off. Switch it off again and that choice is kept.
When enabled, supported active threads can resume after an update, crash, or machine restart.
Scient must start again on that machine; this does not enable automatic startup. Threads without
saved provider resume state need a new message, and terminal commands may still be interrupted.
Changes apply to connected environments that support the setting. After an offline environment
reconnects, use **Apply to all** to reconcile a different value; older servers need updating first.
A thread that finished its turn to wait on a subagent, a background task, a Claude
monitor or `sleep` timer, or a command or other monitor the agent said it was waiting on is woken and told that this work
stopped. Other background shells and monitors, such as a dev server and its
watchdog, do not wake it; the thread learns about them with your next message.
A thread is not resumed while it waits for your approval, answer, or secret, or
while it is archived, snoozed, or settled. After three consecutive crash recoveries
of an unfinished turn, the thread waits for your next message, even when crashes
are more than five minutes apart. A completed turn or a planned shutdown resets
that limit.

The action depends on how that environment started:

| Action                     | Meaning                                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Update the desktop app** | Update Scient on the machine that owns the bundled local server.                                                  |
| **Update server**          | Prepare and trial an exact replacement for a supported background service, then reconnect only after it is ready. |
| **Copy update command**    | Copy the exact Scient release-asset command for a manually managed server and run it on that server machine.      |

For a server owned by a current Scient desktop app, **Update server** can close
and relaunch that desktop app on its machine. If installation fails, the app
stays open and reconnects to its existing server.

Run the copied update command exactly as Scient provides it. Changing its
package, version, or release URL can install a server that does not match the
desktop client.

## Background-service updates

A managed background service downloads its next compatible release in advance. It keeps running until you choose to restart it.

A supported background service prepares the target version before replacing
the active server. It reports one of these outcomes:

- **committed**: the target version is ready and becomes the normal runtime;
- **rolled back**: the trial failed before commit and the previous runtime and
  database snapshot were restored; or
- **failed**: the launcher could not safely complete the operation.

Keep Scient open while the server restarts. The update is complete only when
the replacement server reports ready, not merely when the initial update
request is accepted. A failure remains visible for review and retry.

| Action                     | What to do                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Update server**          | Keep the client open while it installs and reconnects. For a desktop-hosted server, this also closes and relaunches the desktop app on the host.                            |
| **Update the desktop app** | Update the desktop app on the machine running the server, then reopen it if needed.                                                                                         |
| **Copy update command**    | Run the command on the named host to update the detected global npm install, then restart the server with your usual options.                                               |
| **Copy relaunch command**  | Stop the command-line server on its host and relaunch with the copied command, keeping your usual subcommand and options. This does not update a globally installed server. |

A background service updates with `scient update` or `scient service update` on its host; see
[Run Scient in the background](./background-service.md#updates). A server you run by hand is
updated by restarting it from the newer release.

## Troubleshooting

1. Confirm that you are updating the machine named in the warning.
2. Let active work finish, then retry the offered action once.
3. For a manually managed server, copy the command again instead of reusing an
   older version or changing its release URL.
4. If a desktop update cannot be checked or downloaded, install the same or a
   newer official release manually; do not remove the existing data directory.

If an older background service might time out during a large database upgrade,
Scient refuses the update and keeps the service running. On the server machine,
open a terminal outside Scient. Stop the service and back up the named database
along with any matching `-wal` and `-shm` files. Run the command from the warning,
including `--base-dir`, to update that installation. The server is unavailable
until the upgrade finishes.

If you decline the restart for a background service installed by an older
release, the service can stay down after a crash or reboot until you run
`scient service restart`.

Only one server can use a Scient data directory at a time. If startup reports
that another server owns it, stop that server before retrying, or use a separate
data directory and pair with the running server.

### Update refused: old service launcher

An app update replaces the server, but the background service's launcher keeps running until the
service itself restarts. An old launcher can damage the database if an update has to be rolled back.
When Scient finds one, or cannot tell its version, it refuses the update and leaves everything
running.

If the message gives a `scient service restart` command, run it on the server machine, with its
`--base-dir` if one is shown. Wait for the server to reconnect, then update from the app again.
Nothing else is needed.

Otherwise, update by hand on the server machine. **This path makes no automatic backup**, so do not
skip step 4. The steps use Scient's default data folder, `~/.scient-next`
(`$HOME\.scient-next` in PowerShell). If your service uses another folder,
`scient service status` shows it; use that one instead.

1. In every desktop app connected to this server over SSH, disconnect it and keep it disconnected
   until you finish. Otherwise Scient can start a second server on the same database. Ordinary SSH
   terminals can stay open.
2. Stop the service, but keep it installed:
   - **Linux**: `systemctl --user stop scient.service`
   - **macOS**: `launchctl bootout gui/$(id -u)/com.scientfactory.scient.service`
   - **Windows**: in Task Scheduler, find the task `scient-<domain>-<user>`, **Disable** it, then
     **End** it.
   - A launcher you started in a terminal: press `Ctrl-C` there.
3. Check that it has fully stopped:
   - **Linux**: `systemctl --user status scient.service` shows it as inactive.
   - **macOS**: `launchctl print gui/$(id -u)/com.scientfactory.scient.service` says it could not
     find the service.
   - **Windows**: no Scient server process for this folder is left in Task Manager.
4. Copy the database together with its `-wal` and `-shm` files. Use a new folder name if
   `scient-backup` already exists.

   On Linux or macOS:

   ```sh
   mkdir -m 700 ~/scient-backup && cp ~/.scient-next/userdata/statev2.sqlite* ~/scient-backup/
   ```

   In PowerShell:

   ```powershell
   New-Item -ItemType Directory "$HOME\scient-backup" -ErrorAction Stop | Out-Null
   Copy-Item "$HOME\.scient-next\userdata\statev2.sqlite*" "$HOME\scient-backup\" -ErrorAction Stop
   ```

5. Open a new terminal outside Scient and run `scient update --yes --base-dir ~/.scient-next`. In
   PowerShell, use `"$HOME\.scient-next"`.
6. Run `scient service status --base-dir ~/.scient-next`. If the service is stopped, disabled or
   missing, run `scient service install --base-dir ~/.scient-next`. Once it is running, reconnect
   the desktop apps from step 1.

## If the desktop app does not start

If the desktop app's server keeps failing at startup, Scient shows a "Scient
could not start" window instead of the app. If a newer version is available,
choose **Update** to install it. If the window reports incompatible database
migrations, use the build that last wrote the database or install a compatible
update. Choose **Copy details** to include the error in a bug report.

## Registries and proxies

Each server checks providers installed with npm through its own npm, so the
checks use npm's configured registry, authentication, and proxy settings.
Providers installed with Homebrew or pnpm check through those tools. Configure
npm on the server's machine. If that registry cannot be reached, the release
shows as unavailable; Scient does not try the public registry instead. Machines
without npm check the public npm registry directly.

## Update providers

Automatic provider updates are off by default. To turn them on for an environment,
enable update checks and **Automatically update provider CLIs** in
**Settings → Providers → Advanced**. Scient waits until it has seen the same
compatible release as the latest for a day. It then installs the update when no
agent on the machine is working or waiting for approval. If the install fails,
Scient tries once more a day later.

The sidebar's update circle lists provider updates for every connected
environment beside its server updates. Servers requiring an exact Scient release
artifact are listed only when that artifact is available from Scient's release
repository. Disconnected environments, missing maintenance permissions, and
incompatible release channels are left out. In the desktop app, the circle
replaces the "update available" notices for providers; the web app keeps them.

After **Update all**, or a step that includes this app, one summary lists what
was updated and each failure. When this desktop app installs last, the summary
appears after it restarts. Threads on a server that can resume them after its
update are not counted as stopped. Continuation still requires that server's
supported capability and enabled setting; it does not revive stopped or settled
work. If a server would stop more threads when its restart is due than when you
chose **Update**, it waits in the circle instead.

**Settings → Providers** shows provider updates for the selected environment.
**Update all** updates every outdated provider on every connected environment
at once. Hover it to see which providers it will update. A provider is left out
when any of its enabled, outdated instances offers only a manual update command,
or when its instances use different update commands, such as two instances that
run different CLI installs. Update those by hand, or point every instance of the
provider at the same CLI. Scient-managed runtimes are also left out; they update
from their own actions or the sidebar circle.

After a successful provider CLI update, Scient refreshes model discovery for
every enabled instance of that provider using its own configuration. Connected
clients receive the refreshed catalogs automatically.

The provider update checks setting also controls whether Scient downloads model
catalog updates. With it off, new models may not appear until you turn it on
and refresh provider status.

Provider updates do not restart running chats. An existing session can keep
using the previous CLI until it ends. If discovery fails, check the provider
status and refresh it again.
