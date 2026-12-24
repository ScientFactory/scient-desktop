# Scient Agent in Scient

Scient Agent is ScientFactory's agent. It reads and edits files, runs shell commands and code, uses
skills and MCP servers, delegates to subagents, and runs work in the background. Scient's tools,
skills, and workspace awareness are available to it.

It has its own executable, its own settings and sign-ins, and its own conversations.

Scient Agent is a fork of [Oh My Pi](./providers-omp.md). The two are separate products: you can
use both on the same computer, neither reads or changes the other's files, and a conversation
started in one cannot be continued in the other.

**Stop** pauses the current run while keeping the agent process and conversation ready for your
next message. This requires `abort_and_restore_queue`, available in Scient Agent 0.1.2. Desktop
queued messages stay held for you to send or edit. If the agent returns unused steers, a warning
shows their text so you can send them again; they are not automatically put back in the editable
queue. Older runtimes keep the previous restart behaviour: Stop closes the process and the next
message resumes the conversation in a new process. Scient also closes the process if Stop fails
or the run does not settle within three seconds.

## Setup

Scient Agent is on by default and is the first provider in **Settings > Providers** and in the
model picker. On macOS (Apple silicon and Intel), Linux (x86-64 and ARM64, glibc) and Windows
(x86-64 and ARM64), **Install** is available when Scient has a qualified Scient Agent release. **Manage** provides update, repair, and removal for that private installation.
Installing the executable does not connect a model account.

If the release server temporarily fails with HTTP 500, 502, 503, or 504, the installer retries
twice before reporting the failure. Cancellation still stops installation, and downloaded
bytes must pass size, checksum, and runtime checks before activation.

Until the first qualified release is published, setup explains that no release is available.
You can use a locally built `scient-agent` executable (0.1.0 or newer): set **Binary path** if it
is not on the server's `PATH`. Scient preserves an explicit custom path rather than replacing
it with a managed installation. Linux with musl (Alpine) does not offer managed installation.

Until Scient finds the executable and a model, a new conversation starts with the next provider
that is ready. If the conversation's provider still needs a model or a sign-in, or there is no
provider to use, sending keeps your message in the composer. A notice above it offers
**Connect models**, **Sign in** or **Choose your AI**.

Updates wait for running work before activating the verified replacement. A failed check leaves
the previous release in place. Removing the managed executable preserves model sign-ins,
conversations, projects, and other agent installations.

Scient starts one `scient-agent --mode rpc-ui --approval-mode yolo` process for each conversation.
**Full access** is the only runtime mode. It is not an operating-system sandbox: the agent's
shell and code can reach whatever your user account can.

When the agent needs a decision it asks in the composer: one panel holds every question of that
call, with its choices, a recommended option, and room for your own answer.

**Fast Mode** appears beside the reasoning level for models with a priority service tier. It costs
more and applies to the conversation's next message.

Type `/` in the composer for the agent's reports: `/jobs` (background work), `/usage` (account
limits), `/context` (what fills the conversation), `/tools`, `/todo`, `/memory`, `/dirs`, `/plugins`
and `/changelog`. `/stats` starts the agent's dashboard of requests, costs and tools across your
conversations, and `/trace` shows this conversation in it. Both open in the conversation's browser.
The dashboard runs inside the conversation's agent, so it stops when that agent does; run `/stats`
again to bring it back.

