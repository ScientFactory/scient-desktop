# OpenCode

Scient uses the OpenCode setup on the connected environment. With a remote environment, its
OpenCode login and configuration apply, not the setup on your desktop or phone.

Scient requires OpenCode 1.14.19 or newer. It checks the server version before it loads models or
starts work. If the check fails, update OpenCode or fix the server URL and password, then refresh
the provider status. Reconnecting the client also runs the check again.

## OpenCode 2

Scient supports OpenCode 2.0.18 and newer. It detects the version on its own, so
the same provider settings work for OpenCode 1.x and 2.x. OpenCode 1.x shows
**Limited support** in its provider settings.

OpenCode 2 is a separate package, `@opencode/cli`. To move from 1.x, install it
yourself, for example `npm install -g @opencode/cli`. Then refresh provider status.
Scient's update button updates whichever package you have installed. It never
switches a 1.x install to 2.x.

When you steer an active turn in OpenCode 2, Scient asks OpenCode to move blocking shell
commands and eligible Code Mode scripts to the background. OpenCode can then read your message
while the work continues. Queuing a message leaves the work in the foreground.

OpenCode 2 converts the shared OpenCode database to its own format the first time it
runs. Don't run OpenCode 1.x and 2.x side by side on the same machine. Threads you
started on 1.x continue on 2.x.

## Compaction

OpenCode compacts long conversations itself. On
OpenCode 2, change it under `compaction` in an OpenCode configuration file, such as
`opencode.json`: `auto` turns
automatic compaction on or off, `buffer` sets the token headroom, and `keep.tokens`
sets how much recent context stays. OpenCode 1.x configures compaction differently.
Send `/compact` to compact a thread yourself.

### Background compaction

Turn on **Settings → Labs → Background compaction** to prepare a summary before the context fills
up. Preparing a summary uses tokens even if you never need it.

- On OpenCode 1.x, Scient prepares the summary in a copy of the session.
- On OpenCode 2.3.1 and newer, OpenCode prepares the summary itself. The switch takes effect the
  next time Scient starts the OpenCode server. It leaves running sessions alone and respects
  `compaction.background: false` and `compaction.auto: false`. With a **Server URL**, configure
  background compaction on that server instead.
- If Scient cannot parse `OPENCODE_CONFIG_CONTENT`, for example because it contains an unquoted
  `{env:CONFIG}` substitution, it passes the value to OpenCode unchanged. Background compaction can
  then stay on even with Labs off. To turn it off, set `compaction.background` to `false` in
  OpenCode's configuration.
- On OpenCode 2.1.4 through 2.3.0, only OpenCode's experimental `background_compaction` flag
  controls this. Earlier 2.x versions lack it. Upgrade to 2.3.1 or later to use the Labs switch.

## Server authentication

Leave **Server URL** empty to let Scient start OpenCode locally. A password in
provider settings applies to both that server and Scient's connection. With no
password setting, the local server uses `OPENCODE_SERVER_PASSWORD` from its
environment, and with neither Scient generates a password for it.

With a server URL, Scient connects to that external server and uses only the password in the
provider settings. It does not send a local `OPENCODE_SERVER_PASSWORD` to an external server.
OpenCode uses this password for HTTP Basic authentication.

When **Server URL** points to a locally running server (such as `127.0.0.1`),
the update button upgrades its installed CLI. If that server is this machine's
OpenCode background service, Scient then restarts it on the new version. The URL
must use the service's own protocol, host, and port. For a service listening on
`0.0.0.0` use `127.0.0.1`, and for `[::]` use `[::1]`.

Restarting interrupts running turns, and the service then runs with Scient's
environment. Set any variables it needs with `opencode service set env <name> <value>`.

Scient does not restart any other server, including the background service
reached through `localhost`. That server can still report the previous version
until you restart it. For a loopback URL, Scient shows that restart requirement
instead of treating the CLI update as a failure.

Scient waits for a local server it started to recover after a lost connection.
You can stop the turn while it reconnects. If the server exits or an external
connection cannot be restored, send another prompt to resume the same OpenCode
session.

## Stop a turn

When you select **Stop**, Scient stops the main OpenCode session and all nested child sessions.
Scient waits for this cleanup before it marks the turn as stopped or sends the next prompt. It
does not stop unrelated OpenCode sessions.

Stop reports an error if OpenCode cannot list or stop a child session. When Scient closes an
OpenCode session, it also tries to stop the child sessions, but this teardown is best effort.

## Refresh the model list

Scient loads the model list when an enabled OpenCode provider starts and keeps the list in its
cache. Reconnecting a client or using a refresh control asks OpenCode for the list again. The
periodic provider health setting does not refresh OpenCode's catalog.

After upgrading OpenCode or changing its login or configuration outside Scient, open
**Settings > Providers**, select the environment, and choose **Refresh provider status** so Scient
detects the new version and settings. Changing the provider's configuration in Scient also replaces
that provider connection.

On mobile, pull down on **Settings → Providers** to refresh provider status. To refresh models in a thread, open its settings and select **Refresh models**. The control stays disabled while
the refresh runs and shows an error if the refresh fails.

OpenCode reads credential changes on each model-list request. Native OpenCode configuration files
can stay cached while the local helper is running. The helper closes after 30 seconds with no
model-list or text-generation work. Refresh after that idle period to start a new helper and read
the file changes. Repeated refreshes or active helper work can extend this wait.

Scient does not own an external OpenCode server. Native configuration changes on that server can
require its own reload or restart before a refresh returns the new list.

Models defined in a project's own `opencode.json` appear only in that project's
model picker, after Scient reads the project's catalog the first time the picker
opens there.

If a refresh fails, Scient keeps the last known models, slash commands, and skills. Fix the
connection, then refresh again. A successful refresh can remove entries that OpenCode no longer
offers.

## Continue an existing thread

An existing thread keeps its selected model and options when that model is temporarily absent
from the catalog. The web picker shows an **Unavailable** row and keeps saved option values visible
until the model metadata returns. Scient does not switch the thread to the first model in the
list.

The stored selection does not guarantee that OpenCode can still run the model. If the provider
rejects it, select an available model before trying again.
