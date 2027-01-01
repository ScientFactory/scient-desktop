# Antigravity in Scient

Scient runs Google's official Antigravity ACP agent and connects it to the
account or credential method you select. The runtime, credentials, files, and
conversation state stay on the environment that runs your project. Scient
never asks for your Google password or silently substitutes another sign-in
method.

For behavior shared by assisted providers, see
[Providers in Scient](./providers.md).

## Assisted setup

Click **Set up** next to Antigravity on the Welcome page. Scient turns Antigravity on, installs Google's Antigravity CLI, then starts Google sign-in. If Google's installer fails or your platform has none, Scient downloads its managed runtime instead. Scient prefers a compatible `agy` already on `PATH` and falls back to the managed runtime, unless you choose the managed runtime yourself.

Open **Settings > Providers**, select Antigravity, and choose **Sign in**. For more options,
choose **⋯ > Manage Antigravity**. The
model picker can open the same compact setup flow. On mobile, open
**Settings > Environments** and choose **Set up Antigravity** for the host
environment.

When the managed runtime is out of date, the sidebar **Update** button updates it together
with your other providers (see [Updating](./updating.md)).

Once the runtime is installed, you can also sign in from **Settings > Providers** in the
mobile app.

1. If Antigravity is missing, choose **Install Antigravity**. Scient downloads
   the qualified official runtime into private app storage, checks the archive
   and executable, and activates it only after validation succeeds.
2. Choose **Sign in with Google** or **Connect**, according to the configured
   authentication method.
3. Complete the provider-owned flow. Scient then checks the account and loads
   the models available to it.

Installation and sign-in continue if you leave the setup surface. Background
status checks never open a browser or start a sign-in flow.

### Finish Google sign-in

Choose **Sign in** in **Settings > Providers** or during onboarding. Antigravity
can take up to a minute to open the browser. Choose your Google account and
approve access.

On compatible local Mac and Windows installations, Antigravity opens your
system browser and Scient checks the account automatically. If you get stuck,
choose **Trouble signing in?** in the Antigravity tab to finish there. If the
tab never opens or you want to switch to code entry in Scient, choose
**Start over with a code** in Scient and use the new page.

### Finish with a code in Scient

Scient uses this flow for older or unrecognized versions, remote connections,
and specific Chrome profiles selected during onboarding. If Scient shows a
code field, follow these steps.

1. If the page didn’t open, choose **Open Google sign-in** or **Reopen Google
   sign-in**. Approve access in your browser.
2. Copy the code Antigravity shows. Paste it in Scient or click the clipboard
   icon in the empty field. You can also paste the full return URL from that
   page. Pasting again replaces the value.
3. Press **Enter** or choose **Continue**. If you closed setup, choose
   **Enter code** in the reminder. Keep the code and URL private.

Scient allows up to ten minutes from when the link is ready. A countdown
appears in the last two minutes. Google may expire the code sooner. If a code
expires, start again and use the new page. Confirming the code and starting
Antigravity have separate time limits. You can start work while Scient checks
additional model options.

### If sign-in stops

- If Scient couldn’t confirm the code, choose **Check saved sign-in**. After
  a confirmed sign-in, **Retry setup** starts a session with the saved account.
  Choose **Sign in again** to change accounts.
- If the browser works but Antigravity cannot reach Google, check the network,
  proxy, DNS and trusted certificates on the computer running Antigravity.
  When working remotely, this can be a different computer.
- If an existing installation keeps failing to start, use the Scient-managed
  installation when offered. Your system installation stays in place.
- If sign-in completed but no models appeared, choose **Reload models**.

### Sign in from another device

For the code flow, use the same steps on either device. Some older runtimes
return automatically to a local address. If the browser stops at an unreachable
`127.0.0.1` page, expand **Signing in on another computer?**, copy the complete
return URL from the address bar, and paste it into Scient. Keep the original
address and query string. This return link has a five-minute window.

