# Grok Build in Scient

xAI [renamed Cursor's coding tools Grok Build](https://grok.com/news/cursor-is-now-grok-build).
Scient runs Grok Build through the official Cursor SDK, which is included with Scient, so there is
no CLI to install.

For shared account controls, see [Providers in Scient](./providers.md).

## Set up Grok Build

1. In **Settings > Providers**, turn on **Grok Build**.
2. Choose **Sign in** and finish in your browser. A paid plan is required.

To use an API key instead, set `CURSOR_API_KEY` in the provider's settings or on the computer that
runs it. The key is then used instead of browser sign-in.

Each provider instance keeps its own sign-in, separate from the desktop app and any CLI. Signing
out stops that instance's running sessions and forgets its saved sign-in, but keeps conversation
history. To revoke the generated key early, remove it from your account's API keys.

## If you used Cursor or the Grok CLI before

**Cursor in Scient** is now Grok Build. Your chats, settings and sign-in carry over. Technical names
stay the same: the provider ID is `cursor`, and the SDK uses `CURSOR_API_KEY` and `.cursor`.

**The Grok CLI** no longer runs in Scient. Its chats stay readable. To continue one, choose a Grok
Build model, or another provider, and send your next message. The new provider starts its own session
with the [chat's context](./portable-handoffs.md). `XAI_API_KEY` and a `grok login` don't work with
Grok Build, so sign in as above. Past Grok CLI [usage](./usage.md) is still counted.

Scient no longer uses or updates a Grok CLI on your computer, and it doesn't remove one.

xAI also offers to [unify accounts and plans](https://docs.grok.com/x-subscription/unify-accounts).
This can't be undone, and it cancels the old subscriptions. Scient never starts it.

## Windows

Grok Build can't restrict file access on Windows:

| Permission mode       | On Windows                  |
| --------------------- | --------------------------- |
| **Full access**       | Works                       |
| **Auto**              | Runs without file isolation |
| **Supervised**        | Runs without file isolation |
| **Auto-accept edits** | Can't start                 |

Other rules that need a file sandbox can't start either. Scient shows the reason and doesn't switch
to weaker permissions. The SDK has no Windows ARM64 package, and Grok Build hasn't been tested on
those computers.

## What it supports

- Text, reasoning, tool activity, plans and image attachments.
- **Steering:** a text message reaches the current run without restarting it. Attachments, or a change
  that must apply at once, restart the run. If Grok Build can't take the message, it waits for the next
  turn.
- **Edit from here** and checkpoint rollback keep the exact earlier history. Going back to the first
  message starts a fresh session.
- **Forks** start a fresh session with a [portable handoff](./portable-handoffs.md), which can shorten
  long messages.
- **Subagents** appear as read-only child threads. Send messages from the parent thread.
- Runs happen in your Scient workspace. Cloud agents aren't supported yet.

## Sandbox blocked on Ubuntu

If a turn stops with “Grok Build could not start its command sandbox on
this host”, ask the administrator of the computer running Grok Build to
check the AppArmor policy for the Cursor SDK sandbox. After the administrator
has allowed the sandbox, restart Scient on that computer and try again.

## MCP servers and plugins

Grok Build loads MCP servers and plugins from Cursor's configuration on the computer that runs it:
`~/.cursor/mcp.json`, `~/.cursor/plugins` and, only in [**Full access**](./permission-modes.md), the
project's `.cursor/mcp.json`.

An MCP server that needs an OAuth sign-in also needs the
[Cursor CLI](https://cursor.com/install). Sign in from the project's root folder, using the server's
name in `mcp.json`:

```bash
agent mcp login <server>
```

The Grok CLI can also install a command named `agent`, which has no `mcp login`. If both are
installed, run the Cursor CLI by its full path, such as `~/.local/bin/agent`. Signing in to the server
in the Cursor desktop app isn't enough, because the SDK doesn't read that sign-in.

After you change skills, plugins or MCP sign-ins, run **Restart agent session**.

## Optional Cursor CLI

Grok Build works without the Cursor CLI. Installing, updating, repairing or removing it doesn't change
the SDK that runs your chats.

On supported computers, the desktop app can install its own private copy. Scient manages only that
copy and doesn't add it to your terminal's `PATH`. Custom paths and system installations are left
alone, and a CLI at a custom path keeps its own update command.

## Troubleshooting

- **Browser did not open:** use **Reopen Grok Build sign-in** while sign-in is active.
- **Unexpected account:** check whether `CURSOR_API_KEY` overrides browser sign-in.
- **CLI needs repair:** repair the private CLI copy. A failed repair keeps the previous working copy.
- **Custom CLI setup:** the CLI's path, endpoint and tokens don't affect the SDK.
