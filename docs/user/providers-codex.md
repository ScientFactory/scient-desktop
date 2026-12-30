# Codex in Scient

Codex is OpenAI's agent for working with project files, code, commands, and
connected tools. Scient can use an existing Codex installation or manage a
private copy, then connect it to your OpenAI account. Installing the tool and
signing in are separate steps.

For the behavior shared by all assisted providers, see [Providers in Scient](./providers.md).

## The Easiest Setup Path

When no provider is ready, the composer shows **Choose your AI** in place of a disabled model
control. Choose Codex there to install it, sign in, or recover from a failed step without leaving
the composer. **Settings > Providers** shows the same lifecycle facts and exposes the next direct
action: **Install**, **Sign in**, **Update**, or **Manage**.

The flow:

1. detects a healthy custom, system, or Scient-managed Codex runtime;
2. offers managed installation on approved macOS, Windows, and Linux desktop targets;
3. starts a private managed installation only after the user explicitly chooses **Install Codex**,
   using the qualified stable artifact selected for that computer;
4. opens Codex's official browser or device-code sign-in flow and lets Codex's local callback page
   confirm that the browser can be closed; and
5. asks Codex for fresh account, model, and runtime state before reporting the provider as ready.

## Sign in to Codex

Choose **Set up** next to Codex on the Welcome page, or choose Codex in **Settings > Providers**. Scient installs the Codex CLI when it is missing, then signs you in.

- **Same computer**: OpenAI's sign-in page opens in your browser. Sign in with your ChatGPT account and Scient updates.
- **Another device**: Scient shows a code. Open the link, enter the code, and sign in. The first time, turn on device code sign-in in your ChatGPT security settings.
- **API key**: Choose **Use API key** and paste your key.
- **Your own login**: You can also run `codex login` on the environment's machine. To use a custom binary or `CODEX_HOME`, set **Command** or **Config folder** on the Codex instance. See [provider setup](./install.md#providers).

Scient never asks for or receives the provider password. Codex continues to own its credentials,
refresh, expiry, and revocation.

When a message fails because the Codex sign-in expired, the message box offers **Reconnect Codex**.
Your draft and the conversation stay. Signing in again from there, or with `codex login` in a
terminal, clears it once Scient has checked the new sign-in. A 401 from an API key or a custom
`model_provider` also shows **Reconnect Codex**, which opens a ChatGPT sign-in; to keep using the
key, fix it in Codex's configuration instead. A 403 or a usage limit doesn't offer Reconnect.

**Sign out** logs out the configured Codex credential home. It can therefore affect the Codex CLI or
another app using those same account files; Scient explains that scope beside the action.

## Computers And Installations

Configure multiple CLI logins with an **Account folder** (a separate home for credentials) so work and personal accounts can continue the same threads.

Scient never silently replaces a healthy custom or system installation. A Scient-managed copy is
kept in the app's private data, and removing it does not remove a system or custom Codex install.

The local desktop offers managed installation only when the server reports a qualified artifact for
the exact operating system and architecture. Remote clients use the runtime administered on their
server, and unsupported targets receive no invented fallback. The app displays the qualified version
and download details before installation.

If a managed install, repair, or update fails, Scient cleans the incomplete work and keeps the
previous working managed copy available.

When a newer qualified stable version is available, **Update** downloads and verifies the
replacement without deactivating the current version. Scient switches versions only after the new
copy passes its smoke test. Provider-tool updates and provider sign-in are serialized so one cannot
change shared runtime state underneath the other.

Scient checks for qualified managed releases in the background and again when you open an Install or
Update plan. It never installs one automatically. **Repair** installs the latest qualified release (or
the installed one, when that is newer), so it can also bring a newer release.

## Allow more time for provider checks

If an authenticated Codex installation reports “Timed out while checking Codex
app-server provider status,” set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the
Scient server's environment and restart it. See [Provider check timeouts](./install.md#provider-check-timeouts)
for configuration and other providers.

## Generate images

Codex can generate images directly in a Scient thread when your Codex version,
model, and account support native image generation.

If Codex reports that its image tool is unavailable, image generation may be
disabled in its configuration. In **Settings > Providers**, edit your existing
Codex provider and add this to **Launch arguments**, keeping any other arguments:

```text
-c features.image_generation=true
```

This enables the feature for that provider in Scient without changing your shared
Codex configuration. You do not need another provider instance or a separate image
API key. The flag does not add image support to an unsupported model or account.

Launch arguments apply to Codex sessions started after you save them. Start a new
thread with the same Codex provider and ask it to generate an image. The completed
image appears in the thread.

## Generate audio

Type `$sound` in a Codex conversation, choose **Sound**, and describe the clip, such as “Make a
five-second stereo loop of rain falling on a tent.” Scient saves the WAV file in the conversation,
where you can play or download it. The Sound plugin must be installed and turned on for that Codex
account on the computer running Scient.

## Why Use More Than One Account?

Common reasons:

- use a work account for work projects
- use a personal account for personal projects
- switch to another account when one account hits limits
- keep one shared Codex history instead of maintaining two separate Codex setups

