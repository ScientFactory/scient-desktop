import { applyDocumentSourcePatches } from "@scientfactory/scient-document/patches";
import { createInkSession } from "./compiler/inkDocument";
import { compileScientex } from "./latexVisualDocument";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "./latexSourceEditPlan";

export type * from "./display";
export type { Delta as HistoryDelta, HistoryEntry } from "./compiler/inkHistory";
export type { SourceInsertion } from "./compiler/inkSourceInsertion";
export {
  compileScientex,
  applyLatexVisualDocumentChange as applyScientexChange,
  type LatexVisualDocument as ScientexDocument,
  type LatexVisualDocument,
} from "./latexVisualDocument";
export {
  createInkSession as createHostedSession,
  type Owner as SessionOwner,
  type VisualProjectSource as ProjectSnapshot,
} from "./compiler/inkDocument";
export {
  createLatexEditorSourceSnapshot,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

/** A single document with no file system, UI, project or storage requirements.
 * Check eligible before presenting the paper. Unsupported input stays available in source().
 */
export function createScientexSession(source: string, reveal: (offset: number) => void = () => {}) {
  let current = createLatexEditorSourceSnapshot(source);
  const session = createInkSession(compileScientex(source), current, {
    reveal,
    write({ snapshot, edit, expectedTarget }) {
      if (
        snapshot !== current ||
        edit.source !== current.source ||
        edit.root ||
        edit.physical ||
        expectedTarget
      )
        return { accepted: false, reason: "Invalid single-document edit" };
      const next = applyDocumentSourcePatches(current.source, edit.patches);
      const inverseEdit = {
        source: next,
        patches: invertLatexSourcePatches(current.source, edit.patches),
      };
      current = createLatexEditorSourceSnapshot(next);
      return { accepted: true, snapshot: current, inverseEdit };
    },
  });
  return {
    paper: session.paper,
    eligible: session.eligible,
    figure: session.figure,
    blockSource: session.blockSource,
    offsetOfPoint: session.offsetOfPoint,
    hasFigures: session.hasFigures,
    graphicsPaths: session.graphicsPaths,
    source: () => current.source,
  };
}