- **Project skills**: Loaded in priority order from `.gemini/skills`, `.agents/skills`, then `.agent/skills`.
- **Global skills**: Loaded from `~/.gemini/config/skills` or `~/.gemini/antigravity-cli/skills` (list `~/.agents/skills` in `~/.gemini/config/skills.json` or `.agents/skills.json` to include it).
- **Global rules**: `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md` and the rule files in `~/.gemini/config/rules` apply to every Antigravity thread.
- **Global MCP servers**: Servers in `~/.gemini/config/mcp_config.json` are available in Antigravity threads. A new session gives its profile MCP servers up to 10 seconds to finish starting before the first turn. While that file lists servers, Antigravity does not write titles or commit messages, so Scient uses another provider for them when one is ready.
- **Attachments**: Images go directly to the model; PDFs and text files load as documents; videos and other files pass a saved file path (supported videos go natively to Gemini models). Audio goes directly when your Antigravity version accepts audio input and the file is AAC, FLAC, MP3, M4A or MP4 audio, OGG, WAV, or WebM. Each audio file can be up to 20 MiB, and images, audio, and documents in one message share a 50 MiB limit. Audio that does not meet these limits passes a saved file path.

The response must match the current sign-in attempt. Other connected clients
can see that setup is in progress. If the attempt expires, start a new one and
use its new URL.

### Authentication methods

The Antigravity provider settings select one of the methods exposed by the
official agent:

| Method                     | Configuration                        | Connection flow         |
| -------------------------- | ------------------------------------ | ----------------------- |
| Google account             | None                                 | Google sign-in page     |
| Gemini Enterprise          | GCP project and location             | Google sign-in page     |
| Gemini API key             | API key                              | **Connect**, no browser |
| Agent Platform (Vertex AI) | API key, or GCP project and location | **Connect**, no browser |

Gemini Enterprise resolves access for its configured project and location.
Agent Platform can use Application Default Credentials on the environment.
The environment stores the Antigravity API key outside its settings file, and
clients only see whether one is saved. The agent uses the method and credentials selected for this instance;
ambient `GEMINI_API_KEY` and Google credential variables do not override them.
Changing the method stops the instance's sessions. Sign out before replacing an
account.

## Runtime ownership and updates

Each thread runs in its own process by default. On macOS and Linux, threads on the same Antigravity instance can share one process to save
memory. This requires version **1.6.1** or later and the default command. Agent Platform,
Vertex AI and threads with a command MCP server that starts for every session use separate
processes. Background programs in a shared process can run until the last thread closes.
To share a process, add `T3CODE_ANTIGRAVITY_SHARED_PROCESS=1` to the
instance's **Environment variables**.

Scient supports both app-managed and existing installations:

- With **Command** empty, Scient uses a compatible `agy` on the environment's
  `PATH` first, then its verified managed runtime.
- **Use Scient-managed Antigravity** installs the managed runtime and switches to it,
  even when a compatible `agy` is on `PATH`, which stays untouched. Updating or
  repairing the managed runtime also keeps Scient on it. To return to the `agy` on
  `PATH`, remove the managed installation.
- An explicit ACP binary path takes priority. Its
  `localharness_external` helper must be beside it. Scient does not update or
  remove explicit or system installations.
- Existing legacy `agy` paths and conversations remain supported through the
  legacy transport. They are not reinterpreted as ACP sessions.

Scient supports Google's CLI on Apple Silicon and Intel Macs and on x64 and ARM64
Windows and Linux. On Intel Macs, accounts with earlier conversations keep their
original connection so those chats can continue. Add a new Antigravity instance
with **Command** empty to use the CLI's built-in ACP support alongside them.

On Windows, **Command** can also be a `.cmd` or `.bat` script that only sets
variables and then runs `agy_acp_server.exe` by its full path or a `%~dp0`-relative
path; keep `localharness_external.exe` beside that executable.

Google's CLI runs your Antigravity plugins and uses your global rules in
`~/.gemini/config/rules`. Scient checks its verified release list first, then
the version listed with the app. On musl Linux, the CLI requires a verified
release from the online list. Until one is available, Scient retains the older
paired runtime, which loads only the skills from your plugins.

The **Installation** row offers an update when a newer managed release passes qualification.
Running sessions keep their current version until they finish. Scient leaves
system and custom installations alone.

A managed installation of the paired runtime is offered the CLI as its update.
The CLI keeps its own sign-in, so with a Google account you sign in to Google
once more after updating.

**⋯ > Repair Antigravity** stages and validates a complete replacement before it
touches a damaged managed generation. A failed download or verification leaves
the existing copy and active pointer unchanged. Scient refuses to replace or
remove a runtime while it is in use.

## Models, files, and permissions

