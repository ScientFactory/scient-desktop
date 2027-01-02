import { bindScientex } from "@scientfactory/scientex-integration";
import { mapVisualProjectRange, type VisualProjectSource } from "../latexProjectRanges";
import { withFileLineEnds } from "../latexSourceEditPlan";
import type { VisualProjectFile } from "../latexProjectVisual";

export const createInkSession = bindScientex<VisualProjectSource>(
  (project, range) => {
    const mapped = mapVisualProjectRange(project, range);
    if (!mapped) return null;
    const file = project.files.get(mapped.physical.path);
    if (!file) return null;
    return {
      physical: {
        ...mapped.physical,
        normalizeInsertion: (text) => withFileLineEnds(file.contents, text),
      },
    };
  },
  ({ files, document }) => {
    // The host can still have the previous pathname cached after a move.
    // Only the paths in this assembly can supply bytes for an inverse edit.
    if (files.size === document.paths.length && document.paths.every((path) => files.has(path)))
      return files;
    const current = new Map<string, VisualProjectFile>();
    for (const path of document.paths) {
      const file = files.get(path);
      if (file) current.set(path, file);
    }
    return current;
  },
);
