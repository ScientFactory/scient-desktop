import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { planVisualFileEdit, type PhysicalLatexSourceEdit } from "./latexProjectVisual";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

/**
 * Applies a Visual request to the open file's working session. The caller has already checked
 * that the request's snapshot is the binding made at `editVersion`; the plan checks the owner,
 * version and bytes again before the session takes the edit.
 */
export function applyVisualFileEdit(
  lease: Pick<MarkdownPersistenceLease, "documentId" | "target" | "getSnapshot" | "applyEdit">,
  editVersion: number,
  request: LatexVisualEditRequest,
  commit: (
    edit: PhysicalLatexSourceEdit,
  ) => ReturnType<MarkdownPersistenceLease["applyEdit"]> = lease.applyEdit,
): LatexVisualEditOutcome {
  const current = lease.getSnapshot();
  const path = lease.target.relativePath;
  const contents = current.draftSource;
  const plan = planVisualFileEdit(
    path,
    {
      contents,
      revision: current.baselineRevision,
      truncated: false,
      owner: { documentId: lease.documentId, editVersion },
    },
    request.edit,
  );
  if (plan.error) return { accepted: false, reason: plan.error };
  const edit = plan.edits.get(path);
  if (!edit)
    return {
      accepted: true,
      snapshot: request.snapshot,
      inverseEdit: { source: request.snapshot.source, patches: [] },
    };
  const outcome = commit(edit);
  if (!outcome.accepted)
    return { accepted: false, reason: `The source edit was refused (${outcome.reason}).` };
  const accepted = lease.getSnapshot().draftSource;
  return {
    accepted: true,
    snapshot: createLatexEditorSourceSnapshot(accepted),
    inverseEdit: { source: accepted, patches: invertLatexSourcePatches(contents, edit.patches) },
  };
}
