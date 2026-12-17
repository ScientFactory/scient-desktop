import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { latexExamItemCommand } from "./latexExamLists";
import { latexHeadingSource } from "./latexHeadingSource";
import { latexHasCounterCommand } from "./latexListCounters";
import { latexAutomaticItems } from "./latexListNumbering";
import { latexListOptionsSource } from "./latexListOptions";
import { latexMovesReferencedLabel, latexWithoutLabels } from "./latexLabelOwners";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import {
  LATEX_HEADING_STYLES,
  projectLatexVisualDocument,
  type LatexVisualDocument,
} from "./latexVisualDocument";

/**
 * Block formatting written as one exact source replacement: the original bytes of the blocks are
 * kept and only wrapper text is added or removed. An edit is offered only once projecting the
 * changed source around it shows the expected blocks with unchanged neighbours.
 */
export interface LatexBlockSource {
  readonly projection: LatexVisualDocument;
  /** The preamble, or its parsed setup. */
  readonly setup: string | NonNullable<LatexVisualDocument["setup"]>;
  /** In a project, whether one occurrence of one file holds `[from, to)` without a break. */
  readonly owns?: (from: number, to: number) => boolean;
}

/**
 * The top-level children a selection covers. A range that ends at the first text position of a
 * block does not reach into it; one that ends anywhere later in it, even inside a nested item,
 * does.
 */
export function latexTopLevelRange(state: Pick<EditorState, "doc" | "selection">) {
  const { selection, doc } = state;
  const { $from, $to } = selection;
  if ($from.depth === 0 || $to.depth === 0) return null;
  const first = $from.index(0);
  let last = $to.index(0);
  if (last > first) {
    const start = Selection.findFrom(doc.resolve($to.before(1)), 1, true);
    if (start?.from === $to.pos) last -= 1;
  }
  return { first, last };
}

/** The top-level paragraphs a text selection covers, when it covers nothing else. */
export function latexParagraphSelection(state: Pick<EditorState, "doc" | "selection">) {
  if (state.selection instanceof NodeSelection) return null;
  const range = latexTopLevelRange(state);
  if (!range) return null;
  for (let index = range.first; index <= range.last; index++)
    if (state.doc.child(index).type.name !== "paragraph") return null;
  return range;
}

/** Consecutive top-level blocks, as indices into the projection's blocks. */
export interface LatexBlockTarget {
  readonly index: number;
  readonly count: number;
}

/**
 * The source blocks behind document children `first` to `last`, when each is editable and has a
 * source range of its own. Generated content, such as a loop's iterations, shares one range.
 */
export function latexBlockTarget(
  doc: ProseMirrorNode,
  projection: LatexVisualDocument,
  first: number,
  last: number,
): LatexBlockTarget | null {
  if (first < 0 || last < first || last >= doc.childCount) return null;
  const { blocks } = projection;
  const index = blocks.findIndex((block) => block.id === doc.child(first).attrs.sourceId);
  const count = last - first + 1;
  if (index < 0 || index + count > blocks.length) return null;
  for (let offset = 0; offset < count; offset++) {
    const block = blocks[index + offset]!;
    if (
      block.id !== doc.child(first + offset).attrs.sourceId ||
      !block.editable ||
      block.from >= block.to ||
      (offset > 0 && block.from < blocks[index + offset - 1]!.to)
    )
      return null;
  }
  const from = blocks[index]!.from;
  const to = blocks[index + count - 1]!.to;
  const shared = blocks.some(
    (block, position) =>
      (position < index || position >= index + count) && block.from < to && block.to > from,
  );
  return shared ? null : { index, count };
}

const POSITIONAL_ATTRS = new Set(["sourceId", "sourceMeta", "raw"]);

/** A projected node without the attributes that record where its source was. */
function shape(node: JSONContent): JSONContent {
  const { attrs, content, ...rest } = node;
  const kept = attrs
    ? Object.entries(attrs).filter(([key, value]) => !POSITIONAL_ATTRS.has(key) && value != null)
    : [];
  return {
    ...rest,
    ...(kept.length ? { attrs: Object.fromEntries(kept) } : {}),
    ...(content ? { content: content.map(shape) } : {}),
  };
}