The official agent reports the models available to the selected account,
including Claude and GPT models when your plan has them. Pick a thinking level
beside the model list in the model picker; it shows only the levels the selected
model supports.
Scient keeps the thread's selected model when it resumes and asks for another
selection if that model disappears. Older model generations remain available
under **Legacy models** when the provider still offers them.

Before a conversation starts, desktop/web can update an older saved Gemini
selection, including a default model, to the model and thinking level the agent
lists now: a saved `gemini-3.8-flash-high` shows as Gemini 3.8 Flash with High
thinking. Existing conversations are not switched automatically. If the matching variant is unavailable, select an
available model rather than reinstalling the provider.
Use Antigravity's native `/plan` command for planning. Tool approvals follow [Permission modes](./permission-modes.md).
Questions with fixed choices still need one of the offered answers, even in
**Full access**.

The model picker also refreshes when a running session reports new model choices.
Models available in other Antigravity apps may not be available through the ACP agent.

On web and desktop, [Edit from here](./composer.md#edit-an-earlier-prompt) works with
Antigravity. Antigravity cannot rewind its own conversation, so the next turn
starts a fresh Antigravity session and Scient sends it the kept conversation,
without the turns you removed.

For supported Gemini variants, choose the model once and use **Reasoning** to
select an available level. On mobile, open **Model and reasoning settings**.
Changing the level selects Google's corresponding model variant; it does not
change your account or installation. Saved favorites keep their exact model
and reasoning level, so their labels still include the level.

Skills for every project go in `~/.gemini/config/skills` or
`~/.gemini/antigravity-cli/skills`. Antigravity does not read `~/.agents/skills`
on its own; to share a folder like that one, list it in `~/.gemini/config/skills.json`
(or a project's `.agents/skills.json`), and Scient shows the skills it declares,
honoring `inherits`, `include_only`, and `exclude`.

Antigravity creates empty `.gemini/skills` and `.agents/skills` folders in the
workspace when a session starts. Git does not track empty folders, so they never
appear in commits.

Antigravity receives images and audio directly, and reads PDFs and text files as
documents. With the managed runtime on macOS and Linux, an MP4 video up to 20 MiB
is sent as video to Gemini models. Other attachments, and videos for other models, are passed as a
saved file path for the agent to inspect with its tools.

Use Antigravity's native `/plan` command to request a plan. Scient's separate
Plan mode control is unavailable when the protocol cannot support it.

Antigravity groups subagent activity into batches. Open a batch and select
**Subagent work** (**Work** on mobile) to read each child's role, prompt, and recent steps. This view
is read only: you cannot message or control individual subagents, and an idle
batch does not confirm that every child succeeded. If Antigravity did not record
which children a batch started, the view says so. See
[agent work](./thread-sidebar.md#inspect-agent-work) for where to inspect
activity.

File edits, shell commands, and web actions use Scient's normal permission surfaces.
Provider questions with fixed choices remain interactive even in **Full access**. See
[Permission modes](./permission-modes.md).

Antigravity does not support conversation rewind. Reverting a thread or editing
and resubmitting an earlier turn is therefore unavailable; send a follow-up or
start a new thread instead.

If Antigravity reports that the input exceeds its token limit, check which
actions already finished before continuing. Shorten a large message or file.
When Antigravity also reports that the existing conversation is nearly full,
your next message can start a fresh session in this thread with selected
history. Scient shows the handoff and does not resend the failed request.

If the limit persists, use `/compact` when your Antigravity version offers it.
Use [`/clear`](./composer.md) to start a fresh session without carrying over
history. Earlier messages stay visible in the thread.

## Skills and subagents

Project skills should use `.agents/skills`. Scient also discovers `.gemini/skills`
and the legacy `.agent/skills` directory. For duplicate skill names, precedence is
`.gemini/skills`, then `.agents/skills`, then `.agent/skills`.

MCP servers in `~/.gemini/config/mcp_config.json` are available in Antigravity
threads. A new session gives them up to 10 seconds to finish starting before its
first turn. While that file lists servers, Antigravity does not write titles or
commit messages; Scient uses another ready provider for them.

Subagent launches appear as **Antigravity subagent batch** in **Agents** on web and
desktop, and in the mobile work log. A launch can start several agents. The batch
stays active while its parent turn runs, then becomes idle; launch errors remain
visible. Google does not expose individual child status, names, models, usage,
or reply ownership through ACP. A batch is not a separate controllable thread,
and its launch description is not a child result.

## Sign in to a plugin

When an Antigravity plugin such as Gmail needs you to sign in, its failed call adds a notice with
**Sign in to Gmail**. Choose it to open Google's sign-in page in your browser and approve access;
the running agent receives the approval itself. Then ask the agent to try again. The notice shows
**Signed in** once the plugin's next call works, or after you choose **I've signed in**.

The sign-in page works only while the agent that asked for it is still running, for up to ten
minutes, and only from the Scient desktop app on the computer that runs the agent. If the notice
says to ask the agent to try again, send a message so the plugin asks for a new sign-in. Scient
keeps sign-in links out of the conversation, and never reads or stores the plugin's credentials.
Only Google's plugins that sign in through their own command offer the button for now. Signing in
needs permission to manage providers.

## Run a native goal

When your Antigravity runtime offers `/goal`, send `/goal` followed by a verifiable
objective. Antigravity keeps working until it completes the goal or you cancel it.
If your runtime does not offer `/goal`, update Antigravity in provider settings
when an update is offered, then refresh provider status.

Use Stop to interrupt a running goal, then ask Antigravity to stop pursuing it
before starting more work. Ordinary follow-ups wait until the running turn ends.
Scient does not support Antigravity goal status, pause, resume, or clear commands.

## Accounts, disabling, and removal

Each official ACP provider instance has a private profile, so multiple
instances can use different accounts on one environment.

| Action                      | Result                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Disable Antigravity         | Stops that instance's sessions; keeps credentials, runtime, threads, and files.                                    |
| Sign out or disconnect      | Stops that instance's sessions and clears its official ACP profile credentials; keeps runtime, threads, and files. |
| Remove managed installation | Removes only Scient's shared ACP runtime; keeps account profiles, threads, files, and external installations.      |

Open **Usage > Limits** to see the remaining Gemini and shared Claude/GPT allowances
for Google sign-ins. Each group has separate five-hour and weekly limits and reset
times. Limits refresh with provider status, at most every five minutes, and include usage
outside Scient.

A server restart keeps your Google sign-in. The provider shows the saved account
until a session, a refresh, or a sign-out reports something new. For a Google sign-in,
the setup card says when Antigravity last verified it: a chat session does, and so does
the legacy `agy` model check, but a status check of the ACP runtime only starts it.

To check access and reload models, use **Refresh provider status** in web or desktop
provider settings, or **Refresh models** in mobile thread settings. If asked to
sign in again, use provider settings on web or desktop, or **Settings > Providers** on mobile.

Legacy `agy` credentials use the older provider-owned credential store and are
kept for legacy-session compatibility. Removing the ACP runtime does not erase
that external credential store.

Disconnect does not erase API keys saved for the instance or Application
Default Credentials managed outside Scient. Remove those separately if you no
longer want that credential method available.

## Troubleshooting

Installation checks, model refresh, and sign-out allow up to 5 minutes for the official
runtime to start, which can be slow on some computers. Explicit refresh uses saved
credentials and does not launch a login page. Automatic checks verify installation
only. Google controls account eligibility and limits; Scient does not silently
switch authentication methods to bypass an account restriction.

- **Antigravity is missing:** install the managed runtime, use an official
  system installation, or set its absolute binary path.
- **Sign-in did not open:** use **Reopen Google sign-in** while the attempt is
  waiting. Helper preparation, runtime startup, and link-capture failures show
  which stage stopped; these failures require a new attempt. Passive refreshes
  intentionally do not launch a browser.
- **Signed in, but Antigravity couldn't start:** Google accepted the sign-in,
  but the agent could not start a session or load models with it. Try again; if
  it keeps failing, the server log records the agent's reason.
- **Remote sign-in stopped at localhost:** paste the full return URL through
  the collapsed remote-device control.
- **Credentials are incomplete:** return to provider configuration and supply
  the key, project, or location required by the selected method.
- **Connected but no models:** refresh provider status. Google controls account
  eligibility, models, subscriptions, and limits.
- **Managed runtime is damaged:** choose **Repair Antigravity**. If sessions are
  active, stop them first and retry.

The official ACP registry is available at
[agentclientprotocol/registry](https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json).
