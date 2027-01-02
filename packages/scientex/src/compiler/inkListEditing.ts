import type { InkAction, InkPoint } from "../display";
import { latexNeedsArgumentSeparator, latexNeedsCommandSeparator } from "../latexSourceSyntax";
import type { EditContext, EditTarget } from "./inkEditContext";
import type { Entry } from "./inkProjection";
import { listBodyRange, listItems } from "./inkLists";
import type { LatexListItemSource } from "./lists";
import { isBalancedLatexSlice } from "./syntax";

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
  if (entry.block.listAccess) return;
  const field = entry.view.fields[p.field];
  if (!field) return;
  const start = entry.ranges[p.field]!;
  const slideList = slideLists.get(field);
  const meta = entry.view.slide ? slideList : { items: listItems(entry.block) };
  if (
    !meta?.items ||
    field.math ||
    field.styles?.length ||
    entry.source.slice(start, start + field.text.length) !== field.text
  )
    return;
  // Spaces typed before the first word lie outside the parsed body.
  const first = start + field.text.length - field.text.trimStart().length;
  let items = meta.items;
  let base = slideList?.base ?? 0,
    close = slideList?.close ?? entry.source.length;
  let parent: Item | undefined;
  for (;;) {
    const index = items.findIndex(
      (item) =>
        item.from + base <= start &&
        (start < base + item.to ||
          (start === base + item.to && item.bodyFrom === item.bodyTo && !field.text)),
    );
    const item = items[index];
    if (!item) return;
    const here: Item = { items, index, base, close, ...(parent ? { parent } : {}) };
    if (slideList) {
      // Only split a literal body. Copying a reveal specification or a
      // custom marker onto a new item could change the slide's timing.
      if (
        !/^\\item\s*$/u.test(entry.source.slice(base + item.from, start)) ||
        (item.bodyFrom !== item.bodyTo && start + field.text.length < base + item.bodyTo)
      )
        return;
      return here;
    }
    const origin = base + item.bodyFrom;
    const child = item.blocks.find(
      (b) => listItems(b) && start >= origin + b.from && start < origin + b.to,
    );
    const nested = child && listItems(child);
    if (!nested) {
      if (item.bodyFrom === item.bodyTo) return here;
      // Only text directly in the item can take a new \item. An argument, a quotation
      // or a table cell inside it cannot.
      const text = item.blocks.find((b) => first >= origin + b.from && first <= origin + b.to);
      if (
        !text ||
        (text.node.type !== "paragraph" &&
          (text.node.type !== "latexRawBlock" || /^\\begin\s*\{/u.test(text.source))) ||
        !isBalancedLatexSlice(entry.source.slice(origin + text.from, start))
      )
        return;
      return here;
    }
    base += item.bodyFrom + child.from;
    close = base + child.source.length;
    items = nested;
    parent = here;
  }
}

// What lies between two joined items is deleted. Keep them apart when that is more than a marker.
function joinRange(entry: Entry, here: Item, field: number, previous: boolean) {
  const { items, index, base } = here;
  const j = previous ? index : index + 1;
  // A slide join has two verified, single-field items. Use their live
  // edges so an empty item keeps the newline before the closing command.
  const right = previous ? field : field + 1;
  const from = entry.view.slide
    ? entry.ranges[right - 1]! + entry.view.fields[right - 1]!.text.length
    : listBodyRange(entry, items[j - 1]!, base).to;
  const to = entry.view.slide ? entry.ranges[right]! : listBodyRange(entry, items[j]!, base).from;
  const gap = entry.source.slice(from, to);
  if (!/^\s*\\item\s*$/u.test(gap)) return null;
  // Enter adds just a line break, indentation and one marker space.
  // Text spaces on either side belong to the words being rejoined.
  const split = /^([ \t]*)\r?\n[ \t]*\\item ([ \t]*)$/u.exec(gap);
  if (!split) return { from, to, padding: "" };
  return {
    from: from + split[1]!.length,
    to: itemTextStart(entry.source, to),
    padding: split[2]!,
  };
}

// An empty group protects a literal [ from becoming the optional item label.
function itemTextStart(source: string, offset: number) {
  return source.startsWith("{}[", offset) ? offset + 2 : offset;
}

// Splitting an empty last item leaves the list. The item goes, and with its only item the list.
function leavesList(entry: Entry, { items, index, base }: Item) {
  const item = items[index]!;
  if (item.bodyFrom !== item.bodyTo || index < items.length - 1) return null;
  const from = base + item.from,
    to = base + item.to;
  const lead = index
    ? ""
    : entry.source
        .slice(base, from)
        .replace(/^\\begin\{(?:itemize|enumerate)\}\s*(?:\[(?:[^[\]{}%]|\{[^{}%]*\})*\])?/u, "");
  return {
    from,
    to,
    allowed: !entry.view.slide && !lead.trim() && /^\\item\s*$/u.test(entry.source.slice(from, to)),
  };
}

