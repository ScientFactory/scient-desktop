import type { JSONContent } from "./nodes";

interface Range {
  readonly from: number;
  readonly to: number;
}

type Item = { readonly attrs?: JSONContent["attrs"] };
export function latexItemOpener(item: Item): string | null {
  const label: unknown = item.attrs?.sourceMeta?.itemSource;
  const opening: unknown = item.attrs?.latexExamItem?.opening;
  return label === undefined && opening === undefined ? null : JSON.stringify([label, opening]);
}

export interface LatexItemProof {
  readonly removed: readonly Range[];
  readonly edited: ReadonlySet<Range>;
}
