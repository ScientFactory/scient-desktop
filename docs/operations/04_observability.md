# Observability

## Local traces and event-loop stalls

Choose the server's state directory first. Local traces are always on. Stdout is ephemeral
except for SSH launches (`~/.t3/ssh-launch/<state>/server.log`).

| Server                      | State directory                        |
| --------------------------- | -------------------------------------- |
| Linked worktree             | `$PWD/.t3/userdata` from the repo root |
| Plain dev                   | `$HOME/.t3/dev`                        |
| Production or explicit home | `<home>/userdata`                      |

To summarize a linked worktree offline, even if the server is stalled, run

```sh
T3CODE_TRACE_FILE="$PWD/.t3/userdata/logs/server.trace.ndjson" t3 trace summary --since 30m --limit 40
```

- Stalls over two seconds produce `server.eventLoop.stall` spans and `event-loop-stalls.ndjson`
  beside the trace. For SQLite, check `db.connection` and subtract `db.lock_wait_ms` (queue time).
- At Info or above with timing enabled, local traces and Diagnostics sample about 1/256 of
  successful, event-free routine spans under 10 ms. This biases counts and averages for SQLite,
  routine workflow spans and `routineSpan` operations. Use `T3CODE_TRACE_MIN_LEVEL=Debug` for full
  traces. OTLP is unaffected.
- Metrics stay in-process without export. Active-span logs become span events unless
  `T3CODE_OTLP_LOGS_URL` exports them directly.

## Local OTLP stack (Grafana LGTM)

```sh
docker run --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 --rm -ti grafana/otel-lgtm
```

Open `http://localhost:3000` (`admin`/`admin`), export OTLP URLs in the shell, and restart the server from that same shell (packaged desktop apps launched from Finder/Dock/Start Menu do not inherit shell env vars):

```sh
export T3CODE_OTLP_TRACES_URL=http://localhost:4318/v1/traces
export T3CODE_OTLP_METRICS_URL=http://localhost:4318/v1/metrics
export T3CODE_OTLP_LOGS_URL=http://localhost:4318/v1/logs
export OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=development
vp run dev
```

[Endpoint precedence](../user/telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver)
matters when mixing exporters. T3 URLs take priority and use T3 headers. Standard endpoints
use OTEL headers. Distinguish installs with `OTEL_RESOURCE_ATTRIBUTES`. Service names are fixed.
`T3CODE_OTEL_SDK_DISABLED=true` stops server and desktop exports while local traces continue.

## Heap snapshots

On macOS or Linux, choose the state directory above. For a linked worktree, verify the process
before sending anything. Never signal Electron or the launcher.

```sh
state="$PWD/.t3/userdata"
pid="$(jq -er '.pid' "$state/server-runtime.json")" && ps -p "$pid" -o command=
```

Only after confirming the target server, run `kill -USR2 "$pid"` **once**. This can pause it for
over a minute and needs roughly one heap's worth of free RAM. Avoid swapping hosts.

Open `$state/logs/server-<pid>-<timestamp>.heapsnapshot` in Chrome DevTools Memory. It contains
tokens, secrets and thread content. Never share publicly. Delete it when finished.

## Scient

**Outbound OTLP export is disabled in Scient.** The server and the desktop main process force every
OTLP destination to unset while `SCIENT_DESKTOP_IDENTITY.safetyEnvelopeEnabled` and
`outboundTelemetryEnabled` keep their compiled defaults (`true` and `false`); no environment
variable, Settings entry or build-time value enables it, and endpoint diagnostics stay held. The
OTLP sections above describe retained plumbing. The supported artifacts are the local NDJSON trace
file, stdout logs and `t3 trace summary`. Activation needs a separate reviewed decision.

Desktop update restarts emit local `desktop-restart` component logs (message `restart timing`) as
span events in `desktop.trace.ndjson` and on stdout, never to a network endpoint. Each event carries
a random `attemptId`, `fromVersion` and `targetVersion`; the sequence is `confirmed`,
`shutdown-started`, `native-handoff`, `launched`, `backend-ready`, `workspace-ready`,
`workspace-settled` (or `abandoned` with a `reason`). `workspace-ready` and, about a second later,
`workspace-settled` record whether the restored workspace was reachable: `projectControlsVisible`,
`composerUsable` and `windowUnlocked` (booleans the renderer observed: the project's breadcrumb
control and the chat composer must be visible, enabled, not inert and not covered). Ordinary
launches without an update restart skip this observation. The attempt lives at
`<desktop baseDir>/runtime/desktop-restart-attempt.json`, expires after 15 minutes, and is claimed by
the first eligible launch. Cross-process durations use wall-clock time and include time the app was
closed; negative or out-of-window differences invalidate the attempt rather than reporting zero. The
events contain no project paths, names, contents or credentials. See
[`DesktopRestartTiming.ts`](../../apps/desktop/src/app/DesktopRestartTiming.ts).
