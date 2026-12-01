# Grok Build details

Grok Build runs through the official
[`@cursor/sdk`](https://docs.grok.com/build/agents-window/sdk/typescript) TypeScript package, included
with Scient. It doesn't launch a CLI. To set it up, see [Grok Build in Scient](./providers-cursor.md).

## Prerequisites

- Node.js 22.13 or newer. The repository's supported Node version satisfies this requirement.
- Sign in in **Settings > Providers > Grok Build**, or provide an API key in `CURSOR_API_KEY`.
- A paid Grok Build (formerly Cursor) plan on the account used for browser sign-in or `CURSOR_API_KEY`.
- A model your account can use. `auto` is sent to the SDK as its `default` model selection.

The adapter currently uses the SDK's local-agent runtime so runs operate in the selected Scient
workspace. Grok Build cloud agents need repository and cloud-environment configuration that Scient does
not expose yet.

## MCP servers and plugins

Custom Grok Build MCP servers and plugins are not configured in Scient. They load from the environment
machine's Cursor config when the agent opens: project `.cursor/mcp.json`, user `~/.cursor/mcp.json`,
and installed plugins under `~/.cursor/plugins`. A project's own Cursor config, including its
`.cursor/mcp.json`, loads only in **Full access**; in the other
[permission modes](./permission-modes.md) a checkout cannot start MCP servers. Plugin tools
can appear without a login; OAuth MCP servers still need credentials. Install the
[Cursor CLI](https://cursor.com/install) and run `agent mcp login <server>`
in the Scient project root (tokens land in
`~/.cursor/projects/<folder-slug>/mcp-auth.json`). The Grok CLI can also install a command named
`agent`, and Grok 2 saves MCP sign-ins in `~/.grok`, which the SDK does not read. If both are
installed, run the Cursor CLI by its full path. Cursor desktop Connections auth does not write
that file, and the local SDK cannot complete interactive MCP OAuth itself—auth attempts fail with
messages such as "MCP authentication is not supported in local SDK runs" or that the auth server
does not support dynamic client registration. After you add or change skills, plugins, or MCP
servers, or after a successful CLI login, use **Restart agent session**.

## Sign in

Choose **Sign in**, then open the sign-in page and complete it in your browser. Scient
updates automatically when sign-in finishes. This works when connected to a remote environment too.
On mobile, use **Settings > Providers** for an already configured Grok Build instance.

Each provider instance keeps its own login on the environment that runs it. Your desktop app and
CLI login are separate. A configured `CURSOR_API_KEY` overrides browser sign-in; remove that override
to use the browser flow.

Use **Sign out** in the same settings section, then **Sign in** to change accounts. Sign-out stops
that instance's running threads and keeps their history. It forgets the saved credential; to revoke
the generated key before it expires, remove it from your account's API keys.

## V2 Capability Mapping

The adapter supports:

- creating and resuming local Grok Build agent threads;
- changing the model and model parameters between turns;
- assistant text, reasoning, tool activity, plans, and todo streaming;
- thread-scoped Scient MCP tools alongside ambient Grok Build MCP/plugins from disk;
- image attachments;
- interruption, queued app messages, and in-turn steering;
- provider conversation snapshots through `Agent.messages.list()`;
- Grok Build `task` subagents, projected as read-only child app threads with their tool activity and
  final result.

The public SDK does not currently expose native agent fork or interactive approval callbacks. A
text-only steer reaches the current run without restarting it.
When Grok Build cannot deliver the steer, the same message is queued for the next turn after
this run finishes. If you press Stop, that follow-up stays held until you resume the queue. Steers
with attachments and provider or runtime changes that must apply immediately interrupt and restart
the run.
Same-provider Grok Build forks use the orchestrator's portable full-thread context handoff into a fresh
Grok Build agent. **Edit from here** and checkpoint rollback rewind the same Grok Build agent to just before
the selected message, as `cursor-agent`'s `/rewind` does, so it keeps its exact earlier history.
Rewinding to the thread's first message starts a fresh Grok Build agent instead.
The SDK has in-process custom callback tools, but the V2 adapter intentionally uses the
authenticated, thread-scoped MCP server instead.

Portable handoffs summarize eligible timeline items and can omit the end of long messages. Read
[Context in portable handoffs](./portable-handoffs.md) before using a fork for work whose exact
instructions must carry forward.

Grok Build task events include an `agentId`, but the local SDK does not register that identifier as a
resumable agent: `Agent.resume()` returns `AgentNotFoundError`. The adapter therefore does not attach
a provider thread to native task projections or advertise subagent thread IDs. A projected child is
read-only: send messages from the parent thread.

Runtime modes map to the controls the local SDK exposes: full access disables its sandbox, while
restricted modes normally enable it. On Windows, Auto and Supervised run without filesystem
isolation when Grok Build Auto-review is enabled, because the SDK does not support a filesystem sandbox
there. Restricted modes without Auto-review, including Auto-accept edits, still need the sandbox.
Scient refuses them on Windows with the reason, before it opens the SDK. The permission menu also
marks Auto-accept edits as unavailable. Explicit sandbox policies remain authoritative, and
restrictive ones are refused the same way. Explicit approval policy overrides
control Auto-review, which is not represented as an interactive Scient approval flow.

The existing Cursor binary path and API endpoint settings belong to the CLI. Grok Build
chats do not launch that binary, and the SDK does not expose an API endpoint override.

## Replay And Live Testing

Grok Build replay fixtures preserve the SDK boundary: agent open/resume, sends, ordered `onDelta`
updates, terminal results, cancellation, message snapshots, and close. The real V2 adapter,
orchestrator, event store, projections, and checkpoint logic still run in tests.

Record a fixture against the real SDK with:

```bash
pnpm --filter t3 record:cursor-replay --scenario simple
```

Use `--out <path>` to record a temporary probe without replacing a checked-in fixture. Supported
scenarios are listed by the recorder when an invalid scenario is supplied.