/** What a whole list can become without losing a label, a comment or a counter command. */
export function listConversion(entry: Entry) {
  if (entry.block.listAccess) return null;
  const { source } = entry;
  const opening = /^\\begin\{(itemize|enumerate)\}(?!\s*\[)/u.exec(source);
  const items = listItems(entry.block);
  if (!opening || !items?.length || /counter\s*\{\s*enum/u.test(source)) return null;
  const environment = opening[1] as "itemize" | "enumerate";
  const end = `\\end{${environment}}`;
  const close = source.lastIndexOf(end);
  if (source.slice(close).trimEnd() !== end) return null;
  let at = opening[0].length;
  let bodies: string[] | null = [];
  for (const item of items) {
    const body = listBodyRange(entry, item);
    const outside = source.slice(at, item.from) + source.slice(item.bodyTo, item.to);
    // Each body must be one block with text to hold the caret.
    if (
      outside.trim() ||
      !/^\\item\s*$/u.test(source.slice(item.from, item.bodyFrom)) ||
      (item.bodyFrom !== item.bodyTo &&
        (item.blocks.length !== 1 ||
          !entry.ranges.some((start) => start >= body.from && start <= body.to)))
    ) {
      bodies = null;
      break;
    }
    bodies.push(source.slice(body.from, body.to));
    at = item.to;
  }
  return { environment, close, bodies };
}

export function listActions(entry: Entry, p: InkPoint, actions: InkAction[]) {
  const here = itemAt(entry, p);
  if (!here) return;
  const { items, index, base } = here;
  const at = entry.ranges[p.field]! + p.caret;
  const body = listBodyRange(entry, items[index]!, base);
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
  if (leavesList(entry, here)?.allowed !== false) actions.push("split");
  const start = itemTextStart(entry.source, body.from);
  if (index && at === start && joinRange(entry, here, p.field, true)) actions.push("joinPrevious");
  if (index + 1 < items.length && at === body.to && joinRange(entry, here, p.field, false))
    actions.push("joinNext");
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
  // `count` is how many items the list at `offset` must then have.
  function replace(value: string, offset: number, count: number) {
    const next = compile(current, value);
    if (!next || (current.view.slide ? !next.view.slide : !next.view.list)) return false;
    const field = next.ranges.findIndex((start, j) => {
      const run = next.view.fields[j]!;
      if (run.math) return false;
      // An empty new item can inherit the old line's trailing padding.
      if (start > offset) return !run.text && /^[ \t]*$/u.test(value.slice(offset, start));
      return start + run.text.length >= offset;
    });
    if (field < 0) return false;
    const point = { block: i, field, caret: Math.max(0, offset - next.ranges[field]!) };
    if (current.view.slide && slideLists.get(next.view.fields[field]!)?.base !== base) return false;
    if (itemAt(next, point)?.items.length !== count) return false;
    return commit({ at: i, before, after: { items: [next], point } });
  }
  if (action !== "split") {
    if (end !== p.caret) return false;
    const range = joinRange(current, here, k, action === "joinPrevious");
    if (!range) return false;
    const { from, to } = range;
    const head = source.slice(0, from);
    const tail = range.padding + source.slice(to);
    const separator = latexNeedsArgumentSeparator(head, tail)
      ? "{}"
      : /^[A-Za-z@]/u.test(tail) && latexNeedsCommandSeparator(head, tail)
        ? " "
        : "";
    return replace(head + separator + tail, from + separator.length, items.length - 1);
  }
  const leaving = leavesList(current, here);
  if (leaving) {
    if (!leaving.allowed) return false;
    const { from, to } = leaving;
    // Drop just the empty item's line, leaving the closing command's indent intact.
    const cut = from - indent(from).length;
    const until = Math.max(from + 5, to - indent(to).length);
    const keptSource = source.slice(0, cut) + source.slice(until);
    if (parent) {
      const insert = line(parent.base + parent.items[parent.index]!.from);
      const prefix = index
        ? keptSource.slice(0, close - (until - cut))
        : source.slice(0, base).trimEnd();
      return replace(
        prefix + insert + source.slice(close),
        prefix.length + insert.length,
        parent.items.length + 1,
      );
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
  const tail = source.slice(start + end);
  const prefix = source.slice(0, start + p.caret) + insert;
  // Whitespace immediately after the item marker is syntax, not a field.
  const spaces = target.field.text.slice(end).match(/^[ \t]*/u)![0].length;
  if (latexNeedsArgumentSeparator(insert, tail)) {
    // Keep a literal bracket from turning into the new item's optional label.
    const left = prefix + tail.slice(0, spaces) + "{}";
    return replace(left + tail.slice(spaces), left.length, items.length + 1);
  }
  return replace(prefix + tail, prefix.length + spaces, items.length + 1);
}
