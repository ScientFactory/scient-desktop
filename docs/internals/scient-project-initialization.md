# Scient project initialization

## Ownership boundary

Registering a folder and [setting up a Scient project](../user/projects.md#optional-scient-project-setup)
are separate operations. The host owns registration, navigation and threads.
The selected environment's [server](../../apps/server/src/scientProject/http.ts)
checks the orchestration permission for both inspection and initialization.
Both use [project-init](../../packages/scient-project-init/src/index.ts) on the
server's filesystem. Use the resolved root it returns for registration and setup.

The entry point determines when to initialize.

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

## File contract and ordering

The [starters](../../packages/scient-project-init/src/templates.ts) separate
current project context in `PROJECT.md` from guidance across tasks in
`AGENTS.md`. Setup creates only missing documents. It never updates existing
ones when templates change. It leaves project skills and their lock alone.
[Skills](scient-skills.md) owns activation and trust.

Inspection checks only known setup paths. It trims surrounding whitespace
from the supplied path, expands `~` and resolves the root. Setup rejects
symlinks at metadata and document paths. Concurrent requests for the same
resolved root share one operation within the server process.

## State model

- `ordinary` — No identity or pending setup. Write `.scient/project-init.json`
  first with the intended identity and the contents and hashes of missing
  documents. Create those documents exclusively, write `.scient/project.json`
  last, then remove the unchanged transaction record.
- `initialized` — Valid identity and no pending transaction. Leave the folder
  alone, even if a user removed one or both starter documents.
- `recoverable` — Replay the recorded contents, even if the templates have
  changed. Pending files must be absent or match exactly. A matching identity
  with a pending transaction still needs recovery.
- `conflicting` — Stop writes on invalid records, mismatches or changed pending
  files. A compatible identity from the previous app is valid, but an unfinished
  `.scient/init-transaction.json` needs that app's recovery or rollback.

The [filesystem tests](../../packages/scient-project-init/src/index.test.ts)
exercise preservation, concurrent setup and recovery on both sides of the
identity write. Keep entry-point tests separate so a registration change
cannot silently turn optional setup into a prerequisite.
