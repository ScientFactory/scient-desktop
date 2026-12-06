# Pi in Scient

Pi is a coding-agent runtime that can use several model providers. Scient connects to the official
Pi RPC interface; it does not run Pi through an ACP wrapper. Native Pi configuration, credentials,
extensions, and skills remain Pi-owned. Models added through Scient use separate Scient-managed connections.

## Setup

Pi shares Oh My Pi's initial model visibility: native Anthropic Sonnet 5.5, Opus 5.5
and Fable 5.5, plus Codex GPT-6-Astra, GPT-6-Luna and GPT-6.1-Sol, are shown when
reported. The Antigravity account route initially shows Gemini 3.8 Flash, Gemini
3.1 Pro, and Claude Opus 4.6. Other entries in these three native groups start hidden.
Other Google routes and model groups are unchanged. The defaults apply to the Anthropic group with OAuth or API-key
authentication and do not verify subscription access. All discovered entries remain on
the provider page, where visibility can be changed. An instance's saved visibility list
takes precedence over the initial defaults; preferences belong to each client.

The default account group order is Anthropic, then OpenAI/Codex, then
Google/Antigravity. Models keep their native catalog order within each group.
A saved model order takes precedence; other account groups follow afterward.

Enable **Pi** in **Settings > Providers**. Pi is off by default. On supported macOS, Windows, and
glibc-based Linux desktops, Scient can install a qualified private Pi runtime through the existing
**Install** action. Repair, update, and remove affect only that private runtime, not your system
installation, native Pi configuration, model connections, or Pi credentials.

For a system installation, Scient can check for updates and, when you choose **Update**, run the
package manager that owns Pi, or `pi update --self` for Pi's standalone install. Extensions are not
updated. A Pi that another package installed as its own dependency remains manual-only; use the
tool that installed it.
The obsolete `@mariozechner/pi-coding-agent` package cannot reach the minimum supported
version and remains manual-only. Install the current official Pi package yourself;
Scient does not silently migrate an existing installation.