Send `/plan` followed by what you want done to have Scient Agent plan first. It reads what it
needs and drafts a plan, but changes nothing. The plan appears as a plan card, and a question asks
you to **Approve and carry out** or **Refine plan**. Approve, and the agent leaves plan mode and
carries out the plan in the same turn. Refine, and it asks what to change; answer in your next
message. `/plan` alone turns plan mode on, and `/plan off` turns it off. Plan mode and a
[goal](./composer.md#goals) cannot be on together. This needs a Scient Agent that supports plan
mode; an older one says so.

**Compact** shows its progress in the conversation. If a turn stops because the session reached a
spending cap or the account hit a usage limit, the conversation says so, and the next message is
refused until the cap is raised or the limit resets. When an account is past its usage limit but is
still being served, a notice says until when.

## Models

Scient Agent starts with no sign-ins. Give it a model in one of these ways:

- **Sign in to a model account.** Select Scient Agent in the composer model picker and choose
  **Connect models** or **Sign in**, or open **Manage** in **Settings > Providers**.
  **Model accounts** lists every sign-in the agent supports: accounts you sign in to in your
  browser, and services you add an API key for. Choose one, finish in the browser, and paste a
  code or key if the agent asks for one. Some sign-ins ask more than one question, such as
  Cloudflare's token, account ID and gateway ID; each appears after you answer the one before.
  **Sign out** removes a sign-in the agent stored. Antigravity is not offered here: neither of
  its sign-ins can finish from Scient, so Scient leaves them and their models out. Use Scient's
  separate [Antigravity](providers-antigravity.md) provider instead.
- **Custom models.** Attach an OpenAI-compatible, OpenAI Responses, or Anthropic Messages
  connection in Scient's **Custom models** settings. Scient passes the key to the agent privately
  for each process; it is never in the agent's environment or arguments.
- **Local models.** A model server running on this computer, such as Ollama, is found on its own.
  Apple's on-device model shows as unavailable: it is too small to hold the agent's instructions.
- **Keys in your environment.** A provider key the server's environment already has, such as
  `ANTHROPIC_API_KEY`, is used.

The agent runs each sign-in itself and stores it in its own folder. For most accounts it signs
in the way that vendor's own tool does, so the vendor's terms for your account apply. If the
agent says a sign-in needs its terminal, run `scient-agent login` in a terminal with
`SCIENT_AGENT_ROOT` set to the agent's folder in Scient's data directory
(`scient-agent/instances/<instance id>`), then refresh the provider.

Signing out removes the sign-in and then stops Scient Agent's running conversations, so none
keeps using it. They resume when you next use them. A stored sign-in that no longer works can be
renewed or signed out of from the same list. When a message fails because a model account's
sign-in was refused or expired, the message box offers **Reconnect** for that account. Your draft
and the conversation stay. A refusal that signing in again cannot fix, such as a model your plan
doesn't include or your organization's policy, shows as an error instead. **Reconnect** goes away
when you sign in to that account again from Scient, or when a message already running on that
account succeeds. Signing in with `scient-agent login` in a terminal doesn't clear it: choose
**Reconnect**.

For each subscription, the model picker initially shows a short list of current models; see
[Model visibility and subscription defaults](./providers.md#model-visibility-and-subscription-defaults).
Other models of those subscriptions start hidden. They remain on the provider page, where you
can enable them. Other account routes, API keys and custom models show all their models.

The default account order is Anthropic, OpenAI/Codex, then Google. Models keep
their catalog order within each group. Your saved visibility and ordering choices take
precedence and belong to this client and Scient Agent instance, independently of Pi and Oh My Pi.
These defaults curate the display; they do not prove subscription access.

For a new automatic selection, Scient prefers GPT-6.1-Sol for ChatGPT accounts,
Opus 5.5 for Anthropic, and Grok 4.7 for Cursor when the account reports them.
Reasoning starts at Medium for ChatGPT and Anthropic models and at High for Cursor's,
when the model offers it. Saved model and reasoning choices remain in effect, and custom
models keep their own defaults. Hidden or unavailable models are excluded from automatic
selection. Grok Build, Scient's separate provider, uses the same model preference. Antigravity's
separate provider prefers Gemini Helium, then Gemini 4 Hydrogen, at High reasoning, and the separate Codex
and Claude providers start at Medium.

If a successful refresh stops reporting a native model, the provider page retains it with an
unavailable explanation, and selectors exclude it. A failed refresh does not establish a denial.
The remembered catalog lasts for the running server and resets when runtime settings or version
change. Custom models removed from settings are not retained.

When Scient Agent is the automatic writer for titles or source-control text, Scient resolves a
concrete model from that instance's ready catalog. An explicit writer selection stays explicit.

When Scient Agent has no model at all, its provider card says so and how to add one.

## Conversation details

Use **Stop** beside a running subagent in the conversation's lineage panel to stop that child
while the parent conversation and other subagents continue. This requires a runtime with
`cancel_subagent`, available in Scient Agent 0.1.2. Older runtimes report that individual
subagent stopping is unsupported. The child's reported lifecycle determines its final state. If
the agent's process has already ended, Stop marks the child interrupted.

Shell commands show as command rows with their output and exit code, file edits and writes as
file changes you can open as a diff, and web searches with their query and sources. Pictures any
tool returns show in its row.

Scient shows the agent's reported context usage, model capacity and session cost. The cost
includes billed cache refreshes, with cache warming left at the agent's default. `/compact`
uses the agent's native compaction and shows its summary when available. The agent's task
list appears above the composer as a read-only list.

**Compact idle threads** works for Scient Agent as it does for
[Claude](./providers-claude.md#compact-long-conversations), with the same setting and the same
per-provider override, except that Scient Agent uses **Before the cache expires** unless you
choose another mode for it (**Use default** follows the setting in Providers > Advanced). Scient
compacts an idle thread over 200,000 tokens while the agent still holds the conversation and a warm
prompt cache. With an hour-long cache, as with a Claude sign-in, that is about 25 minutes after the
last reply, before Scient stops an idle agent after 30 minutes. With a five-minute cache, the agent
keeps the cache warm while it is worth it, and Scient compacts when that warming stops after at least
20 minutes idle, measured at the agent rather than when its report arrives, while the last refresh
still holds; if warming stopped sooner, or never ran, the thread is not compacted. A model whose cache
never expires is never compacted for being idle, nor is a thread whose model you changed since its
last reply. **When you return** offers the **Compact** chip after an hour idle. Compaction before the
cache expires needs a Scient Agent that reports its prompt cache, and for a five-minute cache one
that also reports the warming-stop time; with an older one, those threads only get the chip.
If the agent session is busy or still closing, Scient skips background compaction and leaves the
conversation history as is.

Agent notices, retry progress and save failures appear in the conversation. Questions retain
the agent's offered choices, editor text and timeout information; an expired question closes
when the agent cancels it. Plain confirmation questions offer Yes and No.

## Using your computer

Scient Agent can see and use the other apps on the computer it runs on: it lists windows, takes
screenshots, reads windows through accessibility, clicks and types, and uses the clipboard. It
works in the background where it can, without moving your pointer or taking your focus. It follows
the conversation's access setting like any other tool: with full access (the only mode Scient
Agent has) it asks nothing extra. **Computer control** in the provider's settings turns it off;
it is on by default.

Each call shows in the conversation under the app it used, with the agent's screenshots.

What the operating system asks for:

- **macOS:** Scient needs **Screen & System Audio Recording** (to see windows) and
  **Accessibility** (to read windows and act in them). macOS asks on behalf of Scient, not the
  agent. Select **Set up** in the provider’s settings or beside a step macOS refused.
  Drag Scient from the helper into the list, or select **+** and choose Scient.
  If Scient is already listed, turn on its switch.
  **Not now** pauses setup. Select **Resume setup** to check which permissions remain.
  In Screen & System Audio Recording, use the top list; **System Audio Recording Only** does not
  let the agent see windows. When you turn on screen recording, macOS offers to quit and reopen
  Scient: choose **Later**. Scient and the agent see the permission at once, with no restart.
- **Windows:** nothing to allow. The agent cannot act in windows of apps running as administrator
  when Scient runs normally. Complete that step yourself or reopen the other app normally.
- **Linux (X11):** nothing to allow. Background input needs write access to `/dev/uinput`;
  without it the agent briefly brings a window forward instead. Apps expose their controls when
  the desktop's accessibility support (AT-SPI) is on.
- **Linux (Wayland):** the first input shows your desktop's remote-control prompt. Released
  agent builds cannot take screenshots on Wayland.

## Making pictures

Scient Agent can make and edit pictures, such as figures and diagrams, when it has a ChatGPT
account signed in. Scient turns the agent's image tool on while such an account
is connected and off when it is not; no restart is needed. The pictures show in the conversation
and are saved as files. They count against the account or service that makes them. **Image generation** in the provider's
settings turns it off; it is on by default.

## Where it keeps things

Scient Agent's settings, sign-ins, logs and caches are in a folder inside Scient's own data
directory, not in your home directory. Removing Scient's data removes them. A `.env` file in a
project or in your home directory cannot move them. Files a task creates go where the task puts
them, usually your project.

One thing is kept in your home directory. Some sign-ins to a model subscription register a small
helper with your operating system to receive the result, and the agent keeps that helper's record
in `~/.scient-agent/oauth`. The sign-in itself is stored in Scient's data directory.

In a project, Scient Agent reads `AGENTS.md` (or `CLAUDE.md` when there is no `AGENTS.md`), its
own `.scient-agent` folder, and other agents' project folders such as `.claude`.
It reads another agent's folder in your home directory (`~/.claude`, `~/.codex`, and similar) only
when you turn that on in the agent's own settings. It does not read `.omp` anywhere.

## Qualification

Verified on macOS Apple silicon with Scient Agent 0.1.0 (built from Oh My Pi 18.4.8):

- Scient recognises the executable, lists its models, and refuses an `omp` executable configured
  in its place; Oh My Pi refuses a `scient-agent` executable the same way.
- A conversation starts and stops, and the agent writes its own files only inside the folder
  Scient assigns.
- A full turn against a local Ollama model creates a file in the project, completes, and resumes
  after a restart. Oh My Pi refuses to resume that conversation.
- Scient Agent and a stock Oh My Pi 18.4.8 run at the same time; stopping one leaves the other
  running, and Oh My Pi's home is unchanged.

The managed installer has automated coverage for qualification, failed activation, offline
recovery, repair, and removal. Downloading a signed public Scient Agent release still requires
the first release to be published and qualified. Windows, Linux, and hosted model accounts are
not claimed by these checks.
