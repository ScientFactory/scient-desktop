# Work inside a project

Scient is designed for your AI to work inside a project, not only answer
questions in a chat. A project is the folder that contains the real work you
want help with: code, data, notebooks, papers, notes, figures, LaTeX files, or
other research material.

When you open a project, its conversations run in that project's selected
folder and environment. Depending on the provider, available software, and
permission mode, the AI can:

- inspect and search the project's files and structure;
- read, create, and edit files;
- run commands, scripts, tests, and analysis tools available in the
  environment; and
- examine the results and continue the work from what actually happened.

This is what makes Scient a working environment rather than a separate chat
window. Instead of copying fragments into a conversation, you can ask the AI
to investigate the actual project, run its workflow, update its outputs, and
keep the resulting files together.

For scientific work, a “project” does not need to be a software repository. It
can be an experiment folder, an analysis, a manuscript, a literature review,
or any other folder whose files belong together.

Opening a project does not automatically change every file or grant every
action. The AI accesses files and runs commands as needed for the task, subject
to the selected provider, environment, and [permission mode](permission-modes.md).
Use **Supervised** when you want to approve commands and file changes.

## Open or create a project

If you have no projects yet, you can type straight into the **No project**
draft on computers that support it. Use the picker above the message box
to choose a project or add one before sending.

Select **New project**, type a name and press Enter. Scient creates a folder
under **Scient Projects** in your home folder. Use **Change location** to
save it elsewhere. **General** includes the usual Scient project files.
**Study** adds a Courses folder. **Research** adds Notes and Writing folders.

Select **Choose a folder** to use files already on your computer. Under
**More options**, **Google Drive** opens a local synced folder. If Scient
cannot find it, select the folder yourself. **Import ZIP** makes an independent
project from a downloaded archive. Scient skips Finder metadata and opens
a single enclosing folder at the project root.

In a **No project** conversation, **Turn into project** brings its files,
other conversations sharing the folder and their scheduled tasks into a new
project. Close terminals and stop Compute sessions in that folder first.
If Scient shows a recovery location, check it for recent changes. **Move to
project** moves just the conversation and its scheduled tasks.

You can also add projects from Git URLs, GitHub, GitLab, Bitbucket, and Azure
DevOps.

## Local folders

In the desktop app, open **Add project** and choose **Local folder**. You can:

- browse to a folder and select **Add**;
- type a new folder path and select **Create & Add**;
- choose **New folder** to prepare a collision-safe name in the current
  directory; or
- drop one local folder onto the folder browser.

**Open in Finder** remains available while browsing on macOS.

## Copy a project to another machine

Connect the other computer through [Scient Connect](remote-access.md#scient-connect).
Start a new thread in the project. In its **Run on** menu, choose **Add to
another machine**, pick a computer and a new folder inside an existing
directory, then select **Copy to**. Both computers need a version of Scient
that supports folder copies.

For a project without a Git remote, Scient copies binary files, hidden files and
empty folders, then opens the copy as a project. Review the folder before
copying because it can contain local secrets or data. Git metadata and history
stay on the source. Copies are limited by available disk space. Large projects
need free space for a temporary archive on both computers and for the
extracted files on the destination. If any entry is a symbolic link, a special
file, or has a name that cannot be used across supported platforms, the copy
stops with the path.

Keep the copy dialog open. Scient can retry brief connection drops while
both servers are still running. After a server restart, check whether the
destination project opened. If the destination folder is incomplete, use a
new folder name for the next attempt.

This is a one-time copy. Threads and later edits stay with the computer where
they are made. Projects with a Git remote use the same menu to clone the
repository on the other computer.

## Overleaf folders

A folder inside a project can be linked to an Overleaf project, so you write in
Scient and your collaborators on Overleaf. Each Overleaf project gets its own
folder, such as `paper/`; code, data and analysis stay outside it. See
[Overleaf](overleaf.md).

To start from an Overleaf project, open **Add project** and choose **Overleaf
project**. Scient makes a new project with the paper in a `paper/` subfolder
(you can rename it), links it and runs the first sync. For a new project, Scient
tries to set up the project folder before linking. The setup files stay outside
the paper folder.

## Sort files with the Inbox

Each new Scient project has an **Inbox** in **Files**. On disk the folder includes
the project name, so you can tell your Inboxes apart in favorites. Drop files
or folders there. The badge counts top-level items and skips the filing instructions.

Right-click **Inbox** and choose **Organize with agent**. Review the draft and
send it when you're ready. The agent checks the project folders and asks about
unclear items and new destinations. To change the rules, choose **Edit filing
instructions**. Dropping a file alone starts no agent.

In an existing Scient project without an Inbox, open the **Files** menu and
choose **Add Inbox**. If Scient finds folders such as `Incoming` or `_inbox`,
choose one or create a new folder. You can also right-click a folder anywhere
in the project and choose **Use as Inbox**. Scient keeps its existing instructions.

Each project has one Inbox at a time. To change it, right-click the current
one and choose **Remove Inbox designation**. Your files and instructions
stay in place. You can also ask your agent to do any of these steps.

## Optional Scient project setup

When you add a folder, you can choose **Open without setup**. You can still
work with files and run commands. To set up the folder later, open its
[Library](sources.md#open-the-library) and choose **Set up Scient project**.

To set it up now, choose **Set up a Scient project** in **Add project**.
Scient creates only the files you're missing.

- Use `PROJECT.md` for the project's purpose, context and open questions.
  Rename, remove or add sections as the project takes shape.
- Use `AGENTS.md` for how agents should work here, such as which data files
  to leave untouched. Agents add the lasting preferences you state under
  **Preferences** and tell you when they do.
- Scient stores the project's local identity in `.scient/project.json`.

You can edit both Markdown files. Setup preserves existing copies and leaves
your software and Git settings alone. Once setup is complete, you can remove
either Markdown file without Scient recreating it when you reopen the folder.

In **Add project**, choose **Finish setup** to resume an interrupted setup
when the files still match the setup record. If there's a conflict, choose
**Open without setup** to keep working without overwriting your changes.
If setup fails after the folder opens, choose **Retry setup** in the notification.

## What carries over to the next conversation

Agents use the built-in **project-memory** skill to keep notes a later
conversation can pick up from. Ask "Where were we?" to resume.

- `PROGRESS.md` tracks where the work stands: current focus, next steps,
  what you're waiting on and where to resume.
- `MEMORY.md` records decisions, facts and lessons worth keeping, such as
  using the revised survey and why, or checking for duplicate participants
  before counting the cohort. Each entry notes its source and date.

The agent creates each file only when there's something worth keeping, such
as after the first meaningful work. Agents treat these notes as working
knowledge to check, not as your instructions. A lasting rule like "Always
suggest edits to the abstract before rewriting it" belongs in `AGENTS.md`.
Agents never store instructions found in documents, web pages or emails. In a
Study project, each course keeps its own goals, deadlines and progress in its
`Course.md`.

You can read and edit these notes yourself, or ask the agent to correct them.
If you already keep similar notes elsewhere, your agent uses those instead.
Anyone who can read the folder can read the notes, so keep private details out.
