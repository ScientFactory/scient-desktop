export const LATEX_LIST_LEVELS = ["i", "ii", "iii", "iv"] as const;

export const LATEX_COUNTER_STYLES = {
  arabic: "decimal",
  alph: "lower-alpha",
  Alph: "upper-alpha",
  roman: "lower-roman",
  Roman: "upper-roman",
} as const;

/** Alternating literal text and counter names, including any empty outer text. */
export const latexListLabelParts = (template: string) =>
  template.split(/\\(arabic|alph|Alph|roman|Roman)\*/u);

/** How enumerate counts items, for the editor's nodes and their JSON alike. */
type Attributes = { readonly [name: string]: unknown } | null | undefined;

/** Items that step the counter: `\item[marker]` does not. */
export function latexAutomaticItems(items: readonly { readonly attrs?: Attributes }[]): number {
  return items.filter(
    (item) =>
      typeof (item.attrs?.sourceMeta as { itemLabel?: unknown } | undefined)?.itemLabel !==
      "string",
  ).length;
}

/**
 * The number of the first item of numbered list `target`, as enumerate counts: each numbered
 * list before it in `blocks`, at the same depth, leaves its last number for a list that resumes.
 */
export function latexListStart<T>(
  blocks: readonly T[],
  target: T,
  read: (node: T) => {
    readonly type: string;
    readonly attrs: Attributes;
    readonly children: readonly T[];
  },
): number {
  const counters = new Map<number, number>();
  let result: number | null = null;
  const visit = (node: T, level: number) => {
    if (result !== null) return;
    const { type, attrs, children } = read(node);
    if (type === "orderedList") {
      level += 1;
      const start =
        attrs?.resume === true ? (counters.get(level) ?? 0) + 1 : Number(attrs?.start ?? 1);
      counters.set(level, start + latexAutomaticItems(children.map(read)) - 1);
      if (node === target) {
        result = start;
        return;
      }
    }
    for (const child of children) visit(child, level);
  };
  for (const block of blocks) visit(block, 0);
  return result ?? 1;
}