export const latexSameNodes = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);
const same = latexSameNodes;

/** Inline content without the spaces at its ends, which LaTeX does not show either. */
export function latexTrimmedInline(content: readonly JSONContent[]): JSONContent[] {
  const result = [...content];
  const trim = (index: number, text: (value: string) => string) => {
    const node = result[index];
    if (node?.type !== "text" || node.text === undefined) return;
    const value = text(node.text);
    if (value) result[index] = { ...node, text: value };
    else result.splice(index, 1);
  };
  trim(result.length - 1, (value) => value.trimEnd());
  trim(0, (value) => value.trimStart());
  return result;
}

/**
 * Projects the target blocks and their neighbours before and after replacing `[from, to)`. The
 * neighbours must come out unchanged: a replacement may not merge into or swallow them.
 */
export function latexBlockReplacementProof(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  from: number,
  to: number,
  replacement: string,
): { readonly targets: JSONContent[]; readonly result: JSONContent[] } | null {
  const { projection, setup } = context;
  const { blocks, source } = projection;
  const previous = blocks[target.index - 1];
  const next = blocks[target.index + target.count];
  const start = previous?.from ?? blocks[target.index]!.from;
  const end = next?.to ?? blocks[target.index + target.count - 1]!.to;
  if (from < start || to > end || from > to) return null;
  const project = (text: string) =>
    (projectLatexVisualDocument(text, 0, setup).content.content ?? []).map(shape);
  // A neighbour's range can hold several blocks, such as a loop's iterations.
  const first = blocks[target.index]!.from;
  const last = blocks[target.index + target.count - 1]!.to;
  const before = blocks.filter((block) => block.from >= start && block.to <= first).length;
  const after = blocks.filter((block) => block.from >= last && block.to <= end).length;
  const original = project(source.slice(start, end));
  if (original.length !== before + target.count + after) return null;
  const changed = project(source.slice(start, from) + replacement + source.slice(to, end));
  if (
    changed.length < before + after ||
    !same(changed.slice(0, before), original.slice(0, before)) ||
    !same(changed.slice(changed.length - after), original.slice(original.length - after))
  )
    return null;
  return {
    targets: original.slice(before, before + target.count),
    result: changed.slice(before, changed.length - after),
  };
}

/** One patch over the whole range, so a project maps it as one contiguous interval. */
export function latexBlockReplacement(
  source: string,
  from: number,
  to: number,
  replacement: string,
): LatexSourceEdit {
  return {
    source,
    patches: [{ start: from, end: to, expected: source.slice(from, to), replacement }],
  };
}

export const latexSourceLineEnding = (source: string) => (source.includes("\r\n") ? "\r\n" : "\n");

export type LatexParagraphFormat =
  | { readonly kind: "heading"; readonly level: number; readonly unnumbered: boolean }
  | { readonly kind: "list"; readonly list: "bulletList" | "orderedList" }
  | { readonly kind: "quote" };

/** `paragraph` without `visible` at its start, when that is plain text there. */
function withoutPrefix(paragraph: JSONContent, visible: string): JSONContent | null {
  const [head, ...rest] = paragraph.content ?? [];
  if (head?.type !== "text" || head.marks?.length || !head.text?.startsWith(visible)) return null;
  const text = head.text.slice(visible.length);
  return { ...paragraph, content: text ? [{ ...head, text }, ...rest] : rest };
}

const LIST_ENVIRONMENTS = { bulletList: "itemize", orderedList: "enumerate" } as const;
const memo = new WeakMap<LatexVisualDocument, Map<string, LatexSourceEdit | string | null>>();

/** One result per projection and key: menus ask again on every transaction. */
export function latexMemoizedEdit(
  projection: LatexVisualDocument,
  key: string,
  compute: () => LatexSourceEdit | null,
): LatexSourceEdit | null {
  return memoized(projection, key, compute);
}

