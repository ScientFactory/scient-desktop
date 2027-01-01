# Outside agents

Agents that Scient did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, work
with your Library, and check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, and bots that support MCP. Each agent signs
in once, and you choose what it may do.

## Get the MCP URL

For the machine you are on, use **MCP URL** in **Settings → Sharing & access**:
it is the Scient Connect address when the tunnel is on, otherwise a `localhost`
or `https://` address. For a saved remote environment, open its menu in
**Settings → Environments** and choose **Copy MCP URL**. The URL is the
environment's address followed by `/mcp`, for example:

```text
https://<environment-address>/mcp
```

On a headless host, run `scient mcp url` to print the running server's MCP URL.
`scient mcp url --json` also shows whether the URL uses Scient Connect.

The copied URL uses the route this device is connected over, so an agent on the
same device can reach it.

- **An agent on your own computers** can use `localhost` on the host or an
  `https` address, such as [Tailscale HTTPS](./remote-access.md#tailscale-https).
  Signing in sends the agent's credentials to the environment. Use `https` or
  `localhost` for this flow. A plain-`http` LAN or Tailscale address, like
  `http://100.x.y.z:3773`, may allow discovery, but OAuth clients can refuse it
  before completing sign-in.
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet, so it needs a public HTTPS address: the
  Scient Connect address while the tunnel is on, or one you set up yourself,
  such as your own proxy. A Tailscale address only works from your own tailnet.

## Approve a sign-in

The first time an agent connects, it opens a sign-in page on the environment.
The page names the agent and where its access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Anyone who runs that service gets the access.

Only approve a sign-in you just started. To approve, enter a pairing code from
**Settings → Sharing & access** or from `scient auth pairing create` on the host. A
browser already signed in to the environment with permission to manage access
can approve without a code.

Then choose what the agent may do. With a code, **Auto** is selected by default,
or the closest lower mode allowed by your organization’s policy. Approving
without a code starts at **Read only**:

- **Read only** lets the agent read projects and threads, read your Library and
  see the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project, and change your Library as an agent in a thread can.
  A thread it starts or steers cannot run with more permissions than the mode
  you chose. [Workflow runs](workflows.md) choose their own modes, so only
  **Full access** (or the highest mode your organization's policy allows) can
  start, answer, resume or cancel them, change what workflows store, or read
  webhook paths. Lower modes can still read runs. Some agents have modes of
  their own that skip approvals; only an agent with **Full access** can pick
  one.

## What outside agents can call

Some tools only work for an agent running inside a Scient thread, because they act
as that thread: subagents, secret requests, rendered HTML, the browser preview,
devices, and worktree handoff. They still appear in an outside agent's tool
list, but calling one returns an error saying it needs an agent running inside
Scient.

- To hand off work, start a thread with `scient_thread_launch`, then follow it with
  `scient_thread_wait` or `scient_thread_inspect`, instead of `create_threads` or
  `delegate_task`. Scient cannot wake an outside agent when a run ends. The launch
  reply explains how to wait for the run and any work it delegated. You can ask
  the agent to start the thread without waiting or give it a time limit.
- If the reply to a launch never arrives, call `scient_thread_list` from the same
  session with the launch's `clientRequestId`, project and environment (use
  `allProjects: true` for a thread without a project). An empty list can mean the
  launch is still on its way. Launching again with the same `clientRequestId`
  starts the work only if the first request never arrived.
- Tools that default to the caller's own project or thread need an explicit
  `projectId` or `threadId`.
- To list threads across projects, call `scient_thread_list` with
  `allProjects: true`, or use `scient_thread_search`.

## Your Library

An outside agent gets the same Library tools as an agent in a thread
(`scient_sources_list`, `scient_sources_get`, `scient_sources_add` and the
rest), with one more input, `projectId`. Highlights and notes in PDFs,
systematic reviews and reference checks stay with agents in a thread for now.

- **Without `projectId`** the agent works with the whole Library: it lists all
  of its papers (`scope: "library"`), reads Recent changes, backs the Library
  up, restores it, and adds from another Library. Nothing it reads this way
  shows a project's citation keys, notes or pins.
- **With `projectId`** it works in that project, as an agent in a thread of the
  project does: it adds papers to the project, cites them and keeps the
  project's bibliography. `scient_project_list` lists the projects and their
  ids. A call that needs a project and has none says so.

In **Read only** the agent can list, read and search, but each call that would
change something is refused and changes nothing. In the other modes it makes
the same changes with these tools as an agent in a thread.

## Claude Code

```sh
claude mcp add --transport http scient https://<environment-address>/mcp
claude mcp login scient
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `scient` as connected
once you approve.

## Codex

```sh
codex mcp add scient --url https://<environment-address>/mcp
codex mcp login scient
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `scient` with OAuth once you approve.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, using the
   environment's public HTTPS address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

A bot that supports MCP Events (`io.modelcontextprotocol/events`) can learn
when something happens without reading threads over and over: a turn ended, an
agent waits on a person, a guest asked something, a watched pull request woke
its thread. [Workflow runs](workflows.md) are events too: a run started, paused,
resumed or ended, or waits on a person. A bot can poll, stream, or receive each
event type by webhook, narrowed to projects and threads or to workflows and
runs; runs another run started are left out unless asked for, as subagent
threads are, and narrowing thread events to a run picks out its agent steps.
The environment keeps its latest 1,000 milestones in memory, so a bot that was
away longer, or reconnects after a restart, is told some may be missing and
should reread what it cares about. Webhooks go only to public `https` addresses,
a subscription lasts at most an hour before the bot must renew it, and signing
the bot out ends its subscriptions. To test with a receiver on your own machine
or network, start the environment with `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS` set to
its host names, for example `localhost,127.0.0.1`; those hosts may also use
plain `http`.

## Scripts on the host

On the machine that runs the environment, `scient thread` uses the same tools
without a sign-in:

```sh
id=$(scient thread start . "Find why the tests are slow")
scient thread send "$id" "Now fix it" --wait
scient thread send "$id" "Start over: review the diff" --fresh
scient thread show "$id"
scient thread configure "$id" --provider codex --model gpt-5.5
scient thread list
```

Use `scient thread show "$id" --json` to see who sent each message
(`createdBy`), where it came from (`creationSource`) and the sending
thread, if any (`senderThreadId`).

When you finish, `scient thread settle "$id"` takes the thread off the
active list. Send another message or run `scient thread unsettle "$id"`
to bring it back.

`.` means the project that contains the current folder, or a git worktree of
its repository; a project id also works. A new thread uses the project's
default model, permission mode and workspace. Pass `--local` to use the project
folder or `--worktree <base-branch>` to create a worktree. Its title is the message's first line, or
`--title`; add `--generate-title` to have it named from the message, as threads
started in the app are. `send` never interrupts: a busy thread gets the message
as its next turn, unless the thread is waiting on a question: `scient thread list`
shows such a thread as `needs input`, and `send` answers the question. Pass `-`
as the message to read it from stdin.

To start a fresh agent session in the same thread, add `--fresh` to `send`. Typing
`/clear` as the message does not do this; it reaches the agent as ordinary text.
If the thread is waiting on a question, `--fresh` exits with an error until the
question is answered.

To choose the model, pass `--provider <instance-id> --model <slug>`. Add
`--option id=value` for each model option. For reasoning effort, Codex uses
`--option reasoningEffort=high`, while Claude uses `--option effort=high`.
Option ids and allowed values depend on the provider and model; use those
reported by `orchestrator_capabilities`. `true` and `false` set on/off options.

Use `scient thread configure "$id"` to see the current provider and model.
Pass `--provider` and `--model` together to change them, or use
`scient_thread_configure` from an agent. You can change the model and its
options while a turn runs. They take effect on the next turn. Wait for the
turn to finish before switching providers.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

## Remove an agent

Approved agents appear under **Settings → Sharing & access** like other clients.
Revoke one there to cut off its access immediately. A sign-in lasts 30 days;
after that the agent asks you to approve it again.
