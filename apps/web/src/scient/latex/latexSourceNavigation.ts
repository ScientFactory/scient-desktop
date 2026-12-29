import type { MouseEvent } from "react";
import { sourceOffset } from "../math/input/sourceAdapter";
import { mapVisualProjectRange, type VisualProjectSource } from "./latexProjectRanges";

export interface LatexSourceNavigation {
  readonly requestId: number;
  readonly path: string;
  readonly source: string;
  readonly line: number;
}

export interface LatexVisualNavigation {
  readonly requestId: number;
  readonly snapshotId: string;
  readonly source: string;
  readonly from: number;
  readonly to: number;
}

export function sourcePositionFromPointerEvent(event: MouseEvent<HTMLElement>) {
  for (const candidate of event.nativeEvent.composedPath()) {
    if (!(candidate instanceof HTMLElement)) continue;
    if (candidate.closest("input,textarea,select,[data-line-annotation]")) return null;
    const raw = candidate.dataset.line;
    if (raw === undefined) continue;
    const line = Number(raw);
    if (!Number.isSafeInteger(line) || line < 1) return null;
    return { line, column: 0 };
  }
  return null;
}

/** Reverse the include mapping only for the exact draft the source pane displayed. */
export function projectVisualNavigation(
  project: VisualProjectSource,
  target: LatexSourceNavigation,
): LatexVisualNavigation | null {
  const file = project.files.get(target.path);
  if (!file || file.contents !== target.source) return null;
  const line = target.source.split(/\r\n|[\r\n]/u)[target.line - 1];
  if (line === undefined) return null;
  const start = sourceOffset(target.source, { line: target.line - 1, character: 0 });
  const end = start + Math.max(1, line.length);
  const mapped = mapVisualProjectRange(project, {
    snapshotId: project.editorSnapshot.id,
    physical: {
      path: target.path,
      revision: file.revision,
      owner: file.owner,
      from: start,
      to: end,
    },
  });
  if (!mapped) return null;
  return {
    requestId: target.requestId,
    snapshotId: mapped.snapshotId,
    source: project.document.source,
    ...mapped.assembled,
  };
}