function memoized<Plan extends LatexSourceEdit | string | null>(
  projection: LatexVisualDocument,
  key: string,
  compute: () => Plan,
): Plan {
  const entries = memo.get(projection) ?? new Map<string, LatexSourceEdit | string | null>();
  memo.set(projection, entries);
  if (!entries.has(key)) {
    const edit = compute();
    // A referenced label that stays keeps what numbers it.
    const moves =
      typeof edit === "object" &&
      edit &&
      latexMovesReferencedLabel(
        edit.source,
        applyDocumentSourcePatches(edit.source, edit.patches),
        edit.patches,
      );
    entries.set(key, moves ? null : edit);
  }
  return entries.get(key) as Plan;
}

/**
 * Makes whole top-level paragraphs headings, one list or one quote by wrapping their source.
 * With `prefix`, the paragraph's typed prefix, as shown, is the only other text removed.
 */
export function latexParagraphFormatEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  format: LatexParagraphFormat,
  prefix?: string,
): LatexSourceEdit | null {
  if (prefix !== undefined) return paragraphFormatEdit(context, target, format, prefix);
  const variant =
    format.kind === "heading"
      ? `${format.level}${format.unnumbered ? "*" : ""}`
      : format.kind === "list"
        ? format.list
        : "";
  return latexMemoizedEdit(
    context.projection,
    `${target.index}:${target.count}:${format.kind}:${variant}`,
    () => paragraphFormatEdit(context, target, format),
  );
}

function paragraphFormatEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  format: LatexParagraphFormat,
  prefix?: string,
): LatexSourceEdit | null {
  const { source, blocks } = context.projection;
  const first = blocks[target.index]!;
  const last = blocks[target.index + target.count - 1]!;
  // A typed prefix is written as typed, except that `#` is escaped.
  const prefixSource = prefix?.replaceAll("#", "\\#") ?? "";
  const skip = prefixSource.length;
  if (
    prefix !== undefined &&
    (target.count !== 1 ||
      !source.startsWith(prefixSource, first.from) ||
      first.from + skip >= first.to)
  )
    return null;
  if (context.owns && !context.owns(first.from, last.to)) return null;
  const heading =
    format.kind === "heading"
      ? LATEX_HEADING_STYLES.find((style) => style.level === format.level)
      : undefined;
  if (format.kind === "heading" && !heading) return null;
  let body = "";
  for (let offset = 0; offset < target.count; offset++) {
    const block = blocks[target.index + offset]!;
    const text = source.slice(offset === 0 ? block.from + skip : block.from, block.to);
    if (offset > 0) body += source.slice(blocks[target.index + offset - 1]!.to, block.from);
    body += heading
      ? `\\${heading.command}${format.kind === "heading" && format.unnumbered ? "*" : ""}{${text}}`
      : format.kind === "list"
        ? `\\item ${text}`
        : text;
  }
  const eol = latexSourceLineEnding(source);
  const environment =
    format.kind === "list"
      ? LIST_ENVIRONMENTS[format.list]
      : format.kind === "quote"
        ? "quote"
        : null;
  const replacement = environment
    ? `\\begin{${environment}}${eol}${body}${eol}\\end{${environment}}`
    : body;
  const proof = latexBlockReplacementProof(context, target, first.from, last.to, replacement);
  if (!proof || proof.targets.some((node) => node.type !== "paragraph")) return null;
  const stripped =
    prefix === undefined ? proof.targets[0]! : withoutPrefix(proof.targets[0]!, prefix);
  if (!stripped) return null;
  const paragraphs = [stripped, ...proof.targets.slice(1)];
  const { result } = proof;
  const content = (node: JSONContent | undefined) => node?.content ?? [];
  const text = (node: JSONContent | undefined) => latexTrimmedInline(content(node));
  const proved =
    format.kind === "heading"
      ? result.length === paragraphs.length &&
        result.every(
          (node, index) =>
            node.type === "heading" &&
            node.attrs?.level === format.level &&
            Boolean(node.attrs?.unnumbered) === format.unnumbered &&
            same(text(node), text(paragraphs[index])),
        )
      : format.kind === "list"
        ? result.length === 1 &&
          result[0]!.type === format.list &&
          content(result[0]).length === paragraphs.length &&
          content(result[0]).every(
            (item, index) =>
              item.type === "listItem" &&
              content(item).length === 1 &&
              content(item)[0]!.type === "paragraph" &&
              same(text(content(item)[0]), text(paragraphs[index])),
          )
        : result.length === 1 &&
          result[0]!.type === "blockquote" &&
          content(result[0]).length === paragraphs.length &&
          content(result[0]).every(
            (node, index) => node.type === "paragraph" && same(text(node), text(paragraphs[index])),
          );
  return proved ? latexBlockReplacement(source, first.from, last.to, replacement) : null;
}

