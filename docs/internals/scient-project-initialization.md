# Scient project initialization

## Ownership boundary

Registering a folder and [setting up a Scient project](../user/projects.md#optional-scient-project-setup)
are separate operations. The host owns registration, navigation and threads.
The selected environment's [server](../../apps/server/src/scientProject/http.ts)
checks the orchestration permission for both inspection and initialization.
Both use [project-init](../../packages/scient-project-init/src/index.ts) on the
server's filesystem. Use the resolved root it returns for registration and setup.

The entry point determines when to initialize.

- **New project**, **Import ZIP** and **Turn into project** prepare a private
  sibling directory on the destination volume. The server publishes the
  initialized directory under a fresh name before registration. Setup failure
  releases the name. Registration failure preserves the finished folder for
  **Choose a folder**. Conversation rollback leaves the registered project
  visible and reports its location.
- **Add project** inspects the folder before registration. The
  [setup hook](../../apps/web/src/hooks/useScientProjectInitialization.ts)
  lets the user skip setup or cancel opening. Inspection failure leaves setup
  off. Selected setup runs in the background for new and existing projects.
  A failure offers a retry without undoing registration.
- The [project Library](../../apps/web/src/scient/sources/ScientSourcesPanel.tsx)
  offers setup inside an open folder. The [sidebar Library](../../apps/web/src/scient/sidebar/SidebarNavRail.tsx)
  uses a scratch project and attempts setup there when inspection allows it.
- [Overleaf](../../apps/web/src/scient/overleaf/createProjectForOverleaf.ts)
  attempts setup for a newly registered ordinary folder before linking the
  paper subfolder. It uses an already registered project as is.

## Moving Scratch work

The server locks the affected conversations in a stable order. A workspace
lease and Compute reservation cover the move. Close active terminals first.
Ordinary files use hard links where supported so open writers keep writing
to the same files. A failed conversation move can leave these links shared
with the registered project. Elsewhere the server verifies independent
copies by SHA-256 and keeps the originals. It preserves symbolic links
without copying their targets and rejects relative links that would escape
the original tree.

After moving the conversations and scheduled tasks, the server leaves a
directory link at the old path. A changed file or an independent copy keeps
the recovery directory. Storage cleanup excludes `.scient-move-*` from
orphan reports. Never discard recovery files based only on age.

## File contract and ordering

The [starters](../../packages/scient-project-init/src/templates.ts) separate
current project context in `PROJECT.md` from guidance across tasks in
`AGENTS.md`. Setup creates only missing documents. It never updates existing
ones when templates change. It leaves project skills and their lock alone.
[Skills](scient-skills.md) owns activation and trust.

Every new setup creates an `Inbox - <project name>/` folder with editable
`AGENTS.md` and a hidden `.scient-inbox` containing the project ID. Use an
unused name, adding a number on collision. The optional `inboxFolder` in the
identity is the original name. Files verifies the marker and can find a renamed
Inbox, including a nested folder. `scient_project_read` reports the current
checkout’s Inbox and suggestions. Files and `scient_project_inbox` save explicit
changes in `.scient/inbox.json`, leaving the original identity alone. A null path
records removal. Files searches up to 256 folders on refresh. Explicit requests
search up to 2,048 folders. If a moved folder is beyond that limit, right-click
it and choose **Use as Inbox**.
Names are suggestions only. Existing initialized projects stay unchanged
until the user asks for an Inbox.

New projects can start with General (only the Inbox), Study (`Courses/`)
or Research (`Notes/` and `Writing/`). Before writing metadata or creating
any starter folder, setup checks all folders for that choice. Existing
directories are reused. A file or symlink in the way leaves the folder unchanged.

Inspection checks only known setup paths. It trims surrounding whitespace
from the supplied path, expands `~` and resolves the root. Setup rejects
symlinks at metadata and document paths. Concurrent requests for the same
resolved root share one operation within the server process.

## State model

- `ordinary` — No identity or pending setup. Write `.scient/project-init.json`
  first with the intended identity and the contents and hashes of missing
  documents. For Study or Research the record also stores `startingPoint`.
  Create any missing starter folders, create the documents exclusively,
  write `.scient/project.json` last, then remove the unchanged transaction record.
- `initialized` — Valid identity and no pending transaction. Leave the folder
  alone, even if a user removed starter documents or folders.
- `recoverable` — Replay the recorded contents and starter choice, even if
  the templates or request have changed. Recovery adds only the recorded starter and Inbox folders. Pending files must be absent or match exactly. A matching identity
  with a pending transaction still needs recovery.
- `conflicting` — Stop writes on invalid records, mismatches or changed pending
  files. A compatible identity from the previous app is valid, but an unfinished
  `.scient/init-transaction.json` needs that app's recovery or rollback.

The [filesystem tests](../../packages/scient-project-init/src/index.test.ts)
exercise preservation, concurrent setup and recovery on both sides of the
identity write. Keep entry-point tests separate so a registration change
cannot silently turn optional setup into a prerequisite.