Alternatively, install Pi using its [official instructions](https://github.com/earendil-works/pi),
then configure its executable path if `pi` is not on the Scient server's `PATH`. The integration is
tested against Pi 0.85.1 and requires 0.84.4 or newer. The managed installer covers Apple-silicon
and Intel macOS, ARM64 and x64 Windows, and ARM64 and x64 glibc Linux. Musl Linux and other
operating-system or architecture targets require a separately installed runtime.

System Pi installations require Node.js 22.19 or newer. For an npm installation, use:

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

Run `pi`, then `/login` on the execution machine to connect your model provider.
On a remote or headless server, connect over SSH and open the authorization URL on
your own computer. If the callback cannot reach the server, paste the final redirect
URL or authorization code back into Pi when prompted. Provider API-key environment
variables can also be set in the Pi instance's settings; mark secret values as sensitive.

Provider environment variables and launch arguments are available for installations that need a
custom agent directory, endpoint, or model configuration. `--provider` must be paired with
`--model`. Scient rejects launch arguments that change Pi's execution mode or select a session,
because it owns those parts of the process lifecycle.

Use **Settings > Custom models > Add model**, or **Connect models** in Pi's setup:

1. Choose a service or a local/custom endpoint, then enter its exact model ID and API key (optional for a keyless endpoint).
2. Select the Pi agents under **Use with**, then save. Reuse a saved connection to add another model with the same key.
3. Choose **Test** to send a small request through Pi. API charges may apply. A passing test verifies
   a basic response for that configuration, not tool quality, image support, or future quota.

Connection settings and keys are shared by their models. Edit a model to change its agent access,
name, limits, or capabilities; advanced options also expose the connection's endpoint and key removal.
New hosted models use **Automatic** model settings. Pi uses its native definition for an exact known
model; where unavailable, Scient can use verified service metadata. Existing saved limits stay unchanged:
edit the model and select **Automatic** to replace them. Unknown or local deployments may need
**Configure manually**, with limits supported by that deployment.
Capabilities are checked when you save; Scient does not refresh them during a conversation.
The connection's **Manage** action also lets you rename it, replace/remove its saved key, or delete it.
Deleting a model keeps its connection and key; deleting a connection removes both and detaches all its models.

You can also ask an agent in a thread to do this, for example "add `openrouter/free` with my
OpenRouter key and test it". It lists your connections and their status in each agent, adds or
changes a model, tests it and removes it. A new key goes in a private card, never in the chat. When
a service doesn’t report a model’s limits, the agent says so and can set them by hand.

If a saved key is missing or unreadable, only that connection's models become unavailable. Use
**Test** for the setup error, then use **Manage** to re-enter the connection's key. A connection using a key from
Accounts says **Key:** and the key's name, with its state when the service refused it; **Reconnect**
chooses another saved key and **Open in Accounts** opens the key itself.

In the model picker, a Pi instance with both kinds of models shows them in two sections:
**Your Pi accounts** (models from Pi's own sign-ins and API keys, grouped by provider) and
**Scient custom models**, where each model is labeled with its connection's name. Select a
section's header to collapse or expand it; Scient remembers the choice on this device. The section
holding the selected model opens with the picker, and searching lists every match.
Connection setup and testing are available in desktop and web, not yet in the mobile app.

Models known to be unavailable stay out of model selectors and automatic selection. They remain
on this instance's provider page with an explanation and their picker switch off. During the server
session, Scient remembers previously discovered models that disappear from a successful catalog
refresh. Refresh after fixing the account or model configuration to make them selectable again.
Changing the instance configuration or runtime version clears that remembered catalog. A failed
catalog refresh does not establish a model-access denial. Models with unverified account access
remain selectable; Scient does not send paid requests to every model to check access.

If discovery cannot complete, Scient keeps Pi available with the `Pi default` model; start a thread
to let the interactive Pi session handle any startup prompt. The context meter is off by default;
see [commands and skills](./composer.md#commands-and-skills) to enable it on web and desktop. It
appears once Pi reports usage for the thread, so it can wait for the first reply when a model provider reports
usage only when a response completes.

The thinking picker marks the discovered active model's configured level as its
default without overriding it. Other models keep their Pi defaults when no level
is selected. Extension dialogs appear in the composer; timed dialogs expire rather
than accept a late answer. Native Pi sessions also contribute to usage reports.

You can still configure models and API keys, or complete Pi's supported `/login` flow, in Pi itself
on the execution machine. Refresh the provider catalog afterward. There is no universal **Sign in to Pi** or
**Sign out of Pi** action: individual model providers can use unrelated credentials. A model appearing
in the catalog confirms discovery, not successful authentication or available quota.

For a separate Pi profile, set `PI_CODING_AGENT_DIR` in this provider instance's environment settings.
Scient does not import or overwrite that profile's credentials. Scient-added keys are stored separately
in the execution environment's restricted-permission secret store, not in ordinary settings or Pi's
configuration. They are not encrypted by an OS keychain. Only selected agents receive access; use
trusted endpoints, and HTTPS for hosted APIs. A customized Pi-based product or private
wrapper is not automatically compatible with this stock-Pi integration.

### Local models

Run the downloaded model in a compatible server, then choose **Local / custom endpoint** in Scient
and enter its base URL and exact model ID. Leave the API key empty for a keyless server.
The URL is resolved on the execution environment: `localhost` means the machine running Pi, not
necessarily the machine displaying Scient.

Alternatively, continue using the Pi profile's `models.json`. Follow Pi's
[custom-model configuration](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md),
including its placeholder-key requirement for keyless local servers.

Scient's provider model list lets you favorite, hide, and order available models. Changes to
Scient custom connections apply to new sessions and before the next ordinary turn of an existing
session; they do not change an already-running request.

Scient checks Pi's final outgoing request against the selected model's context budget,
including instructions, tools, images, and room for the answer. Near the limit, it can
reduce the requested answer allowance. If the input itself needs more room, Pi compacts
its context and continues the current task automatically, once per user input. The saved
transcript and completed tool results remain intact.

If compaction cannot make enough room or the endpoint still rejects the request, Scient
shows a context-limit explanation. Use **Compact** (or `/compact`) and then continue,
or choose a model with a larger context window. Compaction summarizes provider context;
it does not delete your saved conversation. Estimates are conservative, and custom
endpoints or extensions can use different token accounting.

An answer reaching its output limit is separate from a full conversation context.
Scient keeps that partial answer and shows a quiet notice; send a follow-up to continue.

Scient runs the Pi agent, not the model server: importing model weights and starting/managing a
local inference server are not built into this integration. Model discovery does not establish
tool-calling support or model quality; verify those with the actual model and serving runtime.

## Access and conversations

Choose a discovered model and explicitly select **Full access** before sending. Pi does not supply
an operating-system sandbox: its tools and extensions can read or modify files and run commands
with the server user's permissions; use trusted workspaces and extensions.

Scient applies the composer's permission mode through Pi's blocking tool hook: **Supervised** asks
before commands, file changes, and extension tools while read-only tools continue, and
**Auto-accept edits** allows verified workspace edits by Pi's built-in edit and write tools; other
edits, commands, and extension tools still ask. **Auto** is not offered for Pi, because Pi has no AI approval reviewer; a thread that stored
Auto before Pi support was added behaves and displays as **Supervised**. Changing the mode restarts
the Pi session and resumes the same native conversation. Scient does not silently change a
supervised task to **Full access**.

Scient displays assistant output using its usual buffered-output setting, tool activity, model
failures, available thinking levels, and Pi's reported context usage. Pi's native text and reasoning
deltas are translated into runtime events; a separate reasoning transcript is not displayed by the
current shared conversation UI. You can change models between turns. Images require an
image-capable model; other attached files are supplied as local paths for Pi's tools to inspect.
The thinking picker marks Pi's current configured level as the default without overriding it.

If a response exhausts its token allowance and Pi cannot recover automatically, Scient keeps any
partial answer and shows a dismissible notice above the composer. Continue the conversation or adjust
the model limits; queued messages wait for recovery rather than advancing past an incomplete answer.

Steering sends another message into the current turn. **Stop** cancels pending work and closes that
thread's Pi process. The next turn resumes its exact private session file. Scient deliberately rejects
native commands or extensions that switch the session behind its back; create a new Scient thread
instead of using `/new` or switching to an unrelated Pi session.

Scient's `delegate_task` tool creates durable child threads in the shared subagent UI. When Pi's
example `subagent` extension is installed, Scient shows its task progress and results there too.
Pi runs those children without a session, so they cannot be opened or resumed as Scient threads.

## Scient tools and Pi extensions

Scient adds a session-local extension that makes the tools authorized for that conversation available
to Pi and supplies Scient's workspace awareness. It does not change your project files or global Pi
configuration. `/scient-status` reports the current connection.

Native Pi skills and prompt templates can appear in the command catalog. Extension commands can be
typed directly, but passive catalog discovery does not execute your extensions. Pi extension prompts
for confirmation, selection, or text are shown as questions in Scient. Terminal-specific widgets,
custom TUI screens, editor layout changes, and arbitrary Pi UI elements are not reproduced.
Native editor requests are text questions, not a full Pi editor: initial text is shown as context
and you submit the complete replacement. Shared question controls trim surrounding whitespace.
Selection answers preserve Pi's exact native values and cannot be replaced by arbitrary free text.

Project-local skills and templates are discovered for the selected workspace. Pi's own project-trust
rules still apply: in Pi 0.85.0, RPC mode ignores untrusted project resources by default. To use those
resources, review the project and save its trust decision through Pi's interactive `/trust` command,
then restart the Pi session and refresh Scient. Selecting Full access in Scient does not create a
Pi trust decision. See Pi's [project settings and trust documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md).

If Pi skips project settings, extensions, skills, prompts, MCP servers, or system prompt files
because the folder is not trusted, the thread shows a notice on the first turn of the Pi session.
Run the configured Pi binary in that folder on the server machine, using the same provider
environment, including `PI_CODING_AGENT_DIR` if set. Trust the folder or its parent with `/trust`,
then start a new thread using that same worktree. Launch arguments with `--no-approve` keep
project files off without the notice.

Recognized native commands are sent verbatim: their extensions, skills, or templates own argument
handling and prompt expansion. Scient still applies the conversation's tool and skill permissions,
but does not append model-directed skill instructions to native command arguments. Send attachments
in a regular message, separately from a native command.

Provider-side history rollback and importing arbitrary external Pi session files are not supported.
Scient's own conversation history remains visible. The aggregate Usage page does not yet scan Pi
transcripts; Pi's reported per-conversation context usage is separate. Native skill installation/configuration remains
Pi-owned; Scient tools and Scient-managed skills use the existing Scient capability boundaries.

See [Providers in Scient](./providers.md) for shared runtime and environment behavior.