/** The source ranges of a projected itemize or enumerate, relative to its own source. */
interface ListSource {
  readonly raw: string;
  readonly bodyFrom: number;
  readonly environment: string;
  readonly items: readonly {
    readonly from: number;
    readonly to: number;
    readonly bodyFrom: number;
  }[];
}

/**
 * Paragraphs from one top-level heading, quote or list by removing only its wrapper; `children`
 * lifts `[first, last)` alone. Null when it would lose a short title, a comment, an item's marker
 * or text before the first item; "numbering" when the later items need the list command's start.
 */
export function latexBlockUnwrapPlan(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  children?: { readonly first: number; readonly last: number },
): LatexSourceEdit | "numbering" | null {
  return memoized<LatexSourceEdit | "numbering" | null>(
    context.projection,
    `${target.index}:${target.count}:unwrap:${children ? `${children.first}-${children.last}` : ""}`,
    () => blockUnwrapEdit(context, target, children),
  );
}

/** The unwrap plan's edit, null when it has none. */
export function latexBlockUnwrapEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  children?: { readonly first: number; readonly last: number },
): LatexSourceEdit | null {
  const plan = latexBlockUnwrapPlan(context, target, children);
  return plan === "numbering" ? null : plan;
}

function blockUnwrapEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  children?: { readonly first: number; readonly last: number },
): LatexSourceEdit | "numbering" | null {
  const { source, blocks } = context.projection;
  const block = blocks[target.index];
  if (!block || target.count !== 1) return null;
  if (context.owns && !context.owns(block.from, block.to)) return null;
  const text = source.slice(block.from, block.to);
  const eol = latexSourceLineEnding(source);
  const type = block.node.type;
  let replacement: string;
  let expected: (original: JSONContent) => JSONContent[];
  // Whether the lifted paragraphs reach the wrapper's first and last lines.
  let edges = { top: true, bottom: true };
  if (type === "heading") {
    const heading = latexHeadingSource(text);
    if (!heading || heading.shortTitle || text.slice(heading.end).trim()) return null;
    // A label after the title stays with its text.
    replacement =
      text.slice(heading.title.from, heading.title.to) +
      (heading.label ? text.slice(heading.title.to + 1, heading.label.to) : "");
    expected = (original) => [{ type: "paragraph", content: original.content ?? [] }];
  } else if (type === "blockquote") {
    const opening = /^\\begin\{quote\}[\t ]*(?:\r?\n)?/u.exec(text);
    const closing = /(?:\r?\n)?[\t ]*\\end\{quote\}$/u.exec(text);
    if (!opening || !closing || opening[0].length > closing.index) return null;
    const body = text.slice(opening[0].length, closing.index);
    const count = block.node.content?.length ?? 0;
    const { first, last } = children ?? { first: 0, last: count };
    edges = { top: first === 0, bottom: last === count };
    if (first < 0 || last > count || first >= last) return null;
    if (first === 0 && last === count) replacement = body;
    else {
      const parts = projectLatexVisualDocument(body, 1, context.setup).blocks;
      if (parts.length !== count) return null;
      // The source between the lifted paragraphs and the quoted ones is replaced: blank only.
      const gaps = [
        first > 0 ? body.slice(parts[first - 1]!.to, parts[first]!.from) : "",
        last < count ? body.slice(parts[last - 1]!.to, parts[last]!.from) : "",
      ];
      if (gaps.some((gap) => gap.trim())) return null;
      replacement = [
        ...(first > 0
          ? [`${text.slice(0, opening[0].length + parts[first - 1]!.to)}${eol}\\end{quote}`]
          : []),
        // Lifted from an end of the quote, the paragraphs keep its leading or trailing comments.
        body.slice(
          first > 0 ? parts[first]!.from : 0,
          last < count ? parts[last - 1]!.to : body.length,
        ),
        ...(last < count
          ? [`\\begin{quote}${eol}${body.slice(parts[last]!.from)}${text.slice(closing.index)}`]
          : []),
      ].join(eol + eol);
    }
    expected = (original) => {
      const all = original.content ?? [];
      return [
        ...(first > 0 ? [{ ...original, content: all.slice(0, first) }] : []),
        ...all.slice(first, last),
        ...(last < count ? [{ ...original, content: all.slice(last) }] : []),
      ];
    };
  } else if (type === "bulletList" || type === "orderedList") {
    const meta = block.node.attrs?.sourceMeta as ListSource | undefined;
    if (!meta?.items?.length || meta.raw !== text) return null;
    const count = meta.items.length;
    const { first, last } = children ?? { first: 0, last: count };
    edges = { top: first === 0, bottom: last === count };
    if (
      first < 0 ||
      last > count ||
      first >= last ||
      (block.node.content ?? [])
        .slice(first, last)
        // An item's `\item[X]` label or exam opener (title, points, bonus, correct mark) lives
        // in its list: lifting the item out would drop it.
        .some(
          (item) =>
            item.attrs?.sourceMeta?.itemSource !== undefined ||
            typeof item.attrs?.latexExamItem?.opening === "string",
        ) ||
      (first === 0 && text.slice(meta.bodyFrom, meta.items[0]!.from).trim())
    )
      return null;
    // Numbered items after the lifted ones keep their numbers: with enumitem, their list
    // starts where they were.
    let opening = text.slice(0, meta.bodyFrom);
    let numbering: Record<string, unknown> | null = null;
    if (last < count && meta.environment !== "itemize") {
      const head = /^\\begin\{enumerate\}(?:\[([^\]]*)\])?/u.exec(opening);
      const start =
        Number(block.node.attrs?.start ?? 1) +
        latexAutomaticItems((block.node.content ?? []).slice(0, last));
      const options =
        head &&
        block.node.attrs?.resume !== true &&
        context.projection.setup?.math.packages.loaded.has("enumitem")
          ? latexListOptionsSource(head[1], start, false)
          : null;
      // An exam list's later items keep their numbers by the class's counter: the numbering
      // step writes it.
      if (!head) return latexExamItemCommand(meta.environment) ? "numbering" : null;
      // After a counter command the later items' start is not proved: the document-level
      // numbering step lifts them without writing one.
      if (!options || latexHasCounterCommand(text.slice(0, meta.items[last]!.from)))
        return "numbering";
      opening = `\\begin{enumerate}${options}${opening.slice(head[0].length)}`;
      numbering = { start, latexListOptions: options.slice(1, -1) };
    }
    replacement = [
      ...(first > 0
        ? [
            `${text.slice(0, meta.items[first]!.from).replace(/\s+$/u, "")}${eol}\\end{${meta.environment}}`,
          ]
        : []),
      ...meta.items
        .slice(first, last)
        .map((item) => text.slice(item.bodyFrom, item.to).replace(/\s+$/u, "")),
      ...(last < count ? [`${opening}${eol}${text.slice(meta.items[last]!.from)}`] : []),
    ].join(eol + eol);
    expected = (original) => {
      const all = original.content ?? [];
      return [
        ...(first > 0 ? [{ ...original, content: all.slice(0, first) }] : []),
        ...all.slice(first, last).flatMap((item) => item.content ?? []),
        ...(last < count
          ? [
              numbering
                ? // In the order the projection gives them.
                  {
                    type: original.type!,
                    attrs: { ...numbering, ...original.attrs, ...numbering },
                    content: all.slice(last),
                  }
                : { ...original, content: all.slice(last) },
            ]
          : []),
      ];
    };
  } else return null;
  if (!replacement.trim()) return null;
  // A paragraph lifted next to another one needs the blank line its wrapper gave it.
  const joins = (neighbour: (typeof blocks)[number] | undefined, gap: string) =>
    neighbour?.node.type === "paragraph" && !/\r?\n[\t ]*\r?\n/u.test(gap);
  const before = blocks[target.index - 1];
  const after = blocks[target.index + 1];
  if (edges.top && joins(before, source.slice(before?.to ?? 0, block.from)))
    replacement = eol + replacement;
  if (edges.bottom && joins(after, source.slice(block.to, after?.from ?? block.to)))
    replacement += eol;
  const proof = latexBlockReplacementProof(context, target, block.from, block.to, replacement);
  const original = proof?.targets[0];
  if (!proof || !original || original.type !== type) return null;
  const wanted = expected(original);
  // A heading's label is part of its own source, not of its text.
  const prose = (content: readonly JSONContent[] | undefined) =>
    latexTrimmedInline(latexWithoutLabels(content ?? []));
  const proved =
    proof.result.length === wanted.length &&
    proof.result.every((node, index) => {
      const want = wanted[index]!;
      return node.type === "paragraph"
        ? want.type === "paragraph" && same(prose(node.content), prose(want.content))
        : same(node, want);
    });
  if (!proved) return null;
  return latexBlockReplacement(source, block.from, block.to, replacement);
}

