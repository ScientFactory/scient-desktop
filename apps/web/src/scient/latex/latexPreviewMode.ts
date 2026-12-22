import * as Schema from "effect/Schema";
import { getLocalStorageItem } from "~/hooks/useLocalStorage";

/**
 * Scient-owned browser storage keeps the `scient.` prefix and a camelCase
 * name, so nothing this fork remembers can collide with an inherited
 * `t3code.*` key or be mistaken for one when a profile is inspected.
 */
export const LATEX_PREVIEW_MODE_STORAGE_KEY = "scient.latexPreviewMode";
export const LATEX_SPLIT_PREVIEW_STORAGE_KEY = "scient.latexSplitPreview";
export const LATEX_SPLIT_RATIO_STORAGE_KEY = "scient.latexSplitRatio";

export const LATEX_PREVIEW_MODES = ["source", "split", "visual", "pdf"] as const;
export type ScientLatexPreviewMode = (typeof LATEX_PREVIEW_MODES)[number];

export const LATEX_SPLIT_PREVIEWS = ["visual", "pdf"] as const;
export type ScientLatexSplitPreview = (typeof LATEX_SPLIT_PREVIEWS)[number];
export function normalizeLatexSplitPreview(
  value: string | null | undefined,
): ScientLatexSplitPreview {
  return value === "visual" ? "visual" : "pdf";
}

export const DEFAULT_LATEX_PREVIEW_MODE: ScientLatexPreviewMode = "visual";

export function normalizeLatexPreviewMode(
  value: string | null | undefined,
): ScientLatexPreviewMode {
  return LATEX_PREVIEW_MODES.find((mode) => mode === value) ?? DEFAULT_LATEX_PREVIEW_MODE;
}

export function initialPreviewMode(): ScientLatexPreviewMode {
  try {
    return normalizeLatexPreviewMode(
      getLocalStorageItem(LATEX_PREVIEW_MODE_STORAGE_KEY, Schema.String),
    );
  } catch (error) {
    console.error(error);
    return normalizeLatexPreviewMode(null);
  }
}

export function initialSplitPreview(): ScientLatexSplitPreview {
  try {
    const stored = getLocalStorageItem(LATEX_SPLIT_PREVIEW_STORAGE_KEY, Schema.String);
    if (stored !== null) return normalizeLatexSplitPreview(stored);
    const previousView = getLocalStorageItem(LATEX_PREVIEW_MODE_STORAGE_KEY, Schema.String);
    return previousView === "visual" ? "visual" : "pdf";
  } catch (error) {
    console.error(error);
    return "pdf";
  }
}

/** A line reveal can redirect a remembered view to Source. Defer to
 * the surface in that case unless there is an explicit presentation. */
export function intendsLatexVisual(
  requested: ScientLatexPreviewMode | undefined,
  revealLine: number | null,
): boolean {
  if (!requested && revealLine !== null) return false;
  const mode = requested ?? initialPreviewMode();
  return mode === "visual" || (mode === "split" && initialSplitPreview() === "visual");
}