## I Only Use One Codex Account

Use the default provider.

In Settings, your Codex provider can stay like this:

```text
Display name: Codex
Config folder: ~/.codex
Account folder: empty
```

Use the guided action in the composer or in **Settings > Providers**. If you deliberately use a
custom or externally managed Codex runtime, the advanced terminal flow remains available.

## Shared sessions with separate accounts

Add a second Codex instance in **Settings > Providers**:

| Instance       | Config folder | Account folder      |
| -------------- | ------------- | ------------------- |
| Codex Work     | `~/.codex`    | Leave empty         |
| Codex Personal | `~/.codex`    | `~/.codex_personal` |

Both instances must use the same **Config folder**. Scient prepares the shared
state in the shadow directory; do not populate it by copying your whole Codex
home.

The shadow account needs its own `auth.json` file. If Codex uses an OS credential
store, configure file storage for this setup. See
[OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).

Use a completely separate **Config folder**, with no shadow home, when you want
separate Codex sessions and configuration. That instance cannot continue threads
from the other home.

## Connect a ChatGPT account

For a ChatGPT subscription, the Codex CLI gives you speed options, image generation,
audio on supported models, Codex subagents and usage limits in Scient. A direct ChatGPT
connection keeps working without those features.

To switch, finish running work and open the connection in **Settings → Providers**.
Choose **Switch** under **Switch to Codex CLI**. Running threads stop. Scient keeps their
history and starts each new session from a summary. Check the account before you send a
message. The main provider uses the CLI sign-in on that machine, which may be a different
account or an API key. Other connections keep their own account folders. You can install
the CLI, sign in or choose **Switch back** on the same page.

To add a direct connection, open **Settings → Providers → Add provider → Codex** and choose
**Connect a ChatGPT account instead**. On mobile, choose **ChatGPT**. If remote sign-in
doesn't return automatically, paste the full `localhost` redirect URL into the sign-in
panel. **Manage usage** opens ChatGPT. Disconnecting stops running threads and keeps their history.

## Switch accounts in an existing thread

Choose the other account from the thread's model picker. Scient offers compatible
Codex instances that share the thread's **Config folder**. Changing accounts does
not move the conversation into a separate Codex home.

If the account is missing from the picker, compare the home paths in provider
settings. If two instances show the same unexpected account or models, check their
reported accounts, refresh provider status, and confirm the second instance has
its own shadow path and login. A shadow-home conflict usually means the directory
contains a copied Codex setup. Use a fresh shadow directory and sign in again.

## Sign in to an MCP server

When an MCP server needs a sign-in, open **Settings** and select the MCP warning.
Choose **Sign in** beside the server. You can also use the plug button in the thread
or the card above the composer on mobile. Approve access on the
page it opens. In the Scient desktop
app on the computer that runs Codex, Codex receives the approval itself and the dialog closes with
**Signed in**. Otherwise your browser goes to a page that may not load: copy that page's address,
paste it into Scient, and choose **Finish sign-in**. Codex reconnects the server in that thread and
keeps the sign-in for other threads on the same Codex instance, and **Extensions** shows the server
signed in. An instance with its own home, such as a second account, may need to sign in separately.
Signing in needs permission to manage providers.

## Use the OpenAI Chrome extension

Connecting ChatGPT in **Settings → Providers** signs in the Codex provider.
Using your signed-in Chrome profile through the extension requires a browser
connection for the current Codex thread.