/** Which formats the selected top-level paragraphs can take exactly; null for other selections. */
export function latexParagraphFormatChoices(
  state: Pick<EditorState, "doc" | "selection">,
  source: () => LatexBlockSource | null,
  unnumbered: boolean,
) {
  const paragraphs = latexParagraphSelection(state);
  if (!paragraphs) return null;
  const context = source();
  const target =
    context && latexBlockTarget(state.doc, context.projection, paragraphs.first, paragraphs.last);
  const offers = (format: LatexParagraphFormat) =>
    Boolean(context && target && latexParagraphFormatEdit(context, target, format));
  return {
    headings: LATEX_HEADING_STYLES.flatMap(({ level }) =>
      offers({ kind: "heading", level, unnumbered }) ? [level] : [],
    ),
    bulletList: offers({ kind: "list", list: "bulletList" }),
    orderedList: offers({ kind: "list", list: "orderedList" }),
    quote: offers({ kind: "quote" }),
  };
}

/** The position before top-level child `index`. */
function latexBlockStart(doc: ProseMirrorNode, index: number) {
  let position = 0;
  for (let child = 0; child < index; child++) position += doc.child(child).nodeSize;
  return position;
}

/**
 * `selection` after formatting rewrote blocks `first` to `last` of `before` as blocks `from` up to
 * `to` of `after`. Formatting keeps the paragraphs and their text, so each end stays at its place
 * in its paragraph, less the `removed` characters of a typed prefix, and never reaches the block
 * below. Blocks that became one object are selected whole.
 */
