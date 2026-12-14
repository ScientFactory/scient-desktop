import type { JSONContent } from "@tiptap/core";

/** A list item as the writer compares it: its own opener and its own text blocks, not its items'. */
interface ReadItem {
  readonly opener: string | null;
  readonly first: string;
  readonly blocks: string[];
}

const textOf = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(textOf).join("");

/** An item's own opener (an `\item[X]` label, an exam opening); null for its list's plain one. */
function openerOf(item: JSONContent): string | null {
  const label: unknown = item.attrs?.sourceMeta?.itemSource;
  const opening: unknown = item.attrs?.latexExamItem?.opening;
  return label === undefined && opening === undefined ? null : JSON.stringify([label, opening]);
}

/** Every item in document order, and the text blocks that lie in no item. */
function readItems(nodes: readonly JSONContent[]) {
  const items: ReadItem[] = [];
  const outside: string[] = [];
  const visit = (node: JSONContent, owner: ReadItem | null) => {
    if (node.type === "listItem") {
      const first = node.content?.[0];
      const item: ReadItem = {
        opener: openerOf(node),
        first: first?.type === "paragraph" ? textOf(first) : "",
        blocks: [],
      };
      items.push(item);
      owner = item;
    } else if (node.type === "paragraph" || node.type === "heading") {
      (owner?.blocks ?? outside).push(textOf(node));
      return;
    }
    for (const child of node.content ?? []) visit(child, owner);
  };
  for (const node of nodes) visit(node, null);
  return { items, outside };
}

/** The runs of items that differ, as [before, after] index ranges, around items kept as they are. */
function changedRuns(before: readonly ReadItem[], after: readonly ReadItem[]) {
  const same = (left: ReadItem, right: ReadItem) =>
    left.opener === right.opener && left.blocks.join("\n") === right.blocks.join("\n");
  // The longest run of kept items, read from the end.
  const kept = before.map(() => after.map(() => 0));
  const length = (index: number, other: number) => kept[index]?.[other] ?? 0;
  for (let index = before.length - 1; index >= 0; index--)
    for (let other = after.length - 1; other >= 0; other--)
      kept[index]![other] = same(before[index]!, after[other]!)
        ? length(index + 1, other + 1) + 1
        : Math.max(length(index + 1, other), length(index, other + 1));
  const runs: { readonly before: number[]; readonly after: number[] }[] = [];
  let run = { before: [] as number[], after: [] as number[] };
  let index = 0;
  let other = 0;
  while (index < before.length || other < after.length) {
    const left = before[index];
    const right = after[other];
    if (left && right && same(left, right)) {
      if (run.before.length || run.after.length) runs.push(run);
      run = { before: [], after: [] };
      index += 1;
      other += 1;
    } else if (right && (!left || length(index, other + 1) >= length(index + 1, other))) {
      run.after.push(other);
      other += 1;
    } else {
      run.before.push(index);
      index += 1;
    }
  }
  if (run.before.length || run.after.length) runs.push(run);
  return runs;
}

/**
 * Whether every item with an opener of its own still owns it: kept, edited in place, or taken
 * out with its text. An item whose text stays while its opener goes (joined into another item,
 * lifted out of its list) would lose its points, mark or label, or give them to other text.
 */
export function latexItemOpenersKept(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
): boolean {
  const old = readItems(before);
  const next = readItems(after);
  return changedRuns(old.items, next.items).every((run) => {
    // One item for one: an edit inside it, or of its opener.
    if (run.before.length === 1 && run.after.length === 1) return true;
    const owners = new Set<number>();
    const texts = [...run.after.flatMap((index) => next.items[index]!.blocks), ...next.outside];
    return run.before.every((index) => {
      const item = old.items[index]!;
      if (item.opener === null) return true;
      // The item that keeps its opener and starts as it did continues it.
      const owner = run.after.find(
        (other) =>
          !owners.has(other) &&
          next.items[other]!.opener === item.opener &&
          (item.first === "" || next.items[other]!.first.startsWith(item.first.slice(0, 1))),
      );
      if (owner !== undefined) owners.add(owner);
      return owner !== undefined || !item.first || !texts.some((text) => text.includes(item.first));
    });
  });
}
