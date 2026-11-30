# Run a Scient server without the desktop app

This is an advanced deployment for a machine that should host a Scient
environment without the desktop app. The ordinary local workflow uses the
server bundled with Scient desktop and does not need this setup.

## No background service command

Current Scient builds do not include a `service` command, so they cannot
install, update, or remove a systemd unit or launch agent for you. Run the
server in a terminal session you keep open, such as one inside `tmux`, or under
a process manager you configure and maintain yourself. Servers started this way
cannot update themselves; see [Update Scient](./updating.md).

## Requirements and package authority

Use the server archive from the exact
[ScientFactory/scient-desktop release](https://github.com/ScientFactory/scient-desktop/releases)
you want to run. Each release publishes
`scient-server-<version>.tgz` from the same source as its desktop artifacts.
The target machine also needs a Node.js version accepted by that archive.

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

Use the same package command with `scient serve --help` for the complete
options. Archives from releases published before the `scient` command was added
provide the same server under its earlier executable name, `t3`, which current
archives keep so existing scripts continue to work.

To move to another release, stop the server, set `SCIENT_SERVER_VERSION` to the
new exact version, and start it again. Let active agent work and terminal
commands finish first.

## Machine load warnings

When the host is in trouble, the sidebar (or a pill at the bottom of the thread
list on mobile) says so: **Memory is slowing agents down** (this can happen before
memory runs out), **Almost out of disk space** (where Scient keeps its data and
worktrees), or **Machine overloaded** (work waiting for a CPU or for the disk).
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
