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

Scient can open an existing folder or create a new one from **Add project**.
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
(you can rename it), links it and runs the first sync.

## Optional Scient project setup

Before a local or remote folder is registered, Scient checks only its small
project foundation. An ordinary folder offers two choices:

- **Set up a Scient project** creates missing `PROJECT.md`, `AGENTS.md`, and a
  local `.scient/project.json` identity; or
- **Open without setup** registers and opens the folder without changing it.

Both choices let Scient work inside the folder. The optional setup adds a
small, project-owned foundation so people and agents can record project context
and instructions; it is not required for ordinary file access or command
execution.

Scient never replaces an existing `PROJECT.md` or `AGENTS.md`. If an earlier
setup was interrupted, Scient can continue only while the recorded files are
unchanged. Conflicting or invalid state is shown for attention, but the folder
can still be opened normally.

If setup fails after project registration, the project remains usable and the
notification offers **Retry setup**.

Project setup adds only the project foundation described above. It does not
install software or change the project's source-control configuration.