If a Scient thread reports `The browser access host is unavailable`, its browser
host is unavailable; this does not identify an extension connection failure.
For a task that requested Chrome, follow [OpenAI's setup guide](https://learn.chatgpt.com/docs/chrome-extension),
then select Chrome in a Codex chat in the ChatGPT desktop app.
If the task runs on a remote environment, `localhost` in the desktop browser
refers to your computer. Forward the remote page's port or use a URL reachable
from your computer before repeating the task. Connecting to Scient through a
relay or tunnel does not by itself expose that page. Scient's built-in browser
preview uses its own browser session.

## Default reasoning effort

When a delegated task uses a different model from its parent, `service_tier` in `config.toml`
doesn't enable Fast or Ultrafast. Ask the agent to select the speed or save it with your
default or fallback model.

For new threads and delegated tasks, Codex uses the reasoning level you choose or
save in Scient. Otherwise it uses `model_reasoning_effort` from the selected
instance’s `config.toml` if the model supports it, or the model’s own default.

## Let Codex work longer

Choose **Persistent** under **Reasoning** in the model picker to let Codex work
longer on a task. This can use up your limits faster. Choose another level to
turn it off. Only models and accounts that offer Persistent show it.

## Use Daybreak

Models with cyber access programs show a Cyber Access option in the model
options. It starts on Standard, or on Daybreak when `config.toml` in your Codex
home sets `daybreak = true` or the model only runs under Daybreak. Your choice carries
over to new threads. Custom models do not offer it. If Codex rejects a turn
because your login lacks the program, switch Cyber Access back to Standard or
sign in to Codex with an account that has it.

## Codex says I hit a usage limit

When Codex stops on a usage limit, the thread names the window that ran out and
when it resets, when Codex reports them. Send the message again after the reset. On a workspace plan the
message also says whether your workspace owner needs to add credits or raise the
spend limit to continue sooner.

## Send feedback to OpenAI

In an existing Codex thread, send `/feedback-openai` or `/feedback-openai` followed by a
description of the issue. Scient uploads the thread and Codex logs to OpenAI and shows a thread ID
that you can copy and share with OpenAI employees. In the desktop app, `/feedback` sends
[feedback to the Scient team](./feedback.md) instead; in the web app, Codex's command keeps the
name `/feedback`.

## Answer questions while Codex works

Codex can ask questions without stopping its work. Choose a suggested answer or enter your own
in the question panel. Questions without suggested answers accept text.

Your answers are sent as a new message. They reach the current turn while Codex is working, or
start a new turn if it has finished. Unanswered questions stay available after you reconnect.
This works in the web, desktop, and mobile apps. Codex must support async questions.

## Sub-agent models

The web and desktop **Subagents** tab shows each sub-agent's model and reasoning effort when Codex
reports them. If Codex does not report either value, Scient leaves it out instead of using the
parent agent's settings.

## Browser and computer activity

Browser and Computer Use calls show their user-facing task title when Codex provides one. Expanded
activity groups show an icon for every call. Website calls use the page's icon only when Codex
delivers the image itself; Scient does not download icons from websites, so other website calls
show a generic glyph. Desktop app calls use the app's native icon on macOS when available.

Collapsed activity groups are summarized by source, such as `Used Chrome integration`, instead of
showing the underlying tool name. Website and native app icons keep their original colors;
integrations that provide separate light and dark logos use the logo for the current appearance.

## Approve access to other apps

When a Codex tool needs access to another app, such as Safari, Scient shows the app name and asks
for approval in the thread. You can approve, decline, or cancel the request from the desktop app,
a connected web client, or the mobile app. Some tools offer approval for one request, the current
session, or permanently. See [Permission modes](./permission-modes.md) for command and file
approvals.

## I Want Work And Personal Codex Accounts

Use one real Codex home and one shadow home.

Recommended setup:

```text
~/.codex      shared Codex home
~/.codex_p    second account auth
```

The idea is:

- both accounts can see the same Scient/Codex sessions
- each account keeps its own login
- existing threads can continue with either account

### Set Up The First Account

Connect it through Scient's guided Codex flow or log in through your externally managed Codex
installation.

This is the account used by `~/.codex`.

In Scient Settings, name it something obvious:

```text
Display name: Codex Work
Config folder: ~/.codex
Account folder: empty
```

### Set Up The Second Account

Add a second Codex provider in Scient, then use the same guided sign-in action for that provider.
Configure it with a separate shadow home:

```text
Display name: Codex Personal
Config folder: ~/.codex
Account folder: ~/.codex_p
```

The equivalent terminal login remains available as an advanced recovery path:

```bash
mkdir -p ~/.codex_p
CODEX_HOME=~/.codex_p codex login
```

The important part is that both providers use the same `Config folder`, but only the second one
has a `Account folder`.

## Which Account Am I Using?

Open Settings and look at the provider row.

Scient shows the authenticated email for providers that report one. The email is visible initially
so accounts can be distinguished; select it to hide or show it.

Use display names and accent colors to make accounts easy to tell apart in the model picker.

## I Need A Different API Key Or Endpoint

Use the provider's Environment variables section in Settings.

This is useful when a Codex-compatible setup needs account-specific variables. Add the variables to
the provider instance that should receive them, and mark API keys or tokens as sensitive. Sensitive
values are stored as server secrets and are not sent back to the app after saving.

## Can I Switch Accounts In An Existing Thread?

Yes, when both Codex providers share the same `Config folder`.

For example:

```text
Codex Work      Config folder: ~/.codex
Codex Personal  Config folder: ~/.codex, Account folder: ~/.codex_p
```

Those two providers are considered compatible for continuation, so the locked model picker can show
both.

If you add a third Codex provider with a completely different `Config folder`, Scient treats it
as a different workspace. It will not be offered for existing threads created under `~/.codex`.

## If Both Accounts Look The Same

If two Codex providers show the same account or the same unexpected model list:

1. Check the email in Settings.
2. Refresh provider status.
3. Confirm the second provider has `Account folder` set.
4. Confirm the shadow directory has its own `auth.json`.
5. If you copied `~/.codex` into the shadow directory, first confirm that this really is the
   secondary shadow home and make a backup. Then move its non-`auth.json` entries out of that
   directory. Never clean the primary `CODEX_HOME`, and keep the backup until the secondary account
   has been verified in Scient.

## When To Use A Separate CODEX_HOME

Use a totally separate `Config folder` only when you want a separate Codex workspace.

That means separate sessions and less account switching inside old threads. Most dual-account users
should use the shared-home plus shadow-home setup instead.
