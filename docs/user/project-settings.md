# Settings and project overrides

On web and desktop, the "Applying settings for …" sentence at the top of Settings pages picks
the project and environment a change applies to. Pages that only hold device preferences, such as
Appearance, don't show it. They start at **All projects** and **All environments**
and stay selected as you move between categories or search for a setting.

Preferences saved on this device, such as appearance, confirmations and browser profiles, ignore
the environment selection. On the Browser and Labs pages they are read-only while a project is
selected, though browser profiles can still be added, renamed and removed. Everything else is
stored on a server. Choose one environment to edit its settings, or leave **All environments** to
edit every connected environment at once. Offline environments keep their current values; this is a
bulk edit, not a synced global default.

Choose a project to override settings for it on the selected environments. A layers icon beside
each server row's title shows where the value comes from: the built-in default, the environment,
or a project override. Click it to see that chain on every selected environment. An override can
be reset to inherit again. Settings that cannot be overridden by a project are shown read-only
while a project is selected.

When the selected environments disagree, the control shows **Mixed** in place of a value and the
layers icon turns amber. Picking a value applies it to every selected environment.
Open the layers menu to see which environments use each value. Choose **Apply
to all** beside a value to copy it to the other connected environments. A
computer that lacks the chosen model keeps its current selection.

Changing an environment value never touches a project's own override. When projects override the
setting you are editing, the layers icon counts them and the chain lists each one with its value:
click a project to jump to it, or **Reset all** to make those projects follow the environment
again.

Providers and diagnostics are per machine: they show one environment at a time, the primary
one until you pick another. Every other setting fans out to the selection.

With a project selected, a provider's switch in **Settings → Providers** turns it on or off for
that project only, in either direction: a provider off on the machine can be used in one project,
and one on everywhere can be kept out of another. That project's model pickers follow the switch,
and no new turn there can start on a provider it turned off, including queued messages and
follow-ups from delegated tasks. A turn already running when the switch flips finishes. A delegated
task's result still lands in its parent thread, which sees it on its next turn. Reset returns the project to the
machine's setting. Every other provider setting stays per machine.

On mobile, open **Settings** and use the filter in its header to choose connected environments
and a project. The filter stays available in server-setting pages. With **All projects** selected,
the server-setting pages, such as Threads, Source Control & Issues and Worktrees, edit the selected
environments' defaults. Choosing a project edits its overrides on the selected
environments. Use **Use defaults** in a page to remove that page's project overrides.
Open **Settings → Projects** to rename the project across its selected
connected checkouts and see where those checkouts live.
Settings that are environment-wide stay read-only while a project is selected. When selected
targets disagree, a control shows **Mixed** until you choose one value. Appearance, keyboard,
and other phone-only settings ignore the filter.

Choosing another provider or scheduled task within the same scope keeps the page in place.

## Projects with several repositories

A project covers every repository inside its folder, and any folder you add under **Settings →
Projects → Repositories**; see [Projects with several repositories](multi-repo-projects.md).

## Pin and archive projects

Pinned projects come first in the project pickers: the project picker on a new thread, the
new-thread list, the command palette, the sidebar project filter, and mobile. In the boring
sidebar, pinned projects get the top folders, even with no active threads. Pin or unpin a project
from its row in any of those lists, or press the thread pin shortcut (`mod+shift+p` by default) on
the highlighted row. **Pin project** in the command palette and **Settings → Projects** work too.
A list keeps its order while it is open, so a new pin moves up the next time you open it.

Archive a project you are done with in **Settings → Projects**. It leaves the project pickers.
Its threads, settings, and files stay as they are, and archived projects still show in the
Settings project list, marked **Archived**. Choose one there and select **Unarchive** to bring it
back. On mobile, both are in **Settings → Projects → Organize**.

A project on several machines must have every machine connected to pin or archive it.

## Prepare a worktree sooner

Turn on **Settings → Worktrees → Fast worktree checkout** under **Advanced** on web and desktop. On Windows and Linux,
Scient prepares a worktree as you type your first message and removes it after five minutes
if you leave the draft unsent. On a Mac with Git 2.42 or newer, Scient can copy from a local
cache using APFS. It uses a regular checkout across drives and for sparse checkouts, Git LFS
and repositories with filters.

## Worktree branch names

