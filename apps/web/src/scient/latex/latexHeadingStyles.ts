import { LATEX_HEADING_STYLES } from "./latexVisualDocument";

/** The heading levels the Text menu offers for a document class, in menu order. Part is separate. */
export function latexDocumentHeadingStyles(documentClass: string) {
  return LATEX_HEADING_STYLES.filter(
    (style) =>
      style.command !== "chapter" ||
      /^(?:report|book|memoir|scrreprt|scrbook)$/u.test(documentClass),
  ).map((style) => (style.command === "chapter" ? { ...style, level: 0 as const } : style));
}
