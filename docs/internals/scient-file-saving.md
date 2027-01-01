# Saving workspace files

Ordinary document saves retry after failure. A failed disk write does not disable
typing. Source conversion, recovery choices and durable publication admission
are separate boundaries; visible input is not proof that a save reached disk.

Workspace mutations live in
`apps/server/src/scient/workspace/WorkspaceFileMutations.ts`. Saves, creates,
renames, deletes and Overleaf's file writes are plain on every host. The native
retained-publication path only finishes what an older build left unfinished.
Helper calls for identity, privacy or platform admission are separate from
selecting native publication; their presence does not make a new save or sync
use native retained publication.

## A save

1. **Keep a copy.** What the save replaces goes to the file history
   (`scient/workspace/FileHistory.ts`, under the server's `file-history` folder,
   shown in the file's version menu). Each copy is named for the bytes it holds.
   Scient's own autosaves are kept five minutes apart. Text Scient didn't write is
   only replaced once its copy is safe; if that copy fails, or the file is over the
   history's 1 GiB limit, the save reports failure and the file stays as it is.
2. **Write.** A temporary file next to the target is flushed, then renamed over it.
   The revision is checked right before every rename attempt, and Windows retries a
   rename another program briefly holds. A new file is hard-linked into place, never
   replacing one. On volumes without hard links the name is created exclusively and
   written in place.
3. **If it can't be replaced**, because a program holds it, the folder refuses new
   files, or it has other hard links: the bytes go through the file's own handle.
   That needs a copy in the history first, and the handle must still be the admitted
   file. A failed write puts the earlier bytes back.
4. **Read back.** If the bytes are already on disk the save counts as done, which also
   settles a save whose answer was lost.

Revision-checked text saves check that the bytes they would replace are valid UTF-8, both at
admission and at the final revision check. Even **Overwrite disk** cannot
convert an unreadable file. A version restore may put back the original bytes
without decoding them. A notebook restored this way must be readable as text
before the server accepts another cell edit.

**Save plan to workspace** supplies a destination without an expected revision.
It keeps the existing overwrite behavior, including when another program
changes the destination. Only a request for an exclusive create requires the
name to remain free.

A stale revision is refused and leaves the file untouched (`revision_conflict`). Any
failure that left the target as before is reported as `"unchanged"`, with the system's
error code. Every mutation advances the workspace mutation epoch, so build fences and
PDF exports captured earlier refuse.

An epoch token comes in one of two scopes, and keeps it wherever it is checked:

- **The default follows every save in the app.** HTML, Markdown and Word exports use it.
  They don't name every file they read, and a folder inside a workspace can have a second
  path outside it (a bind mount) that no check on the root would show.
- **`scope: "declared"` follows only changes that can reach what was read**, so editing a file
  in one project leaves a build in another alone. A caller must pass every file read, inside
  the workspace too, to `watchOutsideReads`, or `null` when it can't know. Only LaTeX does.

A declared epoch advances with a change in the workspace, or directly in a folder a build
read from, each matched by path and by folder identity. If an input folder has no
stable identity, the build counts every save. If a save cannot identify one of its
folders, it counts for every workspace. The epoch also advances with a write
through a file with other hard links, since those names can be anywhere, and, once a build
has declared its reads, with every file Scient's save service adds, moves or deletes in any
project, since a program can depend on a file it looked for and did not find.

A write made with `expectedMutationEpoch` checks it again right before the file may change,
and is refused with the file untouched if anything else moved it. A change that lands after
that can't stop the write. The `publicationEpoch` it answers with then stays at the last
count its own changes led to, which is already stale, so binding evidence or a second file
to it is safe. Never replace it with a freshly read epoch, which would cover the other change.

"Every" here means changes made through this service in this server process. Changes by
other programs and by the Files panel's own move, folder and trash actions don't advance
any epoch.

Mutations, settled reads, epoch reads and publication fences own their workspace root
in this process: work on overlapping roots runs one at a time, and a request cancelled
while it waits never runs. A read refuses to answer for a folder replaced while it ran.

A rename takes the file's history along. A delete keeps a copy.

## In the editor

`packages/scient-document/src/persistenceCoordinator.ts` owns this. Ordinary
save failures retry instead of entering the former unknown/review workflow.
Pending renames and older-record recovery still have attention and reviewed
confirmation paths; they can prevent an immediate flush. A rename whose outcome is unknown
holds saves until it is replayed. Closing the document or typing on doesn't stop the replay.

- A failed save goes again after 0.25, 1, 3, 10, then every 30 seconds, for as long
  as it takes. Typing on doesn't shorten the delay or hide a failure that lasts; a
  save that lands, a reconnect or `retry` starts over. Saving by hand doesn't wait out
  the delay. Before going again over newer typing or an undo it reads what landed, so
  undone text is never sent. A read that fails while text waits for its first save counts
  as a failed save too. That a save is due is one fact (`saveDue`), never worked out
  from the shown error: with unsaved text, a connection, and nothing put off or waiting for
  the person, a write, a read or a timer is always outstanding.
- Brief holds stay out of sight. A failure that lasts, or isn't transient, shows one
  notice (`ScientMarkdownPersistenceNotice`, shared by Markdown and LaTeX) with the
  real reason and **Save a copy**.
- A clean document adopts a change from elsewhere. When a manuscript or
  bibliography and its file both change, `keepBothVersions` pauses publication.
  The LaTeX surface shows the manuscript comparison. The shared save notice
  offers **Keep my draft** and **Use the file** for a bibliography.
- For Markdown, unsaved changes merge if they can. Otherwise the person's text
  is saved, the other version goes to history, and a small line offers
  **Use the other version**.
  After a save whose outcome is unknown, its text may be on disk, and a merge could take the
  person's undo for someone else's change. So once they have typed on from it nothing merges
  until a later save lands. A failure reported as `"unchanged"` leaves no such doubt.
  `flushNow({ stopOnConflict: true })` is the exception for a caller that must not
  overwrite, such as LaTeX build preparation. Once it ends on a conflict or a failed
  write, nothing is written until an edit or an ordinary save. `retry` also goes on after a
  failed write, but does nothing while a conflict is open. A timer, a
  reconnect or a read of the file, whatever it finds, cannot resume it. A failed write
  retains its intent and stays shown, with **Retry** in the shared notice (`savePaused`),
  until a read finds a conflict the person must choose about: then the choice is shown.
- A draft restored from an earlier session that conflicts with the file writes
  nothing. A small line offers **Keep my draft** and **Use the file**, and typing on
  counts as keeping it. Text that had to wait for another window (below) gets the same
  choice, but there typing on leaves it open. This is not remembered across a restart: a
  waiting draft reopened from its recovery copy is asked about again, but typing on then
  counts as keeping it, like any restored draft. The draft, LaTeX and bibliography included,
  stays in the recovery copy, across restarts too, until it is saved or the file is chosen.
  Keeping it counts for the version shown (`keptOver`): any other version found before the
  draft is saved is asked about again. This restored-draft choice is distinct from the
  format-specific recovery and pending-input states below.

Before a document-session write reaches the server, the registry commits the
exact publication intent to its recovery journal. This applies to Markdown,
LaTeX and bibliography files. Ordinary draft-copy failures are diagnostic, but
`MarkdownDraftCheckpointWriter.flushPublication` is strict: unavailable storage,
quota/capacity failures or lost checkpoint ownership can refuse transport
admission. Retrying a save does not bypass that requirement. Two windows on one
file share its copy: while one holds unsaved text there, the other's saves wait,
and each retry looks again until the copy is gone or holds nothing. What the first window
saved meanwhile may be newer, so text that waited saves by itself only if it merges;
otherwise it takes the copy, LaTeX and bibliography drafts included, and the person chooses.
Until they do, the other window's saves wait in turn. Text counts as having waited until a
save of it lands or nothing is left to save (`waited`). A window whose copy was taken learns
of it at the latest when it next reads the file (`noticeTaken`), before it compares the two
texts. If the copy can't be looked up then, the read is tried again. A window that opens another's unsaved text from the copy leaves the copy as it is.
Once the other window writes there again, that text is the other's to save: this window follows the
file and keeps only what was typed in it (`yieldToOtherEditor`). If the other window
is gone, its text is saved from here as before. LaTeX Visual also
has a separate recovery workflow that pauses editing while an offer that could
not be parked awaits comparison and a choice. This includes stored live-slot
offers and copies that could not be stored; see
[Visual recovery](scient-latex-visual.md#saving-preparation-and-recovery).

## Plain text and code

The Files panel saves through `apps/web/src/scient/files/`:
`workspaceFileSaveCoordinator.ts`, `workspaceFileSessionRegistry.ts` and the
`useFileSaveCoordinator` hook. Several views of the same path share a save
session. Each choice applies once, even if the view remounts. T3's
`components/files/fileSaveCoordinator.ts` and `fileSaveSessions.ts` stay as
upstream ships them, unused, so T3's save fixes can be read and ported
([upstream notes](../../UPSTREAM.md#files-panel-saves-and-t3s-save-mirror)).

- **Try again** after a transient failure only sends that request again. It
  joins the request while it is out, for example one a folder flush sent, and
  does nothing once it has settled, even if its notice is still on screen, so
  it can never write over another change. After any other failure it keeps the
  draft over the current file, as before. A save that failed while
  disconnected does not go again by itself on reconnect yet; see
  [the upstream notes](../../UPSTREAM.md#files-panel-saves-and-t3s-save-mirror).
- After a failed refresh, keep an unsaved draft and its editing base. A clean
  editor drops the previous contents so it cannot recreate a deleted file.
- **Try again** can repeat a request whose reply was lost. Keep its mutation ID
  and revision. **Reload from disk** can drop a refused write once the server
  confirms it wrote nothing. A later flush must not send the discarded text.
  A choice made while a save is out applies after the reply. The shared session
  then drops the app's copy of the draft itself, because the file may be closed.
- Show one file notice. Retained publication evidence takes priority, then
  conflict recovery, then a stale preview. **Retry read** refreshes the copy
  without authorizing a write or discard. A missing file offers **Recreate
  file**, which requires the name to remain free.
- After an unchanged refusal or deletion, a matching draft can settle without a
  write. Verify the full contents and revision with a fresh read, then check
  the draft and ownership again. A missing reply still needs its exact retry.
- **Review changes** opens a nonmodal comparison at the button. A new disk
  revision closes it. The plain editor applies the chosen version against the
  reviewed revision. Document sessions keep their own recovery copies. A notebook
  preserves refused cell text in a new cell and reports retries in place.

## Overleaf

An apply writes each file with `applyStep`: it takes the same ownership as a save,
checks the file and its group, keeps the earlier bytes in the step's folder and the
history, and publishes like a save. Its record has the format sync already reads.
Running a step again looks at the file and finishes it, so a crash needs no recovery
of its own. A delete moves the original into the kept copy, so a program still holding
it writes there.

Sync is not a person, so it never overwrites edits: Overleaf conflicts stop and ask.

## Older builds

The first touch of a root looks for unfinished records, without the native helper.
Nearly every root has none. If there are some, writes wait for them to finish rather
than race them, and are refused and retried meanwhile. Stalled work holds saves for at
most two minutes. That bound concerns older retained work; current-file
conflicts and local journal admission have their own rules.

## Limits

- An edit from another program in the last moment before a rename can be lost.
- A program holding a file open while it is replaced writes into the old file, as with
  `git pull`.
- A file removed in the instant between a crash and a sync step's record is added again
  when sync resumes: a step goes by the file alone.
- Custom Windows ACLs and alternate data streams aren't carried across a rename.
- A lost answer followed by a backend restart can show an error for a create, rename or
  delete that did succeed.
