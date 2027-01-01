# Organizing threads

A thread is one conversation and its continuing work history inside a project.
Use separate threads for separate questions or outcomes so their instructions,
results, and follow-up work remain easy to find. You can run several threads in
parallel; use an isolated worktree when simultaneous tasks should not edit the
same project files. Threads in the same checkout share its branch, so Scient
refuses a branch switch there while one of them is working.

Pin a thread from its context menu to keep it in the pinned section above your active work. On web
and desktop, you can also pin it from the pin button that appears when you hover or focus its card.
`mod+shift+p` pins or unpins the thread you have open. Pinned threads are shown independently of
their project, including when you connect to more than one environment.

To require confirmation before unpinning, enable **Settings → General → Unpin confirmation**. The
confirmation applies to the sidebar controls, thread menus, and the `mod+shift+p` shortcut.
On web and desktop, **New thread** opens the project picker when you have more than one
open project in the default or project-grouped sidebar. Archived projects don't count. **Shift-click** to start in
the current project, or use a project's own new-thread action. A new thread keeps your last mode.
See [how Scient chooses a model](./composer.md#model-defaults).
Its branch and workspace mode come from your configured defaults. To continue in
an existing worktree, use **New thread in this worktree** from the branch toolbar.
A worktree needs a commit to start from. In a Git repository with no commits, no
branches and no remote, a thread or scheduled task set to use a new worktree works
in the project folder instead, as it would in a folder that is not a Git repository.
The sidebar's **New thread** button asks which project to use even while the sidebar is
filtered to one project, so **Add project** stays one step away.

Pinned threads still move to **Settled** when they become inactive. They also move when their pull
request merges if **Auto-settle merged threads** is enabled.

Each server owns its automatic settlement settings and checks them even when no web,
desktop, or mobile client is connected. By default, Scient settles threads after seven days without
activity; settling when a pull request merges is available but off by default. An eligible idle
thread also settles when its pull request closes. An open pull request blocks inactivity settlement.
Active work, pending input, and live background work keep the thread active. Scient settles from a
closed or merged pull request only when its timestamp is not older than the user's latest activity.
If that timestamp is not available, the inactivity rule still applies. A manual un-settle also keeps
the thread active. An agent that merges a pull request, or is woken by its merge or close, can keep
the thread open while work or a question for you is left.

**Settled** lists threads by when their work finished, newest first. A thread you settle yourself
sorts by the moment you settled it. A thread that settled on its own sorts by its last message or
turn, not by when the server noticed it was inactive.

Scient keeps ordinary work attached to a project. Development scratch conversations use the candidate-owned isolated scratch workspace; they do not restore the retired Quick Chat workspace.

Change these rules in **Settings > Threads**. The change is written to every connected environment
whose server supports shared settings. An environment that is offline or needs a server update
keeps its old value and does not appear in mismatch warnings. When a connected environment whose
server supports shared settings holds a different value, **Settings > Threads** shows a warning
that names it. Choose **Apply to all** to write your current values to the environments named in
the warning. The same applies to the new-thread workspace mode and the source control writing
style.

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next** (web/desktop): Press the same shortcut in an existing idle thread to send and open the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.

To send the same prompt to several models on web or desktop, **Shift-click** models
in a new thread's model picker to add or remove them. A regular click returns to a
single model. Choose a base branch and send. Each selection starts a separate thread
and worktree while you stay in the new thread composer. This requires a Git project.

On mobile, **New thread** starts in the current thread's project, or else in the
last project you opened or chose on that device. If neither is available, the
project picker opens. Turn off **Settings → General → Use last project** to
choose a project every time.

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and attach them to its composer.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. Choose the destination in the project picker. On web and desktop, dropping a thread on another
project folder puts that project first in the picker. The conversation keeps its link. Its side chats, subagents and their scheduled tasks move with it unless you delegated work to another project.

You can ask an agent to delegate a task to another project on the same machine. The task runs in that project's folder or in a separate worktree based on its default branch. It stays in that project when you move the parent thread. Deleting the parent or removing its project also deletes the delegated task.

Wait for any active side chats or subagents to finish. A subagent with its own worktree blocks the move. The next message runs in the destination project folder. Files stay in
the folder where you left them.

If a turn fails because its workspace folder is missing, Scient pauses sending and shows recovery
options at the end of the conversation. If you restore the folder yourself, use **Check again** to
re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the
  project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes
  that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by Scient. Use
  **Move to project…** when you want to attach it to a project again.

## Keep the computer awake

**Settings → Maintenance → Keep awake while agents work** is on by default.
It keeps the computer running the agents awake while they work. Closing the
laptop lid can still put it to sleep. To cover one thread with the setting off, right-click it and choose **Keep computer awake until done**. That
choice ends by itself about a minute after the thread and its subagents finish, and
it covers the thread's next run if nothing is running yet.

Work includes a run, an agent still working in the background, or a command left running, such
as a dev server, so stop those to let the computer sleep. The computer can sleep while
a thread waits for an approval, an answer or a secret, watches a pull request, or waits
for a usage limit to reset, even if it has a background command running. A run that has
lost its provider session stops counting, and a process the agent detached itself, such as
with `nohup`, isn't seen at all.

The screen can still turn off, and closing the lid or choosing Sleep still puts the
computer to sleep. Windows laptops with Modern Standby can end the request on battery a
few minutes after the normal sleep time. Threads on another computer keep running while
this one sleeps, so they aren't covered, and neither are threads in a WSL backend yet.

## Pin and reorder threads

A settings change affects future settlement and does not reopen a settled thread. Settings saved
by older clients on one device no longer control this behavior.

When you un-settle a thread, it returns to the top of the active list so you can find it right
away. Its timestamps do not change. Other threads keep their positions.

Right-click a pull request link in a thread and choose **Link to thread** to show that pull request
in the sidebar. The thread settles when the linked pull request merges if **Auto-settle merged
threads** is enabled. Right-click the same link and choose **Unlink from thread** to remove it.

On web and desktop, unpinning, settling, snoozing, and archiving a thread each show
a notification with **Undo** for five seconds. Undo restores the thread's previous
state, including its pinned position, and reopens an archived thread you were
viewing. Discarding an unsent draft from the sidebar works the same way: Undo brings
back its text and attachments. `mod+z` triggers the most recent Undo, even from the composer; see
[Keybindings](./keybindings.md#commands).

On web and desktop, you can also drag files from your computer onto any thread row:
the thread opens and the files are attached in its composer, ready for
your next message. The same per-message file limits apply as when attaching
files directly; see [Attach files](./composer.md#attach-files).

On web and desktop, pinning or unpinning a thread keeps the sidebar at your current
scroll position instead of following the thread to its new place in the list.

Pinning does not prevent automatic settlement. Settling a thread removes its pin.

On web and desktop, drag a thread between sections to change its state. Drag a thread up into
the pinned section to pin it at the spot you drop it; drag a pinned thread down into the active
list to unpin it. Dragging a thread onto the **Settled** header settles it, and dragging a settled
thread into the active list un-settles it. A snoozed thread can be dragged out of the snoozed
shelf, which wakes it, but threads cannot be dragged into the shelf because snoozing needs a wake
time. Dragging a pinned thread out of the pinned section does not ask for unpin confirmation.
Pinned and active boundary labels appear only while dragging, without moving the rows. The
other rows slide aside to show where the thread will land. When you cross into another section,
the dragged thread shows the action the drop performs, with its icon: **Pin**, **Unpin**,
**Settle**, **Un-settle**, or **Wake**. Its status and hover actions hide during the drag. A pinned
thread keeps its pin only while it stays in the pinned section; once it leaves, the badge takes
over. Reordering within the same section shows no badge. When there are no pins, drag to the top
edge to pin a thread. Section labels stay readable for the whole drag, and the section the
thread is over takes the accent color. Section labels also
identify empty sections and a collapsed settled shelf.

Drag within the pinned or active section to change its order. Other rows slide aside to show the
spot where the thread will land. Drops into either section keep the position you choose. On
mobile, open a thread's menu and choose **Arrange threads**. Drag a handle within or between
**Pinned** and **Active** to reorder, pin, or unpin. Drop onto the **Settled** divider to
settle a thread. The dragged card shows the action before you release it. Expand **Snoozed**
or **Settled** to drag a parked thread back into either live section. Each drop saves; close the sheet to return to the thread list.
**Move up** and **Move down** are also available in the thread menu. The server
saves the order, so it survives a refresh and appears on your other connected devices.

On web and desktop, the list also animates section changes made with thread actions such as
**Pin**, **Settle**, and **Snooze**. These transitions respect your system's reduced-motion
preference. While dragging, rows follow the insertion gap without replaying a second transition
after the drop.

New threads appear above the active threads you have arranged. Settling clears a thread's active
position, so using **Un-settle** returns it to the top. Pinning and snoozing preserve its active
position until you move it again. Automatic placement can bring active threads near the top without changing this saved
manual order, as described below. The settled shelf
continues to use the finished-work order described above.

If dragging is unavailable for one environment, update the Scient server running in that
environment. Pinned and active reordering require server support. Threads from older servers keep
their default order until the server is updated.

To generate a fresh title from the conversation, open a thread's context menu and choose
**Regenerate title**. While Scient is generating it, the action reads **Regenerating…** and cannot
be selected again. The option is hidden when the connected environment needs a server update.

To change how titles are written, add **Thread title instructions** in **Settings → Threads →
Text generation**, under Advanced, such as a length limit or an identifier to put first. They apply to new and
regenerated titles. Select a project to give it its own instructions. An empty project value
disables extra instructions for that project; clearing its override restores the environment value.
Older Scient apps cannot see project title instructions, so changing or resetting the project's
other settings there keeps them.

Agents connected through Scient can use the same server-owned metadata workflow to rename a thread,
regenerate its title, or link and unlink a pull request. These changes appear on web, desktop, and
mobile without requiring the originating browser to remain open.

## Keep active threads near the top

**Settings → General → Organization → Keep active threads near the top** is on by default.
One switch controls both the default Pinned and Active sidebar and Sections view. It applies
to the unpinned inbox in the default sidebar, and separately inside each section, including General.
An existing off preference stays off.
Working, Monitoring, unread Done, approval or input requests, failed sessions, and
unread Woke threads share one upper group. There is no priority between those states:
a thread joining the group goes below its existing members, above ordinary inactive
threads. Switching from Working to Monitoring or Done keeps its position. Pins remain
above both groups; Snoozed and Settled keep their existing shelves.

Opening a Done thread clears its unread status as usual but keeps its place while you
read. Three seconds after you leave, an inactive thread moves to the first inactive
position, below the upper group. Reopening it restarts that delay; new work cancels
it. Other newly inactive threads can subsequently land above it. A thread that worked
while the other view was showing, or while Scient was closed, takes its place there
the next time you see the list.

You can still drag threads within the inbox, within or between sections, and move whole
sections. A drop keeps the place you choose, with one limit: active work always gets the top back.

| You drag                                     | It stays there                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| An active thread within the upper group      | Until you move it again.                                                            |
| An inactive thread among inactive threads    | Until you move it again.                                                            |
| An inactive thread above active threads      | Until another thread becomes active; the upper group then forms above it again.     |
| An active thread down among inactive threads | Until it stops being active. Meanwhile, newly active threads still join at the top. |

For example, if you drag X above a working A, X stays there until B starts working;
then A and B sit above X. If you drag a working A to the bottom, a later working B
still goes to the top while A stays where you put it. Movement pauses during a drag
or native context menu.

When you are connected to several machines and one is offline or catching up, only
that machine's threads hold their last known places; threads on the other machines
keep moving. Its threads are rechecked when it is back.

Turning the setting off reveals the saved manual order and cancels pending movements.
Manual moves made while it was on remain saved. Turning it back on groups current
active threads at the top and lists the others by last activity, with threads you moved
kept below the thread they were under. The switch and
automatic positions belong to this client; section membership and manual order remain
shared through the server. Refresh preserves local positions, and revalidates current
status before moving threads. Filtering projects or collapsing a section never counts
as reading or removes a thread from its remembered position. The two views remember their
automatic positions separately.

When **Working section (beta)** is on, the default sidebar uses that feature's own ordering
instead. Automatic placement still works in Sections view. Search results keep their search order;
the mobile app keeps its existing behavior.

## Start a new thread

**New thread**, the row directly below search, starts a thread. It first asks which project to
use, with the current project first, so **Enter** starts there. Choose **No project** to start
in a scratch folder on the current machine. **Add project** sits above **No project** at the
bottom of the picker and runs the usual Add project flow before opening a new thread in
that project. When there are many projects, only the projects scroll; both actions stay
visible. **⌘N** works the same way. To skip the list and start in the current project, **Shift+click** New thread or
press **⇧⌘N**.

The small dashed chat button to the left of **New thread**, separated by a vertical
line, starts a chat without a project directly. Its tooltip is **Chat without a
project**. It appears when the current environment offers scratch conversations.

A new thread, and **Home**, which opens one in your most recent project, ask **What should we
work on?** The chip above the message box shows the project. Open it to search your projects,
**Add project**, or, where the machine offers scratch conversations, choose **No project**. Text
you have typed moves with the thread when you pick another project or **No project**; **Add
project** opens a fresh thread in the new project and leaves your text in this one.

### Threads without a project

**No project** opens the usual composer. Before sending, the project chip above the message box
lets you switch to a real project without losing the draft. The sidebar row and Add project flow
stay the same.

Scient creates one internal scratch project per machine and a separate plain folder for
each conversation under its data directory. Files, Library, Documents, and Compute use
that conversation's folder. Scratch conversations do not have Git branches, checkpoints,
or turn diffs. Deleting a conversation keeps its folder; moving a started scratch
conversation and its files into another existing project is not yet supported.

When the work grows into something real, pick **Turn into project** from the
thread's menu. The thread's folder becomes a project where it is, so nothing
moves and the agent keeps working in the same place. Other threads in that folder
move with it. Rename the project in its settings, and use **Initialize Git** to
get branch and diff controls.

The option is available on a connected machine whose configured scratch location is outside
Git. Git does not need to be installed: the server verifies its own scratch folders through
canonical filesystem paths and repository markers. Other detection or permission failures
leave the option unavailable. Dev candidates keep their profile inside the worktree but use a
separate persistent scratch location outside Git.

## Group threads into sections

On web and desktop, sections let you group related threads by topic, such as **To look at** or
**Research**, across projects. A thread belongs to at most one section. Sections only organize the
list: filing a thread never pins, settles, snoozes, or reorders it, and does not count as activity.

Right-click a thread and choose **Move to section…**, next to Pin, Settle and Snooze, to file
it. A picker opens with a search field: type to find a section, then press Enter or click it. The
current section is checked. **General**, which takes the thread out of its section, comes first,
then the sections by name; when there are many, the ones you used most recently lead the list.
If no section has the name you typed, choose **Create “name”** to make it and file the thread in
one step. With one project selected, the picker lists that project's sections; searching also
finds other projects' sections, under **Other projects**. A fork of a thread in a section starts
in the same section, and so does a thread that an agent in that section starts on the same machine. With several threads selected, **Move to section** files them together.
Each move shows **Undo** in the sidebar, and `mod+z` restores the previous section.

Click **Group by section** next to search to see the sidebar by section; the button stays
highlighted while it is on. Click it again to return to the default Pinned and Active layout. In the
Sections view:

- Each section lists its pinned threads first, then the rest in your arranged order. Threads
  without a section appear in **General**, which comes first until you move it. You can drag **General** like any section, but not rename or delete it.
- Snoozed and settled threads stay on their own shelves. A settled or snoozed thread keeps its
  section and returns to it when you un-settle or wake it.
- Drag a thread to a spot in any section to file it there at that position, or onto a section's
  header to file it at the top of that section, including an empty or collapsed one. Only a
  header that the drop would change is highlighted. Drag a section header to reorder sections, or
  drag a thread onto the **Settled** header to settle it. Dragging never unpins a thread.
- Click a header to collapse it. A collapsed section's arrow points right, and it still shows the
  thread you have open. A dot shows its most urgent thread state, in the project folder colors:
  needs you, failed, done but not yet opened, or working; a hollow ring means a thread is
  waiting. Hover the dot for the count of each. An open section's
  arrow points down and appears when you hover the header. Double-click a header to rename it.
- Each header's buttons start a **New thread in section** and open the section menu, which also
  offers **Rename**, **Move up**, **Move down**, and **Delete section**.
- With **All projects** selected, every section is listed, including empty ones, so you can drag
  threads into them. With one project selected, only that project's sections are listed: those
  holding any of its threads (snoozed and settled ones count), and empty sections created while
  that project was selected. A section holding threads from two projects appears under both, each
  time with that project's threads only.
- **New section**, after the last section, adds one at the end.
- With [thread groups](#thread-groups-beta) on, a group shows its heading inside the section. If
  its threads are in several sections, each section shows its own part. Drag the heading to move
  that part to another section or place. Drop a thread under a heading or between the group's
  threads to add it. Drag it elsewhere in the same section to take it out. A thread you move to
  another section stays in its group. Older settled threads this device has not loaded stay where
  they are when you drag a heading.
- Section names start with a capital letter, capitalized as you type. A first word that mixes case
  on purpose, such as _mRNA_ or _iOS_, is kept as written: paste it, or type it and then change the
  first letter back.

### Sections on several machines

Sections are stored on the machine that runs their threads, so every window and connected client
shows the same sections: the desktop app on that machine, the web app opened remotely, or Scient on
another computer connected to it. With one machine, as most people have, this is all you notice.

With more than one connected environment, such as your computer and an SSH server, each machine
has its own sections:

- A thread can join only sections of its own machine. The **Section** menu lists that machine's
  sections, and dragging a thread onto another machine's section does nothing.
- While sections from more than one machine are listed, each header shows its machine's icon
  after the section name; hover it for the machine's name. Two machines' sections with the same
  name stay separate.
- **New section…** for threads on several machines creates a section of that name on each. A
  section started from **New section** goes to the machine of the selected project; when more than
  one machine can hold it, the form lets you choose.
- **General** holds every machine's threads without a section. Each machine keeps its own order of
  sections and General's place among them. **Move up** and **Move down** step over that machine's
  sections, and a section dragged among another machine's sections returns to its own machine's
  group.

Before this, one section list served every environment. A thread on another environment that was
filed into that list now shows in **General**; file it again into a section of its own machine.
Update Scient everywhere you use it, since older versions still file every thread into one list.

### Organize sections from chat

Ask the agent to list sections, create or rename one, change their order, or move threads to a
section or back to **General**. Moving a thread keeps its pin, snooze, and settled state. The
section list shows where a section was created and which projects actually use it. Its active
count includes every non-archived thread that isn't settled, including pinned and snoozed threads.

Agents can move threads in any project, on this machine or a linked one. A chat's agent can't move
a thread that has more access than its own chat. A machine linked without full access can only
move threads it started. Creating, renaming, reordering or deleting sections also needs full access. Deleting a
section never deletes its threads: they move to **General**. Any agent with full access can undo the
deletion for 30 days, even from a new conversation or after restarting Scient, which brings the
section and its threads back.

### Removing empty sections

To remove sections you no longer use, turn on **Settings → General → Delete empty sections** and
choose how many days a section may stay empty (7 by default). It is off unless you turn it on. Each
environment has its own setting: choose an environment at the top of Settings to change only its
cleanup, or **All environments** to change every connected environment together. A section counts as
empty when no active, pinned, snoozed, or settled thread belongs to it; archived threads do not keep
a section. Adding a thread restarts the count, and **General** is never removed. Cleanup runs only
while Scient is open, and a device only judges a machine's sections after it has held that
machine's full thread list for a minute. It shows **Undo** when it removes a section.

Deleting a section never deletes conversations: its threads move to **General**, and **Undo** on the
confirmation brings the section and its threads back. If **Section** is missing from a thread's
menu, update the Scient server running that thread's environment. The mobile app does not show
sections yet; it keeps its usual layout.

## Fold working threads

Threads that are working or waiting on work they will resume from move into a collapsed
**Working** section below the active list.
That includes subagents, watched pull requests with checks still running, Claude monitors and
`sleep` timers, and background commands or other monitors the agent says it is waiting on. A dev server or other process an agent leaves running does not keep a thread
there. A thread returns to the top of the active list when it finishes, fails, or needs an approval or
answer. The Working section lists the thread you last sent work to first. Pinned threads stay in
the pinned section, and threads in a [group](#thread-groups-beta) stay with their group.

This is off by default. Turn it on with **Settings → General → Working section** on web and desktop,
or **Settings → General → Working section** on iOS and Android. Each device keeps its own
choice.

While this is on, a thread that returns from **Working** moves to the top of **Active**, and
the other threads keep their order. On web and desktop you can still drag a thread in **Active**
to change its position. Your saved order returns when you turn it off.

This belongs to the default Pinned and Active layout. Turn off **Group by section** to use it;
the Sections view replaces that layout and never folds threads into a shelf.

### Thread groups (beta)

Enable **Settings → Labs → Thread groups** for each machine. The setting belongs to the machine, so web, desktop, and mobile all follow it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and on different machines.

**Add to group** and **Move to group** hide a group once all its threads are settled. Reopen a thread to list the group again. Typing a listed group's name joins it. Typing a settled group's name creates a separate group.

- **Add threads** (web/desktop): Open a thread's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a thread out.
- **Add threads** (mobile): Long press a thread and open **More** (iOS) or **More → Organize** (Android). **Add to group** lists the groups to join and **New group…**, which asks for a name. When there is no group to join, **Add to group…** asks for a name right away. For a thread already in a group, **More → Group** (iOS) lists the other groups, **New group…**, and **Remove from group**; on Android, **Move to group** and **Remove from group** show.
- **Add several threads** (web/desktop): Select the threads and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the thread, or any selected thread, is already in a group.
- **Start a thread in a group**: Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or on more than one machine, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped threads. See [Group threads into sections](#group-threads-into-sections) for dragging in the Sections view.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started on a linked machine when both machines have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, on this machine and on linked machines. Ask one to organize your threads, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: On web and desktop, grouped rows follow your sidebar row settings and show the provider icon without the model name. On mobile, rows show only the details that differ between the group's threads.
- **Collapse a group**: Click or tap its heading. Groups in **Snoozed** and **Settled** start collapsed. On web and desktop, a collapsed group shows its most urgent thread status in place of the count. Mobile shows a status dot. Working and waiting threads take priority over unread results. The thread you have open stays visible. Each device remembers which groups you opened or closed.
- **Open the group menu** with **⋯** in the heading. You can also right-click on desktop and web or press and hold on mobile. Choose **Edit group** to change the name or icon, or ungroup the threads to list them separately.
- **Pin, settle, reopen, snooze or wake** the threads under that heading. If a group appears in several sections, each section has its own heading. **Unpin group** in **Pinned** is the exception. It unpins every pinned thread in the group across projects, including snoozed threads. They stay snoozed.
- **See more settled threads** with **Show more**. A count like **10+** means there are more to load. Each thread still has its own controls.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.
- **Snoozed groups**: A thread you add to a group whose open threads on that machine are all snoozed is snoozed with them, until the latest wake time set when it joins. Settled and archived threads do not count, and a thread that waits on you stays awake.

While the setting is off for a machine, its threads list as normal threads on every device, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads on several machines shows only the threads from machines that have it on.

Use web or desktop to drag threads or add several selected threads at once. Threads on a machine with an older server cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this device has not loaded.

### Group threads by project

Turn on **Settings → General → Boring sidebar (group by project)** on web, desktop or mobile to put active
threads in a folder for each project. Pinned projects come first. A project with no active
threads has no folder unless it is pinned or you pick it in the project filter. An archived
project's folder comes last and shows only while it has active threads. Click a folder to open or
close it. A closed folder shows how many threads it holds, and a dot when one of them
needs you. Use the pen button on a folder, or right-click it, to start a thread in that project.
You can reorder pinned threads above the folders. Snoozed and Settled stay below them. On web and desktop you
can drag a thread onto the composer to mention it or onto a project folder to move it.
Manual ordering of active threads and the Working section are off. Each device keeps its own choice.

On web and desktop, set **Settings → General → Project order** to **Manual**, then drag a project heading onto another heading to move the folder and its threads. Pinned projects stay above unpinned projects.

## Settle finished work

You can ask an agent to merge a pull request and keep the thread open. When the agent uses
Scient’s merge tool, the pull request stays linked and its merge won't settle the thread.
The inactivity rule still applies.

Choose **Settle thread** from its menu to move finished work out of the active list
without deleting the conversation. **Un-settle thread** restores it to active work
and prevents automatic settlement until new activity resumes the usual rules.
Manually settling an idle thread dismisses unanswered async questions without
sending an answer or restarting the agent. Settling also closes the thread's
terminals that wait at an idle prompt, and keeps their output. A terminal that
runs a command, such as a dev server, stays open unless its action has **Stop this action
when the thread settles** enabled in Settings > Projects > Actions. You can also set
`"stopOnSettle": true` on a `t3.json` action and import it there. Start the command through
that action so Scient can stop its terminal and child processes. Commands started through an
agent's own shell tools are managed by the provider.

You can settle or snooze a thread while its environment is offline. The thread shows
**Pending** (**Waiting to sync** on mobile), and the change is sent when the environment
reconnects. Undo, Un-settle, or Wake before then cancels it. If the thread changed there in
the meantime, the environment's state wins and your change is dropped. A thread with a
pending settle cannot be snoozed until it syncs.

If reordering is unavailable for one environment, update the Scient server
running there using the version guidance shown in the app. Older servers can still pin and unpin
threads, but do not understand synced ordering;
their pinned threads keep the default newest-first order below the ones you have arranged.

To reclaim disk space from settled work, turn on **Run in the thread's worktree when the
thread settles** for one of the project's actions, or set `"runOnSettle": true` on a
`t3.json` script, for example `cargo clean`. It runs each time a thread in its own
worktree settles, manually or automatically, even if a terminal there still runs a
command such as a dev server. Threads in the project's main checkout skip it. Its terminal
closes when the command succeeds and stays open when it fails.

On web and desktop, press a thread's **Settle** button and drag up or down to
settle every thread in that section between it and the one you release on.
The **Un-settle** and **Wake** buttons work the same way in their sections.
Press `Escape` while dragging to cancel.

By default, environments settle inactive threads after seven days and settle
threads whose pull request merged. A closed pull request can also settle an idle
thread. An empty thread's inactivity counts from when it was created.
Work in progress, pending questions or approvals, and background work the agent
is waiting on prevent automatic settlement. An open pull request does not prevent inactivity
settlement unless you turn on **Keep threads with a PR** in **Settings → Threads**,
but an old closed or merged pull request does not settle work you
resumed after it closed. Your own messages count as resuming, and so does a
message an agent sends with `scient_thread_send` or `scient thread send`. A turn that finished
background work or a pull request watch starts on its own does not.

To keep one thread out of the settled shelf no matter how long it sits idle, open its menu,
choose **Auto-settle behavior**, and pick **Never**. The current option is checked. Pick
**Follow settings** to return to the rules in **Settings → Threads**. While those rules are off,
a thread on **Follow settings** does not settle automatically either. Manual settle, snooze, and
archive still work while it is set to **Never**.

Change these rules in **Settings → Threads**.
They continue to run when your apps are closed. On web and desktop, choose an environment at the
top to change only its rules, or **All environments** to update connected environments together.
Mixed values show where the selected environments disagree. Mobile applies these
rules to connected environments that support shared settings. Offline environments
and older servers keep their previous values. Changing a rule does not reopen
already settled threads.

### Settle or archive

Settle is for work that is done for now. A settled thread stays in the sidebar's Settled
section and in search, and a message to it, from you, an agent, or a scheduled task, makes it
active again. Archive is for work you want out of the way. An archived thread leaves the
sidebar and search and shows only in **Settings → Archive**, where you can unarchive or
delete it. It refuses new messages, including ones from agents and scheduled tasks, until you
unarchive it. Removing a project deletes its threads either way.

A scheduled task that posts into one thread keeps running after you archive that thread, and
each run fails. Settle the thread instead, or move or pause the task in **Settings → Scheduled
tasks**.

## Link a pull request

The server finds the PR for each unsettled thread's saved branch, even when your
apps are closed. Settled threads keep their saved links. Update the server if
automatic branch links do not appear.

On web and desktop, right-click a pull request link in a thread and choose
**Link to thread** to select a different PR. Use **Unlink from thread** on the
same link to return to the branch PR, if one exists.
When you open, check out or link a pull request in a thread, merging or closing it can
settle the thread. This also applies to pull requests in the same stack. Unlink an
unrelated pull request to keep it from settling your work.

An agent that starts a separate thread to review a pull request can mark that pull request as the
thread's review. Merging or closing it can then settle the review thread, even when the review
runs in its own worktree. A forked thread keeps the pull request link but not the review mark.
Asking for a review in an existing thread, or an agent linking a pull request for context, does
not mark it.

## Resize or hide the sidebar

On web and desktop, drag the sidebar's right edge to resize it. Continue left past its minimum
width to preview hiding it, then release to keep it hidden. Dragging back right before releasing
shows it again and continues resizing.

Move the mouse to the middle of the left window edge to find a handle. Drag it right or click
it to show the sidebar again. Dragging back to the edge before releasing hides the preview
and leaves it hidden. The sidebar toggle and shortcut still keep it open.

## Panel motion

The main sidebar, right panel, and terminal drawer open and close immediately by default. Under
**Settings → Appearance → Motion**, move the **Panel animations** slider above 0 ms to add motion.
The duration can be set up to 400 ms. Clicking the preview replays all three panel transitions; at
0 ms, it snaps between the same open and closed states.

## Icon rail

On web and desktop, a column of icons runs along the sidebar's edge. At the top are **Home**,
**Library**, **Scheduled tasks**, **Extensions**, **Accounts & secrets** when your environment
supports it, and **Code review** when it supports pull requests or issues. At the bottom are **Cloud conversations** when available,
**Settings**, **Usage**, **Send feedback** in the desktop app, **Import conversation**, and your
Scient Connect account. **Library** opens My Library over the window, in a new thread without a
project; see [Open the Library](sources.md#open-the-library). **Code review** opens pull requests
or issues, whichever you showed last; switch between them with **Pull requests | Issues** at the
top of the page. On a wide window the rail stays at the window's edge when you collapse the
sidebar, and on a short window it scrolls. With the rail on, the sidebar can't be dragged quite as
narrow, so the thread list keeps room beside it.

While a Scient update is ready, **Update** takes the place of the Scient name at the top of the
sidebar. Updates for providers, other machines and Scient-managed runtimes show as a circle in the
rail above **Settings**; see [Update Scient](updating.md).

The rail is on by default. Turn off **Settings → Labs → Sidebar icon rail** to put these buttons
back in a row at the bottom of the sidebar. **Accounts & secrets** has no button there; open it
from **Settings**. Each device keeps its own choice.

## Filter the thread list

On web and desktop, **Projects** beside Search limits the sidebar to the projects you check. With
more than one environment, it also lists your environments under **All environments**: uncheck one
to hide its threads, drafts, and search results, and check **All environments** to show everything
again. Each device keeps its own choices, and a newly connected environment shows by default. If
you hide every environment that holds the project you picked, the filter returns to **All
projects**; when you uncheck every environment, Scient keeps that project and picks it again once
you show an environment that holds it. A dot on **Projects** shows while environments are hidden.

Click a project's name to show only that project. To combine several, click the icon or the circle
after it on each row you want, or **Shift-click** or **Shift+Enter** a row, then **Done**. A check
marks each chosen row. **All projects** clears the filter.

### Favorite threads

Star a thread to keep it in **Favorites**. Hover a thread and click its star, or choose **Add to
favorites** from its context menu; with several threads selected, the menu stars them all. A starred
thread shows a filled star; click it to remove the thread from favorites. Starring doesn't move a
thread: it stays pinned, active, snoozed or settled as before, and keeps its project.

**Favorites** sits below **All projects** in **Projects**. Choose it alone to show your starred
threads from every project. Add projects to it to show every thread in those projects plus your
starred threads elsewhere; a starred thread in a chosen project appears once. Search and section
lists follow the same selection. Starred threads that settled long ago are fetched when you choose
**Favorites**, so they still appear under **Settled**. Favorites are saved on this device and survive reloads, but they
don't sync to your other devices.

## Find threads

On web and desktop, press `Cmd/Ctrl+K` to open the command palette and search threads across
connected environments by title, branch, pull request, or project. Threads you open often or
recently rank higher, and for three weeks the thread you last picked for a query ranks higher when
you type that query again. Threads whose messages contain all your words appear below, under **In
messages**, and open at the matching message. Message search needs at least one word of three or
more letters, or two for Chinese, Japanese, and Korean. Put a search in double quotes, such as
`"missing position files"`, to find only titles and messages that hold those words together,
exactly as typed. On mobile, the thread list search also
lists message matches and opens them at the matching message; on an iPad with a keyboard, `Cmd+K`
opens the same palette.

## Environment icons

On web and desktop, when you have more than one environment, including saved ones that are
offline, a thread's card shows a small icon under its title for the machine it runs on: a server, a
cloud VM, a desktop, a laptop, a Mac mini, or a Mac Studio. The card shows the icon without the
machine's name, and with a single environment it shows neither. The thread's tooltip always names
its environment, and shows its branch and worktree folder when it has them. To tell two machines'
threads apart, give them different icons (see below). In the mobile app, where every environment
is remote, each row wears its machine so you can tell them apart at a glance. The same icon appears
wherever an environment is named: the thread tooltip, the command palette, the "Run on" picker, the
pull request server filter, the provider settings device tabs, and the environment lists under
**Settings → Environments**. On mobile it appears in the thread lists, the archive, the new-task
environment picker, and the Environments and storage settings.

Servers pick the icon themselves from the hardware they run on. A Mac reports its model, a Linux
machine reports its chassis type and whether it is a virtual machine, and anything without a usable
signal shows a generic server. To override it, open **Settings → Sharing & access** and choose an icon
for that environment; **Automatic** goes back to what the server detected. The choice is stored on
that server, so every device that connects to it sees the same icon.

## Environment artwork

Dev and Nightly environments can identify themselves with artwork at the top of the sidebar and in
the send button. Choose **Artwork**, **Version pill**, or **None** in Settings under environment
identification. Artwork is recolored to match each built-in theme. Custom themes use the **Version
pill** fallback because their colors are not controlled by Scient.

## Unread answers on the app icon

Scient's app icon shows how many threads have an unread answer: on the Dock on macOS, on the
taskbar button on Windows, and on Linux docks that support badges. It counts the threads the
sidebar marks unread, in every project, so reading a thread here or on another device lowers it,
and **Mark unread** raises it again. Several answers in one thread count once. Archived, snoozed,
and settled threads are not counted, nor are the threads agents start for their subagents. A
queued turn starting does not clear an earlier unread answer, and stopped or failed turns do not
add one.

Turn it off in **Settings → General → App icon badge**. On macOS, the badge needs notification
permission: macOS asks once, the first time there is something to show. If the count doesn't
appear, allow badges for Scient in System Settings › Notifications. On Windows, badges must be on
in Settings › Personalization › Taskbar. The badge itself sends no banner or sound.

The badge keeps updating while Scient is in the background or minimized. Closing the last window
pauses updates until a window is reopened; the last count remains. Quitting Scient clears it.

## Inspect agent work

**Limited** means the provider stopped on a usage or rate limit. The conversation
keeps the provider's explanation. Retry after the limit resets, or switch to
another provider instance.
Press **Resume** in an empty composer to continue a limited or interrupted turn
manually when the provider supports native continuation, or send a message to continue.
Do this when the provider reports no reset time, because nothing continues the turn on its own.
Queued messages stay saved while the limit blocks the thread. They run after
the continuation finishes. If the queue was held by a restart, resume it then.

When the provider reports a reset time, choose **Resume at reset** to schedule a
continuation. You can cancel it from the thread. Enable **Resume after
usage limits** in **Settings → Threads** to schedule limit stops by default.
The environment must be running when the reset arrives; it resumes overdue
continuations after a restart. Stopping the thread, sending a new message,
archiving, or settling it prevents a pending continuation from starting.
If the provider refuses the continuation right after the reset without giving a
new reset time, Scient tries again after 2, 5, and 15 minutes, and the thread
shows **Waiting to retry** in between. Choose **Cancel auto-resume** or stop the
thread to cancel the next try.

A delegated task can wait up to five minutes for a known reset. For a longer wait,
the parent thread gets the limit and reset time. Settling or archiving the parent
stops automatic retries for local subagents. An explicit **Resume at reset** on
the child still applies. Workflow steps follow the workflow’s retry settings.

Choose **Snooze until reset** to hide the thread until its allowance returns.
Snooze and auto-resume are independent: snooze alone wakes the thread without
sending a message; enabling both wakes and continues it. **Wake now** cancels
the snooze. Enable **Snooze until limits reset** in thread behavior settings to
snooze limit stops by default. Providers without a reset time offer manual
retry and the normal snooze choices.

## Tool details

On web and desktop, use **Agents** to follow work delegated to subagents. Click
a subagent there or on its conversation card to open it in the right panel,
beside the thread you are in. See
[Open a thread beside the one you are in](#open-a-thread-beside-the-one-you-are-in).
The right panel's **Subagents** tab lists the thread's subagents too. It opens by itself when
proactive panels are on, stays closed for the same subagents after you close it until a new one
starts, and you can always open it yourself.
On mobile, open a subagent from its conversation card or **Agents**. On iOS
layouts with an inspector, its thread opens beside the parent. Maximize it to
fill the screen; close the full-screen view to return to the parent and inspector.
To delete a finished subagent, open it in the main view and choose **Delete** from its
title menu. On mobile, press and hold it in **Agents** and choose **Delete**. It leaves
the lineage view too.

Stop on a thread also stops the subagents it delegated to.
Before archiving the parent, wait for its delegated tasks to finish or cancel them.

Subagent threads started by the agent can't take messages; message the parent
thread instead. When such a subagent needs an approval or an answer, the parent
thread asks for it.

Scient Agent groups show only their summary while collapsed. Expand a group for
compact member rows, then expand a member to inspect its full assignment and any
supplied result. **Open child thread** navigates to that member's child, separately
from its detail disclosure. An explicitly opened group stays visible as its
background children finish.

Native Scient child inspection contains the assignment and result the agent
actually supplied, not a reconstructed tool or thinking transcript. Missing
results remain unavailable; the member row and **Agents** panel show observed
progress, model and usage rather than borrowing those details from the parent.

Expand a tool call in the conversation to see its full command and output.
Summaries shorten shell wrappers and can still describe the latest call after it
finishes; the call's own result shows its status.

On web and desktop, the thread details card lists the web servers that the
thread's terminals or its Claude agent started, with their ports. A server the
agent started stays listed after the agent's turn ends.
Select a server to open it in the browser panel. **Stop** ends the server's job
and keeps the agent, the terminal, and Scient running. Stop needs terminal
access to the environment and is not available on Windows.

To choose what the thread details card shows, right-click the card or open
**Settings → Appearance → Thread details**. Hidden rows keep their keyboard
shortcuts, such as Open in editor and project scripts. **Reset to default** brings
back the standard rows. [Git actions](./source-control.md#show-git-actions) is hidden
by default on web and desktop.

## Open a thread beside the one you are in

On web and desktop, a subagent, a side chat, and a
[thread on a linked machine](remote-access.md#read-a-linked-machines-threads)
all open the same way. Click one to open it as a tab in the right panel, so the
thread you are in stays in view. Hold ⌘ (Ctrl on Windows and Linux) while you
click, or middle-click, to open it in the main view instead. With the keyboard,
Enter and ⌘/Ctrl + Enter do the same. Right-click for **Open in side panel** and
**Open in main view**.

To make the main view the place a plain click opens them, set **Settings → Chat →
Open subagents and side chats in** to **Main view**. The modifier then opens
the side panel.

From a tab, **Open in main view** at the top of the tab, or in the tab's
right-click menu, moves it to the main view. The bottom of the view depends on
the thread: a side chat or a subagent you delegated has a composer, a subagent
the agent started is read-only, and a thread on a linked machine is read-only
with **Connect to interact**.

Other thread links open in the main view as before.

On mobile these threads open in the inspector on layouts that have one, where
Maximize fills the screen, and full screen everywhere else.

## Pop a thread out into its own window (beta)

In the desktop app, enable **Settings → Labs → Thread pop-out windows**. Then choose **Pop out into window** from the thread's title menu, its right-click menu in the sidebar, or the command palette. You can also bind a key to `thread.popout`. The thread opens in its own window, so you can keep it on another screen while you work in the main window.

- A pop-out shows one thread with its thread details, terminal, and right panel. Files, diffs, pull requests, and commands you open or run there stay in that window. It has no thread list.
- To bring a thread back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the thread, and leaves the main window where it is. A running turn and open terminals continue.
- When you follow a link to another thread from a pop-out, its own window comes forward if it has one. Otherwise, the thread opens in the main window. A quote takes you to the quoted text in the window that shows it.
- New threads, Settings, and the command palette open in the main window. The pop-out stays open.
- A browser tab that the desktop app hosts stays in the main window. Its tab in the pop-out offers **Return to main window to view browser**. Side chats and other threads opened as right-panel tabs show again when the thread returns.
- Pop-outs close with the main window.
- To open a complete Scient window instead, with its own sidebar and side panel, choose **Open in new window**. See [Multiple windows](./multiple-windows.md).

## Side chats

A side chat lets you ask a question about a thread without adding to it. It starts
with what the thread knows, and the thread keeps working while you ask.

On web and desktop, start a message with `/side` or `/btw`, then your question.
You can also choose **Side chat** from the **+** menu in the right panel. The side
chat opens as a tab there, with its own composer. Side chats do not show in the
sidebar. Find one again under **Side chats** in thread details, where it opens
[like a subagent does](#open-a-thread-beside-the-one-you-are-in).

To ask about a passage, select text in an assistant message or a visual reply and choose **Ask in side chat**.
The quote joins the open side chat's composer, or a new side chat's when none is open; see
[Quote an assistant response](./composer.md#quote-an-assistant-response). Nothing is sent
until you send it, and the thread's own draft stays as it is.

A side chat works in the same folder as the thread and starts with the permissions,
model, and reasoning level shown in the thread's composer, including for its first
reply. Change them for an individual side chat in its composer. Later changes to the
parent do not change existing side chats.

A side chat moves with its parent. You can't move it on its own or detach it from the project. To take its conversation elsewhere, fork it from a response, then move the new
thread. The fork's **Context from** link points to the thread that gave the side chat its context.

To use what you learned, choose **Add to chat** at the top of the side chat, or type
`@` and a word from its title in the thread's composer. The thread's message gets a
link to the side chat, and the agent reads as much of it as it needs. This works
while the thread is busy, once you have sent a message in the side chat. An agent on
an external OpenCode server cannot read the link, so put the details in your message
instead.

Closing a side chat you never sent a message in deletes it. To delete one you used,
choose **Delete** at the top of the side chat. Deleting a thread also deletes its
side chats. Archiving a thread also archives its side chats and stops their work, and
unarchiving the thread brings them back.

On mobile, a thread lists its side chats above the composer. Tap one to open it and
answer its questions.

## Snooze until later

To change the choices in the snooze menu, open **Settings → Threads → Snooze options**.
Each option is a duration, such as 3 hours, or a time on a day, such as 9:00 PM
tomorrow. A weekday means the next one after today. Menus list the options soonest
first and hide a today option after its time passes. Saved with **All environments**
selected, the options apply to every connected environment, and the mobile app uses them too.

Choose **Snooze → Custom…** from a thread's menu to pick a date and time in your
local time zone, or a duration in minutes, hours, or days. Durations start when
you confirm; one day means 24 hours. On web and desktop, you can also snooze
several selected threads together. **Snooze → Indefinitely** keeps a thread snoozed until you
wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake
thread** to bring a thread back early.

A snoozed thread keeps working and stays hidden until its wake time, even while
its agent wakes itself for background work. It comes back early for an approval,
a new question, a failed run, or a message or answer you send. You can snooze an existing
question and answer when the thread wakes; the question stays unanswered.
