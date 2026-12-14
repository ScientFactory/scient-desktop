/**
 * Each list or item attribute: `authored` content the writer compares (some through their
 * authored part), `derived` values read from the source around the node, never compared and read
 * again after every accepted edit, or the node's `place` in the source.
 */
export const LATEX_LIST_ATTRIBUTES = {
  orderedList: {
    authored: [
      "referenceLabel",
      "latexCommand",
      "unnumbered",
      "latexExamList",
      "resume",
      "latexListOptions",
      "latexListLead",
      "start",
      "type",
    ],
    derived: ["latexListNumbers", "latexListLeadPieces"],
    place: ["sourceId", "sourceMeta"],
  },
  bulletList: {
    authored: [
      "referenceLabel",
      "latexCommand",
      "unnumbered",
      "resume",
      "latexListOptions",
      "latexListLead",
    ],
    derived: ["latexListLeadPieces"],
    place: ["sourceId", "sourceMeta"],
  },
  listItem: {
    authored: ["latexExamItem"],
    derived: ["latexCounterStep", "latexExamHere", "latexItemNumbers"],
    place: ["sourceMeta"],
  },
} as const satisfies Record<
  string,
  { authored: readonly string[]; derived: readonly string[]; place: readonly string[] }
>;

/**
 * Whether the writer compares `key` on a node of `type` as content: on a list or an item, only
 * what is declared authored or its place, so nothing read from the source vetoes an edit.
 */
export function isLatexListCompared(type: string | undefined, key: string): boolean {
  const kinds = LATEX_LIST_ATTRIBUTES[type as keyof typeof LATEX_LIST_ATTRIBUTES];
  return (
    !kinds ||
    (kinds.authored as readonly string[]).includes(key) ||
    (kinds.place as readonly string[]).includes(key)
  );
}