export function latexFormattedSelection(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  selection: Selection,
  blocks: { first: number; last: number; from: number; to: number },
  removed = 0,
): Selection {
  const textblocks = (doc: ProseMirrorNode, first: number, end: number) => {
    const found: { at: number; size: number }[] = [];
    doc.forEach((block, start, index) => {
      if (index < first || index >= end) return;
      if (block.isTextblock) found.push({ at: start + 1, size: block.content.size });
      else
        block.descendants((node, offset) => {
          if (node.isTextblock) found.push({ at: start + offset + 2, size: node.content.size });
          return !node.isTextblock;
        });
    });
    return found;
  };
  const old = textblocks(before, blocks.first, blocks.last + 1);
  const next = textblocks(after, blocks.from, blocks.to);
  if (!next.length) return Selection.near(after.resolve(latexBlockStart(after, blocks.from)));
  const place = (position: number) => {
    const index = Math.max(
      0,
      old.findLastIndex(({ at }) => at <= position),
    );
    const { at, size } = next[Math.min(index, next.length - 1)]!;
    const offset = Math.min(position - (old[index]?.at ?? position), old[index]?.size ?? 0);
    return after.resolve(at + Math.max(0, Math.min(offset - removed, size)));
  };
  return TextSelection.between(place(selection.anchor), place(selection.head));
}
