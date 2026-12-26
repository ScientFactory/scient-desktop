/** Font size and family choices shared by the Markdown and LaTeX Visual editors. */
import {
  FONT_CATALOGUE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  catalogueFont,
  normalizeFontSize,
  type CatalogueFont,
  type FontCategory,
} from "@scientfactory/scient-markdown/fonts";
import { msg, type Msg } from "gt-react";

import { isElementOfAnyWindow } from "~/lib/ownerWindow";

export { FONT_SIZE_MAX, FONT_SIZE_MIN, catalogueFont, normalizeFontSize };

/** Sizes offered in the size field's list, in points (Word's list). */
export const FONT_SIZE_PRESETS: ReadonlyArray<number> = [
  8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

const CATEGORY_LABELS: Readonly<Record<FontCategory, string | Msg>> = {
  serif: msg({ context: "font family" })`Serif`,
  "sans-serif": msg({ context: "font family" })`Sans serif`,
  monospace: msg({ context: "font family" })`Monospace`,
};

export interface FontGroup {
  readonly category: "serif" | "sans-serif" | "monospace";
  /** Resolve with `useMessages()` where it shows. */
  readonly label: string | Msg;
  readonly fonts: ReadonlyArray<CatalogueFont>;
}

/** The catalogue grouped for the picker, in catalogue order. */
export const FONT_GROUPS: ReadonlyArray<FontGroup> = (
  ["serif", "sans-serif", "monospace"] as const
).map((category) => ({
  category,
  label: CATEGORY_LABELS[category],
  fonts: FONT_CATALOGUE.filter((font) => font.category === category),
}));

const CSS_PIXELS_PER_POINT = 96 / 72;

function selectionElement(ownerWindow: Window): Element | null {
  const anchor = ownerWindow.getSelection()?.anchorNode;
  return anchor && isElementOfAnyWindow(anchor) ? anchor : (anchor?.parentElement ?? null);
}

/** The size in points that the text selected in the window is drawn at now, or null without a selection. */
export function measureSelectionSize(ownerWindow: Window): number | null {
  const element = selectionElement(ownerWindow);
  return element === null ? null : pointsOf(element);
}

/** The size in points that the text starting at a document position is drawn at, or null. */
export function drawnPointsAt(
  view: { domAtPos(pos: number, side?: number): { node: Node } },
  pos: number,
): number | null {
  // Side 1 resolves into the text after the position, not into the element around it.
  const { node } = view.domAtPos(pos, 1);
  const element = isElementOfAnyWindow(node) ? node : node.parentElement;
  return element === null ? null : pointsOf(element);
}

function pointsOf(element: Element): number | null {
  const pixels = Number.parseFloat(getComputedStyle(element).fontSize);
  // Nearest half point, so the stepper starts from a clean number (11.16 shows as 11).
  return normalizeFontSize(Math.round((pixels / CSS_PIXELS_PER_POINT) * 2) / 2);
}
