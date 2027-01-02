import type { InkAction, InkPoint } from "../display";
import type { EditContext, EditTarget } from "./inkEditContext";
import type { Entry } from "./inkProjection";
import type { LatexListItemSource } from "./lists";

type Item = {
  items: readonly LatexListItemSource[];
  index: number;
  base: number;
  close: number;
  parent?: Item;
};

// A slide owns several independent lists. Keep their parser metadata on the
// projected fields so a title or a neighboring list can never become a target.
type ListRange = Pick<Item, "items" | "base" | "close">;
export const slideLists = new WeakMap<Entry["view"]["fields"][number], ListRange>();

// Source ranges in a nested list are relative to that list, not the outer block.
// Only edit a literal run. Never split a command, label or formula in half.
function itemAt(entry: Entry, p: InkPoint) {
  const field = entry.view.fields[p.field];
  if (!field) return;
  const start = entry.ranges[p.field]!;
  const slideList = slideLists.get(field);
  const meta = entry.view.slide ? slideList : entry.block.node.attrs?.sourceMeta;
  if (
    !meta?.items ||
    field.math ||
    field.styles?.length ||
    entry.source.slice(start, start + field.text.length) !== field.text
  )
    return;
  let items = meta.items;
  let base = slideList?.base ?? 0,
    close = slideList?.close ?? entry.source.length;
  let parent: Item | undefined;
  for (;;) {
    const index = items.findIndex((item) => item.from + base <= start && start < base + item.to);
    const item = items[index];
    if (!item) return;
    const here: Item = { items, index, base, close, ...(parent ? { parent } : {}) };
    if (slideList) {
      // Only split a literal body. Copying a reveal specification or a
      // custom marker onto a new item could change the slide's timing.
      if (
        !/^\\item\s*$/u.test(entry.source.slice(base + item.from, start)) ||
        (item.bodyFrom !== item.bodyTo &&
          (start !== base + item.bodyFrom || start + field.text.length < base + item.bodyTo))
      )
        return;
      return here;
    }
    const child = item.blocks.find(
      (b) =>
        b.node.attrs?.sourceMeta?.items &&
        start >= base + item.bodyFrom + b.from &&
        start < base + item.bodyFrom + b.to,
    );
    const nested = child?.node.attrs?.sourceMeta?.items;
    if (!child || !nested) {
      if (start < base + item.bodyFrom && item.bodyFrom !== item.bodyTo) return;
      return here;
    }
    base += item.bodyFrom + child.from;
    close = base + child.source.length;
    items = nested;
    parent = here;
  }
}

export function listActions(entry: Entry, p: InkPoint, actions: InkAction[]) {
  const here = itemAt(entry, p);
  if (!here) return;
  const { items, index, base } = here;
  const at = entry.ranges[p.field]! + p.caret;
  const current = items[index]!;
  if (entry.view.slide) {
    const field = entry.view.fields[p.field]!;
    const adjacent = (delta: number) => {
      const other = itemAt(entry, { ...p, field: p.field + delta });
      return other?.items === items && other.index === index + delta;
    };
    if (field.text) actions.push("split");
    if (p.caret === 0 && adjacent(-1)) actions.push("joinPrevious");
    if (p.caret === field.text.length && adjacent(1)) actions.push("joinNext");
    return;
  }
  actions.push("split");
  if (index && at === base + current.bodyFrom) actions.push("joinPrevious");
  if (index + 1 < items.length && at === base + current.bodyTo) actions.push("joinNext");
}

export function editList(edit: EditContext, target: EditTarget, action: InkAction) {
  const { current, p, end, i, k, before } = target;
  const here = itemAt(current, p);
  if (!here) return false;
  const { items, index, base, parent, close } = here;
  const item = items[index]!;
  const { source, gap } = current;
  const { compile, compileFresh, commit } = edit;
  const eol = edit.lineEnd(i);
  const indent = (pos: number) =>
    /^[\t ]*$/u.test(source.slice(source.lastIndexOf("\n", pos - 1) + 1, pos))
      ? source.slice(source.lastIndexOf("\n", pos - 1) + 1, pos)
      : "";
  const line = (pos: number) => eol + indent(pos) + "\\item ";
  function replace(value: string, offset: number) {
    const next = compile(current, value);
    if (!next || (current.view.slide ? !next.view.slide : !next.view.list)) return false;
    const field = next.ranges.findIndex(
      (start, j) =>
        start <= offset &&
        start + next.view.fields[j]!.text.length >= offset &&
        !next.view.fields[j]!.math,
    );
    if (field < 0) return false;
    if (current.view.slide) {
      const list = slideLists.get(next.view.fields[field]!);
      if (list?.base !== base || list.items.length !== items.length + (action === "split" ? 1 : -1))
        return false;
    }
    return commit({
      at: i,
      before,
      after: { items: [next], point: { block: i, field, caret: offset - next.ranges[field]! } },
    });
  }
  if (action !== "split") {
    if (end !== p.caret) return false;
    const j = action === "joinPrevious" ? index : index + 1;
    // A slide join has two verified, single-field items. Use their live
    // edges so an empty item keeps the newline before the closing command.
    const right = action === "joinPrevious" ? k : k + 1;
    const from = current.view.slide
      ? current.ranges[right - 1]! + current.view.fields[right - 1]!.text.length
      : base + items[j - 1]!.bodyTo;
    const to = current.view.slide ? current.ranges[right]! : base + items[j]!.bodyFrom;
    if (!/^\s*\\item\s*$/u.test(source.slice(from, to))) return false;
    return replace(source.slice(0, from) + source.slice(to), from);
  }
  if (item.bodyFrom === item.bodyTo && index === items.length - 1) {
    if (current.view.slide) return false;
    const from = base + item.from,
      to = base + item.to;
    if (!/^\\item\s*$/u.test(source.slice(from, to))) return false;
    // Drop just the empty item's line, leaving the closing command's indent intact.
    const cut = from - indent(from).length;
    const until = Math.max(from + 5, to - indent(to).length);
    const keptSource = source.slice(0, cut) + source.slice(until);
    if (parent) {
      const insert = line(parent.base + parent.items[parent.index]!.from);
      const prefix = index
        ? keptSource.slice(0, close - (until - cut))
        : source.slice(0, base).trimEnd();
      return replace(prefix + insert + source.slice(close), prefix.length + insert.length);
    }
    const empty = compileFresh("", gap, "after-list");
    const kept = index ? compile(current, keptSource, false, eol + eol) : null;
    if (!empty || (index && !kept)) return false;
    return commit({
      at: i,
      before,
      after: {
        items: kept ? [kept, empty] : [empty],
        point: { block: kept ? i + 1 : i, field: 0, caret: 0 },
      },
    });
  }
  const start = current.ranges[k]!;
  const insert = line(base + item.from);
  const prefix = source.slice(0, start + p.caret) + insert;
  const tail = source.slice(start + end);
  // Whitespace immediately after the item marker is syntax, not a field.
  const spaces = target.field.text.slice(end).match(/^[ \t]*/u)![0].length;
  return replace(prefix + tail, prefix.length + spaces);
}
