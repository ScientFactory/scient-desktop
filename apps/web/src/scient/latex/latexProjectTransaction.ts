import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { traceLive } from "@scientfactory/scientex/trace";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import {
  applyDocumentEditBatch,
  type DocumentLeaseEdit,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { allowsPartialEdits, onlyTextChanged, partialLiteralEdit } from "./latexPartialProjectEdit";
import type { VisualProject } from "./latexProjectContext";
import {
  planVisualProjectEdit,
  sameVisualIncludes,
  type VisualProjectFile,
} from "./latexProjectVisual";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexEditorSourceSnapshot,
  type LatexSourceEdit,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";
import { publishParagraph } from "./scientTeXPublication";

type Files = ReadonlyMap<string, VisualProjectFile>;

/** A project assembled from exactly these files, and the editor's snapshot of it. */
export interface ProjectReading {
  readonly root: string;
  readonly project: VisualProject;
  readonly files: Files;
  readonly editorSnapshot: LatexEditorSourceSnapshot;
}

export interface ProjectSessions {
  readonly lease: (path: string) => MarkdownPersistenceLease | null | undefined;
  /** Assembles other contents of the same workspace, as `current` was assembled. */
  readonly assemble: (files: Files) => VisualProject;
}

interface ProjectWrite {
  readonly path: string;
  readonly lease: MarkdownPersistenceLease;
  readonly before: VisualProjectFile;
  readonly after: VisualProjectFile;
}

type ProjectTransaction =
  | { readonly accepted: false; readonly reason: string }
  | {
      readonly accepted: true;
      /** What the files hold now; `current` itself when nothing had to be written. */
      readonly reading: ProjectReading;
      readonly writes: readonly ProjectWrite[];
      readonly inverseEdit: LatexSourceEdit | null;
      /** Only offsets moved, so the paragraph's own shift stands for an assembly. */
      readonly reusedAssembly: boolean;
    };

const refuse = (reason: string): ProjectTransaction => ({ accepted: false, reason });
const changed = () => refuse(m(msg("The source changed while this edit was being prepared.")));
const needsWholeProject = () =>
  refuse(
    m(
      msg(
        "An included file is not available here, so only plain text can be edited. Edit this part in Source.",
      ),
    ),
  );

function matches(file: VisualProjectFile, lease: MarkdownPersistenceLease) {
  const { draftSource, editVersion } = lease.getSnapshot();
  return (
    file.owner?.documentId === lease.documentId &&
    file.owner.editVersion === editVersion &&
    file.contents === draftSource
  );
}

/**
 * The one writer of a Visual project. It binds the request to the live files, plans the physical
 * edit, reads the project that edit would leave, and only then writes every file or none. The
 * reading it checked is the one it returns, so what the editor shows is what was accepted.
 * Undo and redo are ordinary requests carrying an `inverseEdit`.
 */
export function commitProjectEdit(
  current: ProjectReading,
  request: LatexVisualEditRequest,
  sessions: ProjectSessions,
): ProjectTransaction {
  const { root, project, files, editorSnapshot } = current;
  const { document } = project;
  const { snapshot, edit, expectedTarget, acceptsProjection } = request;
  if (
    document.errors.length ||
    document.missing.length ||
    snapshot.id !== editorSnapshot.id ||
    snapshot.source !== editorSnapshot.source ||
    snapshot.setupSource !== editorSnapshot.setupSource ||
    snapshot.rootSource !== editorSnapshot.rootSource
  )
    return refuse(m(msg("The source context changed while this edit was being prepared.")));
  for (const path of document.paths) {
    const file = files.get(path);
    if (!file?.owner) continue;
    const lease = sessions.lease(path);
    if (!lease || lease.getSnapshot().editingBlocked || !matches(file, lease)) return changed();
  }

  const plan = planVisualProjectEdit(document, edit, files, root, expectedTarget);
  if (plan.error) return refuse(plan.error);
  // TeX may read files this project does not have. Only text that depends on none of them is
  // written, and its undo passes the same check. Any other undo has to bring the whole project
  // back, as when the edit it takes out is what made the project incomplete.
  const literal = document.incomplete ? partialLiteralEdit(project, files, request, plan) : null;
  const restores = document.incomplete && !literal && !!edit.physical && !edit.root;
  if (document.incomplete && !literal && !restores) return needsWholeProject();
  if (expectedTarget) traceLive("range-planned", []);
  // These edits rest on the whole include tree, also where a file needs no write.
  const wholeTree = plan.edits.size > 1 || !!edit.projectSelection || !!acceptsProjection;
  const batch: (DocumentLeaseEdit & { readonly path: string })[] = [];
  const predicted = new Map(files);
  const physical: NonNullable<LatexSourceEdit["physical"]>[number][] = [];
  for (const [path, owned] of plan.edits) {
    const lease = sessions.lease(path);
    const before = files.get(path)!;
    // A lease follows its document through a rename that this tree has not read yet.
    if (!lease || ((wholeTree || document.incomplete) && lease.target.relativePath !== path))
      return changed();
    const contents = applyDocumentSourcePatches(before.contents, owned.patches);
    // A line-ending conversion can make a patch a no-op. The lease only
    // advances its version for a real change, so predict and invert those alone.
    if (contents === before.contents) continue;
    batch.push({ path, lease, edit: owned });
    predicted.set(path, {
      ...before,
      contents,
      owner: { documentId: owned.documentId, editVersion: owned.basedOnVersion + 1 },
    });
    physical.push({
      path,
      documentId: owned.documentId,
      source: contents,
      patches: invertLatexSourcePatches(before.contents, owned.patches),
    });
  }

  if (!batch.length)
    return {
      accepted: true,
      reading: current,
      writes: [],
      inverseEdit: { source: document.source, patches: [], physical: [] },
      reusedAssembly: false,
    };

  if (expectedTarget) traceLive("range-assemble", []);
  const target = expectedTarget?.path;
  const shifted =
    target !== undefined && plan.edits.size === 1 && plan.edits.has(target)
      ? publishParagraph(project, request, files.get(target), predicted.get(target))
      : null;
  const next = shifted ?? sessions.assemble(predicted);
  if (expectedTarget) traceLive("range-assembled", [!!shifted]);
  if (
    (literal && !onlyTextChanged(project, next, literal)) ||
    (restores && (next.document.incomplete || !allowsPartialEdits(next)))
  )
    return needsWholeProject();
  if (wholeTree) {
    const after = next.document;
    // Undo must still be able to reach every edited file afterwards.
    if (
      after.errors.length ||
      after.missing.length ||
      after.incomplete ||
      (edit.projectSelection && !sameVisualIncludes(document, after)) ||
      [...plan.edits.keys()].some((path) => !after.paths.includes(path))
    )
      return refuse(m(msg("The edit would make an included file unavailable for undo.")));
    if (acceptsProjection && !acceptsProjection(after.source, next.context.setupSource))
      return refuse(m(msg("Place the cursor in ordinary text to insert this item.")));
  }

  const outcome = applyDocumentEditBatch(batch);
  if (!outcome.accepted)
    return refuse(
      batch.length > 1
        ? m(msg("These files cannot be edited together right now."))
        : m(msg`The source edit was refused (${{ reason: outcome.reason }}).`),
    );

  // Observers ran inside the batch. Publish their newer reading if one intervened,
  // but never let an inverse for an older version enter the editor's undo stack.
  let written = predicted;
  for (const path of document.paths) {
    const file = predicted.get(path);
    if (!file?.owner) continue;
    const lease = sessions.lease(path);
    // A closed session leaves the batch's receipt intact.
    if (!lease || matches(file, lease)) continue;
    if (written === predicted) written = new Map(predicted);
    const { draftSource, editVersion, baselineRevision } = lease.getSnapshot();
    written.set(path, {
      ...file,
      contents: draftSource,
      revision: baselineRevision,
      owner: { documentId: lease.documentId, editVersion },
    });
  }
  const writes = batch.map(({ path, lease }) => ({
    path,
    lease,
    before: files.get(path)!,
    after: written.get(path)!,
  }));
  const exact = written === predicted;
  const settled = exact ? next : sessions.assemble(written);
  const { source } = settled.document;
  return {
    accepted: true,
    reading: {
      root,
      project: settled,
      files: written,
      editorSnapshot: createLatexEditorSourceSnapshot(
        source,
        written.get(root)?.contents,
        settled.context.setupSource,
      ),
    },
    writes,
    inverseEdit: exact ? { source, patches: [], physical } : null,
    reusedAssembly: exact && shifted !== null,
  };
}
