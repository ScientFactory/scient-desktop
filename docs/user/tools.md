# MCP servers and skills

Scient can add MCP servers to agent sessions on an environment and hide skills from its
agents. To add a server yourself, choose **Add** in
[Extensions](./extensions.md#add-a-local-connector). It creates a connector, which reaches more
agents than the settings described here.

You can also ask an agent to add a server to this environment's settings. It asks for any key in a
private card and stores it in Scient's secret store. These servers are listed under **Yours** in
**Settings → Extensions → Installed**. With permission to manage providers, use **⋯** to turn one off or on, or to remove it. **Edit** changes the URL or
command of a server that has no headers, environment variables, `oauth` or `${NAME}`. For the
others, ask an agent, so the connection and its keys change together. You can also edit
the environment's `<scient-home>/userdata/settings.json` (`~/.scient-next/userdata/settings.json` by default)
yourself. Scient reads the file as soon as it's saved. Changing or disabling a server stops it in open sessions too. Codex
picks up server changes from **Settings → Tools** on your next message in the same thread.
If background work is running, send the message after it finishes. For other providers,
choose **Restart agent session** if the change hasn't taken effect.

Choose **⋯ → Move to connectors…** to see which agents could gain access. Tool names can
change, so an agent may ask for approval again. A command runs in the project folder with
Scient’s own environment. Scient stops it after 30 minutes without use, or when more than 8 chats
use it, and starts it again when needed; what it kept in memory is then lost. A call to a web
server stops when nothing arrives for 5 minutes. If the service asks you to sign in, sign in again in Scient.

Scient leaves the original server and its keys in settings, turned off. A server that was off
stays off. If Scient closes in the middle of a move, both can be off: turn the original on in
settings. To go back, remove the connector, then choose **⋯ → Turn on** in settings.

If an agent would lose access, a project or thread has its own switch, or Scient can’t keep a
key or sign-in app private and intact, the server stays in settings. This includes commands
with keys. Scient explains why it can’t move the server.

If **Found in your agents** appears in **Settings → Extensions → Installed**, open it to see the servers Claude, Codex, Grok Build, Kiro,
GitHub Copilot, Antigravity and fx load from their own config files on that environment. **Add** adds one as a
connector, so every agent that supports connectors can use it. Keys, and values an agent's config
takes from a `${NAME}` variable, don't come along, so the form asks for them again. Scient never
changes those files. A server that signs in with OAuth needs signing in again in Scient.

If the file isn't valid JSON or holds a value Scient can't read, Scient runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

Scient fills in variables when an agent session starts, from the environment Scient runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. Scient never changes a value you write: a key typed into the
file stays there in plain text and reaches the server as written.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. For a settings server, give the client ID and secret under `oauth`.
Use a `${NAME}` variable for the secret or ask an agent to save it.

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

Scient keeps the MCP gateway off. Only Claude and Codex use these `oauth`
settings. Other agents connect without them. For a service managed by Scient,
see [Add a connected service](extensions.md#add-a-connected-service).

Set `"enabled": false` on a server to switch it off without removing it. Scient reserves the names it uses for its own servers.

These servers come on top of the ones each agent loads from its own config, which Scient never
edits. Use a different name from your Extensions connectors if you want an agent to receive both.
Where both would register under one name, a supported settings server gets that name.
Claude, Codex, Grok Build, OpenCode, GitHub Copilot and the ACP agents (such as Kiro and Antigravity) get
them; an ACP agent that doesn't support URL servers gets only the command ones. OpenCode 1.x gets
them only when Scient starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Claude, Codex, Grok Build, OpenCode and GitHub Copilot honor this setting. Other agents may still use the skill.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. Select the project
in **Settings → Tools** to see the servers it adds, sign in to or out of one, or remove it. In the
file, `projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