In **Settings → Worktrees → Worktree branch naming**, choose a static prefix,
a model-selected semantic prefix such as `feat/` or `fix/`, or custom instructions
for the complete name. The static prefix defaults to `scient/`; a trailing slash is
optional, and an empty prefix adds nothing. Invalid characters in a static prefix
are replaced with hyphens. Custom instructions are appended to
the naming prompt and can specify issue IDs, namespaces, and casing.

With a static prefix, a thread you renamed, or a delegated task with its own title, gets its
branch name from that title at once, without waiting for a model. A title that only repeats the
start of the message, or that has letters outside the Latin alphabet, is named the usual way.

These settings apply to automatically named new worktree branches. Select a project
to override its environment defaults. Worktree directories keep their original names.
If generation fails, or a custom name is invalid or already taken, the temporary
branch name remains.

## Schedule a task

To repeat a prompt on web or desktop, open **Settings → Scheduled tasks**
and choose **New task**. Check **Runs on**, choose the project and workspace,
and give the task a name. Pick a model and a schedule, then choose **Create task**.

For example, try this prompt with a weekly schedule in a project that has
a folder called `Notes`.

> Review the notes added or changed in the last seven days. List open
> questions and link to the note behind each one. Leave the files unchanged.

Use **Run now** to try the prompt. It runs the task immediately, including
any actions you requested. It skips the [gate script](#skip-a-scheduled-run-when-there-is-nothing-to-do).
For work with several stages or an approval step, see [Workflows](workflows.md).

## Quiet scheduled runs

When a scheduled check finishes successfully without a reply, Scient settles the thread
without sending a completion alert. A pinned or snoozed thread, one watching a pull request,
or one waiting for work or a response stays where it is. The same applies if you turned off
automatic settlement. An earlier unread report in that thread keeps its **Done** marker.

## Scheduled tasks on mobile

Open **Settings → Scheduled tasks** to create scheduled tasks or manage existing
ones across your connected environments. Use the settings filter to narrow the
list by environment or project. Each task runs on the environment you choose,
using its project, model, and workspace settings. Fixed-time schedules use that
environment's time zone, which may differ from your phone's. Choose **Once**
to run a task a single time at a date and time in your own time zone. If the
environment is offline then, the task runs when it is back.

Under **Destination**, choose where runs go. **New thread each run** keeps every
run separate. The two one-thread choices start a thread on the first run and post
later runs there: one continues the same conversation, the other starts each run
in a fresh session that doesn't see earlier runs, so the thread stays readable
without the agent's context growing. To move a one-thread task, pick another
thread in its project under **Destination**. Moving such a task to another
project starts a new thread there on its next run.

When runs continue a conversation in one thread, **Delivery** sets how each run reaches it.
**Queue**, the default, waits for the current turn to finish. **Steer or start** reaches an agent
that stays in one long turn: it sends the prompt into the active turn when the agent can take it
without interrupting work, and queues it during approvals, questions, compaction, or a paused
queue. Either way, a run starts a turn when the thread is idle. Web and desktop show **Queued**
while the prompt waits.

Deleting a thread also deletes tasks that post into that thread. Tasks that start
a new thread on each run survive deletion of their previous threads.
An archived thread refuses messages, so a task that posts into one stays on and fails
each run until you unarchive the thread or pick another destination. To set a task's thread
aside without breaking it, settle the thread; see [Settle or archive](thread-sidebar.md#settle-or-archive).

You can edit, pause, resume, run immediately, or delete a task from the list.
Webhook tasks only run when their URL is called, so they can't be run
immediately.
Leaving an edited form asks before discarding unsaved changes.

## Skip a scheduled run when there is nothing to do

In **Settings → Scheduled tasks**, enter a command in **Gate script**. For
example, `test -f ready.txt` on macOS or Linux starts the agent only when
`ready.txt` exists. The command runs on the task’s environment in the existing
worktree or project folder. It uses `/bin/sh` on macOS and Linux and `cmd.exe`
on Windows.

A zero exit code starts the task. Any other exit code skips that run. The
command has 60 seconds to finish. Running the task yourself bypasses the
check. Webhook tasks have no gate script.

## Webhook automations

In **Settings → Scheduled tasks**, choose **On webhook**
as a task's schedule to run it whenever another service calls its URL, such as
GitHub on a new pull request or a CI job that failed. After you save the task,
copy its URL from the editor. Scient does not provide a public URL: the editor
builds the URL from the address this device uses to reach the environment, or
shows only its path when that address is unknown. A sender must be able to
reach that address, for example over Tailscale or your own proxy; see
[remote environments](remote-access.md).
**Rotate** replaces the URL and the old one stops working.

The prompt decides what the agent sees. Placeholders pull values out of the
request: `{{body.path}}` for a JSON or form field, `{{headers.name}}`,
`{{query.name}}`, `{{body}}` for the raw body, and `{{request}}` for everything.
For example, `Review this PR: {{body.pull_request.html_url}}` sends only the
pull request link. A placeholder with no value is left empty.

Each value reaches the agent wrapped in `<webhook-data-…>` tags and marked as
untrusted request data. This helps the agent tell it apart from your
instructions, but it doesn't guarantee the agent ignores what the text says.
Inside a value, every `$`, other currency sign and `@`, and a `/` that starts
a lone word, gets an invisible character after it, so mentions like `$skill`,
`@file` and `/command` don't act. Text copied from a value, such as an email
address or a command, carries that character too. Without a signature, anyone
with the URL can start a run with any content. A signature only proves which
service sent the request: a GitHub payload still carries text written by any
GitHub user.

For GitHub, turn on **Require signature**, keep the header
`x-hub-signature-256`, hex encoding and the `sha256=` prefix, and enter the
same secret in the repository's webhook settings with content type
`application/json`. Requests without a valid signature are rejected. Set this
up on desktop or web; mobile keeps an existing signature check but can't turn
one on.

To run only for some requests, add **Filters**. Each one tests a value named
like a placeholder, without the braces, such as `headers.x-github-event` equals
`pull_request` or `body.action` is one of `opened, reopened`. A task runs only
when every filter matches; other requests are answered normally, logged as
**Filtered** with the first filter that failed, and start nothing. Values
compare as text, and a value that is an object or a list only passes
**exists**. Separate **is one of** values with commas; a value can't contain
a comma or start or end with a space.

To suppress repeated deliveries, set a **Duplicate request key** template, such as
`{{headers.delivery-id}}`. The same key is ignored for seven days per task.
To combine a burst, set a **Coalesce key**, such as `{{body.id}}`, and a window
of 10–3600 seconds (120 by default). One run uses the latest body, headers,
and query when the window from the first delivery closes; later requests
do not extend it. Pending windows survive a server restart. Keys must contain
request placeholders; if any placeholder is missing, or the render is empty,
that key's rule is skipped. Clear the templates to turn dedupe off.

Duplicate and coalesced log entries share a limit of 10 per task per minute.
Additional deliveries are accepted without a log entry, and coalesced deliveries
always replace the persisted payload. Coalesced updates count toward a separate
60-per-minute validation limit; exceeding it receives HTTP 429.

On desktop and web, pick **Deliveries** from a task's menu to see recent
requests and the prompt each one produced.

If the environment is offline, the sender gets an error and nothing runs;
redeliver from the sender, such as GitHub's **Recent Deliveries**, once it is
back. To skip requests that waited too long, set **Skip requests older
than** on the task.

## Defaults and inheritance

Threads contains the model and workspace for new threads. Browser controls agent browser
access. Source Control & Issues contains automatic pull, the default pull request merge method and text
generation. The same rows edit environment defaults or project overrides depending on the
project crumb.

The Projects category, under Code, holds the project's name, icon, actions,
checkouts and removal. Actions belong to a project: editing them creates the project's own list
on each selected environment, and reset returns to the environment's shared list. A project's
`t3.json` actions can be imported there. When a project has several checkouts on one environment,
choose one in the scope line at the top to see or change only that checkout's settings.

Settings a repository can also declare in `t3.json`, such as the workspace for new threads,
resolve in one order: a project override, then the environment setting, then `t3.json`, then the
built-in default. Leave a setting on **Inherit** to let the next tier decide.
Browser access changes apply when an agent session next starts.

New worktrees initialize git submodules recursively. If that step is slow because the repository
declares many nested submodules, set **Submodules** in **Settings → Worktrees** under Advanced (with the project
selected to override it there) to **Top level only** to stop at the ones the repository declares
itself, or **Skip** to leave them for a setup script. It resolves in the same order as the
workspace default: a `"worktreeSubmodules"` value in the `t3.json` of the branch being checked out
applies when the project and environment are both on **Inherit**.

New worktrees check out every file. For a large repository, set `"worktreeSparsePatternsPath"` in
`t3.json` to a repository-relative file of git sparse-checkout patterns in non-cone syntax. New
worktrees then check out only the matching files, before any other file is written. Both files are
read from the branch being checked out, so the patterns can leave out `t3.json` and `.gitmodules`.
If the pattern file is missing, creating the worktree fails instead of checking out everything.
Submodules still follow **Submodules** above, also under excluded paths; set it to **Skip** to leave
them empty. The first sparse worktree turns on Git's `extensions.worktreeConfig` for the repository.
This needs Git 2.35 or newer.

## Worktree location

New worktrees go in the `worktrees` folder of the Scient home directory (`~/.scient-next` by default). To put them somewhere else,
such as another drive, set **Settings → Worktrees → Worktree location** to an absolute path like
`D:\worktrees` or `~/worktrees`. The setting is per machine. Existing worktrees stay where they
are, and cleanup covers both the default folder and the custom one.

## Fast worktree checkout on macOS

Turn it on for each Mac in **Settings → Worktrees → Fast worktree
checkout**. Scient then keeps a few recent checkouts of each repository in the `caches` folder of
the Scient home directory. A new worktree is cloned from one of them with APFS copy-on-write, which is
about twice as fast as writing every file and makes the first `git status` in it fast as well.
Turning it off deletes the cache.

The first worktree of a repository uses Git's normal checkout and fills the cache. It needs Git 2.42
or newer. Git's normal checkout is also used for worktrees on a different drive from the Scient home
directory, sparse checkouts, repositories whose attributes use filters such as Git LFS, and
repositories whose checkout settings changed.

## Storage cleanup

Open **Settings → Worktrees → Cleanup** to enable automatic cleanup on one machine or all connected
environments. Policies are off by default and run on the server at startup, when changed, and
hourly. Offline machines keep their existing policies.

Select a project to set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.
Inherit follows each machine's rules; Off keeps that project's worktrees until you remove them
manually. Custom applies separate worktree rules to the selected project or checkout. Browser
captures and log retention remain machine-wide.

Worktrees can be removed after a chosen number of inactive days, after a thread settles, after
merging, or when they have no commits beyond the default branch and their thread is settled or
archived. Set settled retention to 0 days to remove a worktree at the next cleanup after
settlement. In repositories without remotes,
unchanged-worktree cleanup compares against the branch checked out in the project workspace;
if that checkout has a detached HEAD, the worktree is kept. Only Scient-managed worktrees are
eligible. Active sessions, shared worktrees, uncommitted changes, and ignored files other than
`node_modules` prevent removal. Branches and thread history stay; starting another turn recreates
the checkout.

When a worktree is due but stays because of its local changes, cleanup still removes its Git-ignored
`node_modules` folders, which you can install again. Every other file stays. An install that would
free less than 50 MB stays too. The thread shows a notice; your setup script does not run again, so
reinstall before you continue there.

Merge cleanup requires a merged pull request whose commits are included in the remote default
branch. A squash or rebase merge on GitHub also counts when the pull request targeted the default
branch and the worktree is still at the pull request's last commit.

Send another message in a cleaned-up thread to recreate its worktrees. Each checkout returns
to its previous branch or commit. If the project uses a custom layout command, it rebuilds
all checkouts on the thread’s branch.

Enable **Delete worktrees with deleted threads** to remove safe worktrees after their last
thread is deleted, including archived threads and worktrees left by earlier deletions. The
server waits for sessions and terminals to stop and retries skipped worktrees after restart.
Existing prompts for deleting a worktree manually remain available when this policy is off.

Choose **Delete now** in **Settings → Maintenance → Cleanup** to run the enabled rules
immediately. The latest results show which
worktrees were removed or kept and why, plus any failures.
Results also list folders in the worktree folder that no thread uses, with their sizes; cleanup never removes them, so remove them manually if you want.

The inactive and settled retention periods also apply to the folders of
[threads without a project](./thread-sidebar.md#threads-without-a-project). Those folders are not
Git repositories, so their files could not be recovered: a folder is removed only when it holds
nothing but `node_modules`. The thread stays, and its next turn starts in a new, empty folder. A
folder is also kept when it has a Git repository anywhere inside it or when its thread has an enabled
scheduled task. Folders that no thread uses are listed here too.

Browser captures and rotated logs have separate retention periods in **Settings → Maintenance**. Expired capture links stop
working. Current logs, message attachments, and browser profiles are kept.

## Overleaf links

**Project Settings → Overleaf** lists this project's folders linked to Overleaf, each with
**Sync now**, **Open in Overleaf** and **Unlink**. New links are made from the Files bar; see
[Overleaf](overleaf.md).

## Manage project skills

Open **Settings → Extensions → Installed → Skills**. Under **Project skills**,
select the project to see valid skills in the checkout's `.scient/skills`
directory. Choose **Agent access** to let the agent select a matching skill
or **$name only** to require explicit selection in the composer. Switch it off
to hide it from future turns. These choices apply across the project's
worktrees. Each worktree uses the skill files in its own checkout.

Project skills are project-owned instructions, not installed add-ons. Scient
validates them before use but does not rewrite them or grant them extra tools
or permissions.

## Customize a project icon

Scient selects a project icon automatically. It checks `t3.json`, common favicon and app icon
paths, and icon links in project HTML files. If it does not find an image, it chooses a built-in
icon from the saved project name. In web and desktop, this icon stays the same when the sidebar
shows a repository label such as `owner/repo`.

To choose a different icon or emoji:

1. Open **Settings** and select **Projects**.
2. Select the project.
3. Next to **Project icon**, select **Choose icon**.
4. Search the full Lucide icon set and choose a color, or switch to **Emoji** and choose or paste
   an emoji.

To use an image from the project instead, select **Choose file**, search for an image, and select
it.

Scient supports SVG, PNG, ICO, JPEG, GIF, AVIF, and WebP files. The selected path applies to
each checkout in the project group and appears on your connected clients.

To use automatic detection again, select **Automatic**.

## Open a browser preview from a project action

Project actions that start a website or application can open it in Scient's Browser automatically:

1. Open a thread or new-thread draft in the project.
2. Use the project-action controls in the top-right thread header. Select **Add action**, or use the
   settings control beside an existing action to edit it.
3. Enter the development command and its **Preview URL**.
4. Turn on **Open Browser automatically when you run this action**.

When the action starts, Scient opens the Browser. Localhost preview URLs wait
for the configured server to become ready instead of showing an immediate
connection error. Running the action again focuses an already healthy matching
browser tab. If you leave or navigate the Browser while Scient is waiting, it
does not take focus back later.

Automatic preview is available in the Scient desktop app. Other clients still run the action but do
not open the embedded Browser. Actions that run automatically during worktree creation start on the
server and do not currently trigger this client-side Browser opening.

Local preview checks use the configured URL and its declared HTTP or HTTPS protocol. Scient does
not send web requests to arbitrary listening ports, including processes launched in its terminals:
a Python kernel or database may use a non-web protocol. For a server started elsewhere, enter its
URL in the Browser, or configure it as a project action's Preview URL. Printed terminal URLs and
recent browsing history do not by themselves enable background probing.

Choose **Monogram** in the icon picker to set one or two letters or numbers and a color.

When no image is found, web and desktop show a two-character monogram with a color
from the icon palette, derived from the saved project name. For example, `Nebula` becomes `NA`,
`Silver Orchard` becomes `SO`, and `M7 Forge` becomes `M7`. A name that starts with a Chinese,
Japanese, or Korean character uses only that character, so `健康顾问` becomes `健`.

## Keep the default branch current

In **Settings → Source Control & Issues**, turn on **Automatically pull** to keep the default-branch checkout current.
Choose an environment to set the default or a project to override it.
Scient checks in the background and when the server starts. It uses the branch's configured
upstream and only performs a fast-forward pull when the checkout has no working-tree changes,
untracked files, or local commits. Scient also skips the pull if it would overwrite an ignored local file.
On mobile, use **Settings → Source Control & Issues** to change selected environment defaults or project overrides.

The pull is skipped if the checkout is on another branch, has no upstream, or contains local work.
Pull failures do not prevent the server from starting.
