# Run Scient in the background

Run Scient as a background service for your user on Linux, macOS, or Windows so
the computer stays reachable from your other devices with no app or terminal
open. The ordinary local workflow uses the server bundled with the Scient
desktop app and does not need a service.

## Manage the service

Install the `scient` command first ([Use Scient from a terminal](./install.md#use-scient-from-a-terminal)),
then run these commands on the computer that should host the service:

| Task                                      | Command                    |
| ----------------------------------------- | -------------------------- |
| Set up access from other devices          | `scient up`                |
| Check how other devices reach it          | `scient status`            |
| Install and start (or repair)             | `scient service install`   |
| Check status and log path                 | `scient service status`    |
| Update to a newer Scient release          | `scient update`            |
| Switch to this `scient` command's release | `scient service update`    |
| Restart                                   | `scient service restart`   |
| Stop and remove from startup              | `scient service uninstall` |

- `scient up` asks which routes other devices may use, Scient Connect or your
  local network, then installs or updates the service. `scient connect` is the
  same as `scient up --connect`.
- Pairing codes are never written to logs; run `scient pair` or `scient up` on
  the host to connect a device.
- Pass `--base-dir` to manage the service of another Scient home. One user runs
  one Scient service, and it serves one Scient home (`~/.scient-next` by
  default). The commands refuse to move it to another home; uninstall it first.

## What the service runs

The service runs the exact Scient release of the `scient` command that
installed or last updated it. It downloads that release's
`scient-server-<version>.tgz` from the
[ScientFactory/scient-desktop releases](https://github.com/ScientFactory/scient-desktop/releases),
or from your organization's update mirror when a
[managed policy](./managed-policy.md#updates) sets one, and installs it with
`npm` into `runtime/versions` in the Scient home. `npm` (or `pnpm`) must be on
your `PATH` when you install or update the service.

The service runs that release with Node.js 22.16+, 23.11+ or 24.10+, never with
the desktop app itself, so it keeps working when the app moves or updates:

- With the desktop app's `scient` command, the service uses the first suitable
  `node` on your `PATH` (`node.exe` on Windows). Install Node.js first; without
  it, `scient service install` stops and says so, and `scient up` offers
  `scient serve` instead.
- With a `scient` command run by Node.js itself, such as the server archive
  below, the service uses that same Node.js.

Keep that Node.js where it is. If you remove or move it, run
`scient service update` again.

## Updates

Updating the desktop app does not update the service. Update it in one of these
ways:

- **Update server** in Scient on any device connected to it, described in
  [Background-service updates](./updating.md#background-service-updates).
- `scient update` on the host installs the newest Scient release on your update
  channel and switches the service to it. It asks before restarting the service
  (pass `--yes` in scripts). Pin a version with `scient update 1.2.3`, or go
  back with `--allow-downgrade`.
- `scient service update` switches the service to the release of the `scient`
  command you run, for example after the desktop app updated.

All three take the server from Scient's own release archive, never from a
package published on npm's registry.

## Use the desktop app on the same computer

The desktop app and a service that use the same Scient home share its data, and
only one server can use that data at a time:

- While the service runs, the desktop app reports that the data directory is
  unavailable. Stop the service with `scient service uninstall`, or turn off
  **Local environment** in **Settings → Environments** and connect to the
  service instead; see
  [Use the desktop app only for remote environments](./remote-access.md#use-the-desktop-app-only-for-remote-environments).
- While the desktop app runs, the service waits and starts once the app quits.

## Local network access

A new service listens on this computer only until Scient Connect is on. Then your signed-in
devices can also [connect directly](./remote-access.md#direct-connections-on-your-own-network)
over your local network or Tailscale; add `T3CODE_HOST=127.0.0.1` to `service.env` to stop that.
On a Linux virtual machine, only the Tailscale address opens by itself, because its other
network can belong to a hosting provider. If the machine is on your own network, run
`scient up --lan`.

To pair devices over the network without Scient Connect, run `scient up --lan` (it sets
`T3CODE_LAN=true` in `service.env`) to listen on your LAN and Tailscale
addresses for direct connections, or `scient up --no-lan` to turn it off again.
Anyone on that network can reach the port; a pairing code is the only lock.
`T3CODE_HOST` overrides `T3CODE_LAN`.

## Configure the service environment

Add `KEY=VALUE` lines to `service.env` in your Scient home
(`~/.scient-next/service.env` by default). Values are literal (quote spaces or
`#`; there is no shell expansion), and installs and updates keep them.

```dotenv
T3CODE_PORT=3773
T3CODE_HOST=127.0.0.1
```

- `PATH`, `T3CODE_HOME`, `SCIENT_NEXT_HOME`, `T3_BOOT_SERVICE_UNIT`, and
  `T3_SERVICE_LAUNCHER_CONTEXT` cannot be set here.
- Run `scient service restart` after editing it, and `chmod 600` the file if it
  holds secrets.

## Platform support

- **Linux**: a systemd user service, `scient.service`. Lingering must be
  enabled so Scient starts at boot and keeps running after you log out.
- **macOS**: a launch agent, `com.scientfactory.scient.service`
  (`~/Library/LaunchAgents/com.scientfactory.scient.service.plist`). It starts
  when you log in and stops when you log out, so keep the Mac logged in and
  awake for unattended access. If agents cannot read Desktop, Documents, or
  Downloads, give Full Disk Access to the program named in that file.
- **Windows**: a Task Scheduler task, `scient-<domain>-<user>`, that runs
  without a window while you are signed in and restarts after it exits. Lock
  the screen instead of signing out for unattended access.

Signing out of Scient Connect does not stop or remove the service.

## Keep the server responsive under memory pressure (Linux)

On Linux, agents run at lower priority than the server, but heavy memory use
can still wake the out-of-memory killer. Run this as your normal user:

```sh
scient service protect
```

It shows the system changes, asks for confirmation and `sudo`, and can protect
Tailscale and SSH too. Run `scient service restart` for the out-of-memory
protection to take effect, or `scient service protect --undo` to remove it.

## Troubleshooting

Run `scient service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"`, then retry as your normal user. Never run Scient as root.               |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and that `systemd-logind` runs.                               |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to check systemd user support.                                        |
| `service-disabled` / `service-stopped` | Check the log (on Linux, also `systemctl --user status scient.service`), then run the repair command the status shows. |
| `restart-pending`                      | Run the command the status shows to switch to the newly installed version.                                             |

To remove the service, run `scient service uninstall`. Your projects, threads,
and `service.env` are kept. The downloaded releases stay in
`runtime/versions` in the Scient home; delete that folder to reclaim the space.

For Scient Connect problems, see
[Scient Connect troubleshooting](./scient-connect-troubleshooting.md).

## Run a server by hand

To run a server without the service, for example in `tmux` or under a process
manager you maintain, use the server archive from the exact
[ScientFactory/scient-desktop release](https://github.com/ScientFactory/scient-desktop/releases)
you want to run. Each release publishes `scient-server-<version>.tgz` from the
same source as its desktop artifacts. The machine also needs a Node.js version
accepted by that archive.

Scient publishes its server only as this release archive, not as an npm
package. Never substitute a package name for the release URL below.

Set the exact Scient release once in the current shell, replacing the quoted
placeholder, then start the server:

```sh
SCIENT_SERVER_VERSION="<version>"
SCIENT_SERVER_PACKAGE="https://github.com/ScientFactory/scient-desktop/releases/download/v${SCIENT_SERVER_VERSION}/scient-server-${SCIENT_SERVER_VERSION}.tgz"

npx --yes \
  --allow-scripts=node-pty@1.1.0,msgpackr-extract@3.0.4 \
  --package="$SCIENT_SERVER_PACKAGE" \
  scient serve
```

The same package command also runs `scient service install` and `scient up` on a
machine without the desktop app. Use it with `scient serve --help` for the
complete options. Archives from releases published before the `scient` command
was added provide the same server under its earlier executable name, `t3`, which
current archives keep so existing scripts continue to work.

A server you start by hand does not update itself. To move to another release,
stop it, set `SCIENT_SERVER_VERSION` to the new exact version, and start it
again. Let active agent work and terminal commands finish first.

## Machine load warnings

When the host is in trouble, the sidebar (or a pill at the bottom of the thread
list on mobile) says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where Scient keeps its data and
worktrees), **Machine overloaded** (work waiting for a CPU), or **Disk I/O waits**
(some tasks are waiting for disk reads or writes).
A machine that is merely busy shows nothing. With several machines in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the machine for the
rest. Their threads also show a warning icon in the thread list.

You can hide the notice until the problem clears, for an hour, or until tomorrow
(on mobile, swipe the pill away to hide it until the problem clears). Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that machine for a while. The thread warning icons
stay. A machine running an older Scient can't tell when a problem clears, so there only the timed choices are
offered and a swipe hides the pill for an hour.

## Connection and removal boundaries

Starting a server does not publish it to the internet, create a Scient cloud
account, or authorize another client. Configure the intended SSH, direct, or
private-network access separately; see [Remote environments](./remote-access.md).

Revoking a client credential or disconnecting a remote environment does not
stop the server. Stopping the server does not delete its project files or
silently erase the server state directory.

Keep diagnostic messages when reporting failures, but never share pairing
credentials or the secrets directory.

## Reclaim database space

Scient removes internal history older than a day on its own while it runs;
your conversations are kept. A database created before this shrank automatically
still holds the freed space on disk until a one-time offline repair returns it
and turns on automatic shrinking. **Settings → Maintenance** suggests the repair
when at least 1 GiB can be reclaimed and shows the exact command for that
environment. Copy and run that command on the machine that hosts the
environment; it names the installation and data directory that reported the
space.

When the desktop app or the background service runs Scient on that machine,
select **Reclaim** in Settings on web or desktop. Scient checks for free disk
space, then stops, repairs the database, and starts again. It is offline while
the repair runs, and running agents stop. If the repair fails, Settings shows
why. In other cases, such as a server you started by hand, run the command
below on the machine that hosts the environment.

The command runs `doctor`. It reports the database size and the space it can
reclaim, then asks which repairs to run; `--fix` runs the recommended ones
without a prompt, and `--dry-run` only reports. An installed background service
for the same data directory is stopped for the repair and started again
afterwards, also when the repair fails. Quit the desktop app or a server you
started by hand first: the repair refuses to touch a database that is in use,
and names the server process that holds it when it can tell. While the repair
runs, a server started for the same data directory, for example by a desktop
app connecting over SSH, is refused until the repair ends.

The repair's time grows with the size of the whole database, not only the
space it reclaims, and can exceed an hour on a large database or a slow disk;
`scient doctor` shows each step as it runs. It rebuilds the database through a
temporary copy, so it needs free space of about twice the data still in use
(the database size minus the reclaimable space): once in the system temporary
directory (on Linux and macOS, `TMPDIR`, or `/var/tmp` when it is not set) and
once next to the database for its write-ahead log.

If you upgraded from an older version, its original database (`state.sqlite`)
is kept next to the current one. Scient still reads it to bring in older
conversations, so `scient doctor` does not delete it.
