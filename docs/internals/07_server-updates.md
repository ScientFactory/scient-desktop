# Server updates

The [launcher](../../apps/server/src/serviceLauncher.ts) alone writes durable service state.
Remote updates replace the child only. Preflight exact staged versions against the running
launcher's advertised behavior. A unit file or protocol version cannot tell you whether
migration progress extends its trial deadline. Keep local `t3 update --yes` outside T3 available
without that deadline.

## Commit and rollback

- Persist pending intent before shutdown. Require space for a SQLite snapshot. A live clone needs
  WAL protection and validation against the stopped database. Fall back to an offline copy.
  Never overwrite a published snapshot on retry. Attachments are outside rollback.
- Report prepared only after migrations, dependency acquisition and binding. Gate work until
  durable launcher commit. An accepted RPC is pending. Match the update ID on reconnect.
  Desktop must return the prepare token before stopping its own backend.
- Stop failed trials before restoring. Never overwrite a file another reader holds.
  Restore under SQLite's exclusive lock or replace via a new file when readers remain.
  Retry disk exhaustion inside the launcher to avoid exhausting service restart limits.
  Retain the snapshot across restarts until the outcome is recorded.

## Interrupted work

Retire lost-process effects before admitting work. Continue from the durable outbox only after
activation. Bound consecutive crash recoveries. Never auto-resume archived, settled, snoozed,
user-stopped turns or those awaiting approval, a question response or a secret.

## Scient release authority

Scient release authority is `ScientFactory/scient-desktop`. Every eligible target is the immutable
`scient-server-<version>.tgz` asset attached to the matching Scient release; neither the updater nor
the operator may substitute T3's npm package or release channel. The package and executable keep the
internal name `t3` for host compatibility.

A target that requires database snapshots is blocked while the installed launcher is too old.
Upgrade the launcher once with the matching Scient release asset (replace the placeholder first):

```sh
SCIENT_SERVER_VERSION="<matching-release-version>"
SCIENT_SERVER_PACKAGE="https://github.com/ScientFactory/scient-desktop/releases/download/v${SCIENT_SERVER_VERSION}/scient-server-${SCIENT_SERVER_VERSION}.tgz"
npx --yes --allow-scripts=node-pty@1.1.0,msgpackr-extract@3.0.4 --package="$SCIENT_SERVER_PACKAGE" t3 service update
```

The command stops the unit, selects the new launcher and exact runtime, then restarts the service.
Later releases, including ones with migrations, can use the remote trial path.
