import { latexDocumentInputs } from "../latex/latexDocumentInputs";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";

interface ComparedText {
  contents: string;
  revision: string;
  truncated: boolean;
  readOnly?: boolean | undefined;
}

// A retained inode may have changed since comparison. Restore only the text
// shown, through the live file's normal checked publication queue.
export async function restoreComparedText(
  lease: MarkdownPersistenceLease,
  path: string,
  current: ComparedText,
  retainedPath: string,
  retained: ComparedText,
  read: (path: string) => Promise<ComparedText>,
  available: () => boolean,
) {
  const shown = lease.getSnapshot();
  const paths = new Set([path]);
  const clean = () => {
    const now = lease.getSnapshot();
    // The header can still show the prior frame while an editor owns input.
    // Recheck it here both before the reads and immediately before replacement.
    return (
      available() &&
      lease.target.relativePath === path &&
      !lease.getPendingInput() &&
      !latexDocumentInputs.pending(lease.target, paths) &&
      // A root pane can hold input for this chapter without registering its
      // path. Only restore must wait for other Visual drafts in this workspace.
      !latexDocumentInputs.unknownPending(lease.target, paths) &&
      !now.editingBlocked &&
      !now.conflict &&
      !now.error &&
      !now.pending &&
      !now.attention &&
      !now.currentMissing &&
      now.editVersion === shown.editVersion &&
      now.baselineRevision === current.revision &&
      now.draftSource === current.contents &&
      now.baselineSource === current.contents
    );
  };
  if (
    !clean() ||
    current.truncated ||
    retained.truncated ||
    current.readOnly ||
    current.contents === retained.contents ||
    path === retainedPath
  )
    return false;
  const copy = await read(retainedPath);
  const disk = await read(path);
  if (
    disk.truncated ||
    copy.truncated ||
    disk.readOnly ||
    disk.revision !== current.revision ||
    disk.contents !== current.contents ||
    copy.revision !== retained.revision ||
    copy.contents !== retained.contents ||
    !clean() ||
    !lease.change(retained.contents, shown.editVersion)
  )
    return false;
  if (!(await lease.flushNow({ stopOnConflict: true }))) return false;
  const result = lease.getSnapshot();
  return (
    !result.pending &&
    !result.error &&
    !result.conflict &&
    result.baselineSource === retained.contents &&
    result.draftSource === retained.contents &&
    result.confirmedEditVersion === result.editVersion
  );
}
