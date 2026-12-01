# Grok Build in Scient

xAI [renamed Cursor's coding tools Grok Build](https://grok.com/news/cursor-is-now-grok-build).
Scient runs Grok Build through the official Cursor SDK, which is included with Scient. There is
nothing else to install. If you used Cursor in Scient, your chats, settings and sign-in carry over.

For shared account controls, see [Providers in Scient](./providers.md). For capabilities and limits,
see [Grok Build details](./cursor.md).

## Set up Grok Build

1. In **Settings > Providers**, turn on **Grok Build**.
2. Choose **Sign in** and finish in your browser. A paid plan is required.

To use an API key instead, set `CURSOR_API_KEY` in the provider's settings or on the computer that
runs it. The SDK keeps Cursor's technical names, including `CURSOR_API_KEY` and `.cursor`.

Each provider instance keeps its own sign-in, separate from the desktop app and any CLI.
`XAI_API_KEY` and a `grok login` work only with the [Grok CLI](./providers-grok.md).

## Move from the Grok CLI

1. Set up Grok Build as above. Keep the Grok CLI on.
2. In a chat, choose a Grok Build model and send your next message.

Grok Build starts its own session with the [chat's context](./portable-handoffs.md). The chat keeps
its history. The Grok CLI's session stays with the Grok CLI. To go back, choose a Grok CLI model in
the same chat. You can also do this if Grok Build can't start.

xAI also offers to [unify accounts and plans](https://docs.grok.com/x-subscription/unify-accounts).
This is optional and can't be undone, and it cancels the old subscriptions. Scient never starts it,
and you don't need it to keep using the Grok CLI. If xAI requires it for your plan or
organization, decide that with xAI before you move.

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

## Sign in and sign out

**Reopen Grok Build sign-in** opens the same page while sign-in is active. The provider is ready
after its account and model checks succeed. There is no code to paste.

Cancelling sign-in stops that attempt. Closing the details card keeps it running; reopen it through
the provider's progress or Manage control.

A configured `CURSOR_API_KEY` is used instead of browser sign-in. Signing out stops that instance's
running sessions and forgets its saved sign-in, but keeps conversation history. To revoke the
generated key early, remove it from your account's API keys.

## Optional Cursor CLI

Grok Build works without the Cursor CLI. Use it only to sign in to
[MCP servers that need OAuth](./cursor.md#mcp-servers-and-plugins). Installing, updating, repairing
or removing it doesn't change the SDK that runs your chats.

Scient keeps custom paths and working system installations. On supported computers, the desktop app
can install its own private copy of the Cursor CLI. Scient manages only that copy, and it isn't
added to your terminal's `PATH`. A CLI at a custom path keeps its own update command.

Scient doesn't install xAI's newer terminal tool, Grok 2. Grok Build doesn't need it, and the SDK
doesn't read the MCP sign-ins it saves.

## Troubleshooting

- **Browser did not open:** use **Reopen Grok Build sign-in** while sign-in is active.
- **Unexpected account:** check whether `CURSOR_API_KEY` overrides browser sign-in.
- **CLI needs repair:** repair the private CLI copy. A failed repair keeps the previous working copy.
- **Custom CLI setup:** the CLI's path, endpoint and tokens don't affect the SDK.
