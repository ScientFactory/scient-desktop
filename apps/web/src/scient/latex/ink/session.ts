import type {
  LatexEditorSourceSnapshot,
  LatexVisualEditOutcome,
  LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import { processVisualDocumentAsync } from "../visualProcessing";
import { bindInk } from "./binding";
import { createInkEditor } from "./editor";

// The projection supplies edit permissions. Rendering uses original physical
// offsets, even where only the literal source can be displayed.
export async function startInkSession(
  host: HTMLElement,
  viewport: HTMLElement,
  snapshot: LatexEditorSourceSnapshot,
  signal: AbortSignal,
  current: () => LatexEditorSourceSnapshot,
  submit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome,
  notice: (reason: string | null) => void,
  linkedReader = false,
) {
  const result = await processVisualDocumentAsync(
    {
      kind: "project",
      source: snapshot.source,
      setupSource: snapshot.setupSource,
    },
    signal,
  );
  if (signal.aborted || current().id !== snapshot.id) return null;
  if (
    result?.kind !== "project" ||
    result.projection.source !== snapshot.source ||
    result.projection.generated
  )
    throw new Error("This source needs the standard Visual editor.");
  const binding = linkedReader ? null : bindInk(snapshot, result.projection, submit);
  const editor = createInkEditor(
    host,
    snapshot.source,
    Math.max(280, Math.min(790, viewport.clientWidth - 48)),
    undefined,
    { viewport, pageHeight: 1020 },
    (start, old, next) => {
      if (!binding) {
        notice("Use Standard Visual to edit linked files.");
        return false;
      }
      if (signal.aborted || current().id !== binding.current().id) {
        notice("The file changed. Reopen before editing.");
        return false;
      }
      const error = binding.apply(start, old, next);
      notice(error);
      return error === null;
    },
  );
  host.dataset.inkBlocks = String(result.projection.blocks.length);
  host.dataset.inkPages = String(editor.pageCount());
  host.dataset.inkRaw = String(result.projection.rawBlocks);
  return { editor, current: binding?.current ?? (() => snapshot) };
}
