# Permission modes

A permission mode controls how much the AI can do on its own and when it stops
to ask you. It changes the approval boundary, not the quality of the model or
the instructions you gave it.

Choose a mode in the message composer; it applies to that thread. A new thread names its mode
under the composer. In a thread on your default mode, open the model picker and choose
**Permissions** at its bottom, or press `mod+shift+a`. A thread on another mode shows the mode
next to the model.

Set the default for new threads in **Settings → Threads → New threads → Permissions**.
Projects can override the environment default. New threads use this setting rather than the
mode of the thread you were viewing. The initial default is **Full access**; existing threads
and modes you choose in a draft keep their permissions.

## The Modes

**Supervised**: ask before commands and file changes. The agent pauses and shows you what it
wants to run or edit, and waits for approval. Work outside the workspace is restricted.

**Auto-accept edits**: auto-approve edits, ask before other actions. File changes go through
without prompting; commands and anything else still stop for approval.

**Auto**: routine actions proceed without you; risky ones still ask. Providers enforce permissions
differently, and some read-only actions can proceed in **Supervised**. How this is enforced depends
on the provider: Codex delegates routine approvals to an AI reviewer, Claude uses its own auto
permission mode, Grok Build uses Smart Auto review, Antigravity uses its own Auto review and sends you the actions it does
not approve, Muse Code uses its own auto-review, and fx and GitHub Copilot handle routine actions themselves and
send you anything they still ask about.
Providers without an equivalent (such as OpenCode) fall back to asking, like Supervised.

**Full access**: allow commands and edits without prompts. The default. The agent runs
unattended until it finishes or asks a question of its own.

Antigravity offers **Auto** only when your Antigravity sign-in provides its Auto mode; some accounts,
including some personal Google accounts, do not. Without it, an Antigravity thread already set to
**Auto** runs in **Supervised**.

Muse Code has no **Auto-accept edits**. A Muse thread already set to it runs in **Supervised**.

An administrator can cap the modes available on a machine with a
[managed policy](./managed-policy.md#permission-modes); modes above the cap show who manages them.

When an agent below **Full access** opens a pull request with Scient's own pull request tool and
the push would run one of the repository's Git hooks (`pre-push` or `reference-transaction`, as a
project with husky has), Scient asks you first. The request names the branch and the hooks: the
hook files, and any hook set up in Git's configuration (`hook.<name>.command`, which Git 2.54 and
later run). **Approve** pushes and runs them; **Decline** pushes nothing. You are asked each
time: there is no "always allow" for this request, and Plan mode asks too. An approval covers the
contents of the files and the commands it names: if one of them changes, you are asked again. A
change made in the moment between Scient's last look and Git starting the hook is not caught.
With husky 9 and Vite+ that is the hook's script, such as `.husky/pre-push`, along with the two
files they generate to start it. It does not cover what those go on to run or read, such as a
package script or another file a hook sources (`.husky/_/husky.sh` with husky 8), so a change
there is not asked about. A push that would run no hook is not asked about. An agent
whose provider cannot show the request pushes without running the hooks and is told so.
With Claude and Codex the push waits for your answer in Scient itself; with any other client
that asks you by itself, Scient goes by the answer that client sends.

This request is for that tool only. An agent that runs `git push` or a command such as
`gh pr create` itself, in its own shell, goes through its provider's approval for commands as
described above, and the repository's hooks run with that command.

Approvals appear inline in the conversation. Approve or reject one and the agent continues from
there. Subagent approval requests appear in the parent conversation with the subagent's name, so
you can respond without switching threads.

Scient offers no **Auto-accept edits** for fx, and **Full access** only with fx 0.0.14 or later. An fx
thread set to a mode its fx lacks runs in **Supervised**.

