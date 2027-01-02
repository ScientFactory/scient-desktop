import { bindScientex } from "@scientfactory/scientex-integration";
import { mapVisualProjectRange, type VisualProjectSource } from "../latexProjectRanges";
import { withFileLineEnds } from "../latexSourceEditPlan";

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
  (project) => project.files,
);