In Grok Build, **Supervised** uses the same automatic review as **Auto**. Replying to a request for
approval declines that action and sends your feedback to the agent. **Cancel** stops the turn.
See [Grok Build permissions](./providers-grok.md#permissions).

Grok Build can't restrict file access on Windows, so **Auto-accept edits** can't start there and is
marked unavailable. A thread already set to it keeps that mode and says why it can't start. See
[Grok Build on Windows](./providers-grok.md#windows).

ACP Registry agents run their own tools in their own mode; Scient answers their approval requests
by the permission mode. See [ACP Registry permissions](./providers-acp.md#permissions-and-terminals).

In **Full access**, commands that Codex's dangerous-command check would ask about run without
asking. Codex still asks before network access its managed network settings don't allow, unless
you already allowed commands for the session.

Codex offers only the modes your organization's `requirements.toml` or device management allows.
If it rules out `danger-full-access`, **Full access** is unavailable and a thread already set to it
runs in **Supervised**; if it also rules out `read-only`, pick a mode Codex offers. This covers
sandbox requirements only, not approval-policy requirements. When Codex can't report its
requirements, every mode stays offered.

In **Auto**, Claude asks you about the actions its review leaves open. Where Claude's settings turn
its Auto mode off, the permissions menu shows **Auto** as unavailable for that project, with whose
settings do it. A Claude thread that is set to **Auto** anyway, or whose model has no Auto mode,
asks like **Supervised** and says so once in the thread.

Claude can still ask in **Full access** when its settings disable bypass permissions or require
approval for an action. Dangerous-removal safety checks in bypass mode reject the command with
the original warning. Claude can use a safe rewrite when the warning supplies one; otherwise it
continues without the removal and tells you what it skipped.
Claude also blocks PowerShell commands it cannot check safely because they load code through
`using module`, `using assembly`, `#Requires` or `Import-DscResource`. Quoting the word
`#Requires` alone does not trigger that check.

While a Claude approval is pending, type a text reply to decline that request and give feedback
directly to the agent that asked, including a subagent. Other pending requests stay unanswered.

Antigravity uses its own permission policy for each mode. Scient still shows any approval or
question the official agent sends in **Full access**. A remembered approval is available only
when the agent offers it for that action. Fixed-choice questions require one of the offered
answers and do not accept custom text.

Overleaf sync adds no permission of its own: an agent links, syncs and settles Overleaf conflicts
under the mode chosen here, like any other tool. See [Overleaf](overleaf.md#agents).

## Choosing a Mode

Use **Full access** for work in an isolated worktree, reproducible analysis
environment, or other project where unattended commands and edits are expected.

Use **Supervised** when working with irreplaceable data, an unfamiliar workflow,
external systems, or any project where an unwanted command or edit would be
expensive.

**Auto-accept edits** suits refactors where the edits are the point and you only care about the
shell commands.

## Provider Behavior

Each provider maps these modes onto its own approval and sandbox controls. Some
providers cannot support every mode exactly and fall back to asking. The labels
above describe the behavior Scient requests; a provider can still ask for an
additional approval when its own safety rules require one.

If Claude stops because a rule or its own review blocked an action, the thread shows
**Needs you** until you open it. A delegated thread sends the reason to its parent.
A refusal by your own hook or a file path rule appears as a failed tool call.

Codex, for example, translates the mode into its approval policy and sandbox level.

Kiro offers only **Supervised** and **Full access**. In **Supervised** Kiro also asks you to
review a turn's file changes. See [Kiro permissions](./providers-kiro.md#permission-modes).

GitHub Copilot reads files in the workspace and runs commands it considers read-only without asking,
in every mode. See [GitHub Copilot permissions](./providers-copilot.md#permission-modes).

Mobile offers the same four modes with the same labels and descriptions.

Antigravity's native `/plan` command requests a plan. It does not change the permission mode.
Scient's separate Plan mode control is not available for Antigravity. See
[Antigravity](./providers-antigravity.md) for setup and thread limits.

## Remembering Scient tool approvals

When Codex asks to run a built-in Scient tool, such as starting a delegate, choose **Always allow in this project** to remember your approval for that tool and Codex instance. New threads in the same project use the saved approval.

Open **Settings → Providers → Scient tools** to revoke an approval. On mobile, open **Settings → Threads → Scient tools**. **Reset all** clears the approvals shown by your current filters.
