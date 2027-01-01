import { paragraphOffsetIndex, revisionItemsOf } from "@docx-editor.dev/core/store";

import { suggestionsIn } from "../ordered/suggestions.ts";
import { commentsIn, visibleComment, type ThreadEntry } from "./locations.ts";
import { digest } from "./open.ts";
import { attributeOf, childNamed } from "./props.ts";
import { headingLevelOf, stylesOf } from "./styles.ts";
import {
  isParagraph,
  isStory,
  isText,
  toEngine,
  type WordElement,
  type WordNode,
  type WordPackage,
} from "./tree.ts";

/** The inline marks Word stores separately that a reviewer decides together. */
export interface WordRevision {
  readonly id: string;
  readonly wordIds: ReadonlyArray<string>;
  readonly kind: Item["revisionKind"];
  readonly detail?: string;
  /** Whether the agent can decide this suggestion independently. */
  readonly reviewable: boolean;
  readonly author: string;
  readonly original: string;
  readonly proposed: string;
  /** Start in the proposed paragraph, including the insertion point of a deletion. */
  readonly start: number;
}

interface Cell {
  readonly table: string;
  readonly row: number;
  readonly column: number;
  readonly columnSpan: number;
}
export interface WordParagraph {
  readonly headingLevel?: number;
  readonly section?: string;
  readonly cell?: Cell;
  readonly comments?: readonly ThreadEntry[];
  readonly revisions: ReadonlyArray<WordRevision>;
  /** Actual insertion nodes in the visible text. A review card can group several
   * insertions, and its proposed wording includes letters struck by someone else. */
  readonly insertions: ReadonlyArray<{
    readonly nodeId: string;
    readonly start: number;
    readonly end: number;
  }>;
  readonly nodeId: string;
  /** Word's own id for it, the same in every copy. */
  readonly id: string;
  /** `body`, or the part and note it is in. */
  readonly story: string;
  readonly text: string;
  /** The editor's place of each letter of `text`, and of its end. */
  readonly offsets: ReadonlyArray<number>;
  /** For letters a citation or another field shows, which has one place as a whole: its end. */
  readonly within: ReadonlyMap<number, number>;
  /** The name of its style. */
  readonly style: string;
}

/** Letters that stand together, or something else in a paragraph. */
export interface Piece {
  readonly text: boolean;
  readonly value: string;
  readonly node: WordNode;
  /** The run it is in, if it is in one. */
  readonly run: WordElement | null;
  /** Links, content controls and suggestions around it, the outermost first. */
  readonly wraps: ReadonlyArray<WordElement>;
  /** Suggested to go. */
  readonly struck: boolean;
  /** Its place in the editor's count. */
  readonly start: number;
  readonly end: number;
  readonly within: boolean;
}

/** Stands for a citation, picture, note or anything else that is no letter. */
export const OBJECT = "\uFFFC";
const READABLE = new Set(["document", "hdr", "ftr", "footnotes", "endnotes"]);
const WRAPPERS = new Set([
  "hyperlink",
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "smartTag",
  "sdt",
  "fldSimple",
]);
const isWrapper = (node: WordNode): node is WordElement =>
  !isText(node) && WRAPPERS.has(node.localName);
const isStruck = ({ localName }: WordElement) => /^(?:del|moveFrom)$/u.test(localName);

/** What a paragraph holds, piece by piece. */
export function piecesOf(paragraph: WordElement): Piece[] {
  const index = paragraphOffsetIndex(toEngine(paragraph) as never);
  const pieces: Piece[] = [];
  let at = 0;
  const add = (
    node: WordNode,
    value: string | null,
    run: WordElement | null,
    wraps: ReadonlyArray<WordElement>,
    /** The elements around it, the nearest first. */
    around: ReadonlyArray<WordElement>,
  ) => {
    if (value === "") return;
    const own = index.spanOf(node.id);
    // The editor takes a citation or another field for one letter: for what it shows, only the
    // element around the words has a place, or in a simple field the run.
    const within = value !== null && (own === null || own.end - own.start !== value.length);
    const holder =
      within && own === null ? around.find(({ id }) => index.spanOf(id) !== null) : null;
    const span = holder ? index.spanOf(holder.id) : own;
    const start = within ? (span?.end ?? 0) : (span?.start ?? at);
    const end = within ? start : Math.max(at, span?.end ?? at);
    const struck = wraps.some(isStruck);
    const text = value !== null;
    pieces.push({ text, value: value ?? OBJECT, node, run, wraps, struck, start, end, within });
    at = end;
  };
  const walk = (node: WordNode, wraps: ReadonlyArray<WordElement>) => {
    if (isText(node)) return;
    if (node.kind === "run") {
      const content = node.children.filter((child) => child.kind !== "runProperties");
      for (const child of content)
        if (!isText(child) && (child.localName === "t" || child.localName === "delText"))
          for (const text of child.children) {
            if (isText(text)) add(text, text.value, node, wraps, [child, node]);
          }
        else add(child, null, node, wraps, []);
      return;
    }
    const inner =
      node.localName === "sdt" ? childNamed(node, "sdtContent") : isWrapper(node) ? node : null;
    const holdsText = inner?.children.some((c) => c.kind === "run" || isWrapper(c));
    if (inner && holdsText && !isStory(node) && !isStory(inner))
      for (const child of inner.children) walk(child, [...wraps, node]);
    else add(node, null, null, wraps, []);
  };
  for (const child of paragraph.children)
    if (isText(child) || child.localName !== "pPr") walk(child, []);
  return pieces;
}

type Item = ReturnType<typeof revisionItemsOf>[number];
type Pending = Omit<WordRevision, "reviewable">;

const inline = (kind: Item["revisionKind"]) =>
  kind === "insert" || kind === "delete" || kind === "replace";

/** Only text revisions have agent commands. Keep other pending changes visible too. */
function readOnlyRevisions(
  items: ReadonlyArray<Item>,
  paragraph: string,
  offsets: ReadonlyArray<number>,
): WordRevision[] {
  return items.flatMap((item): WordRevision[] => {
    const { revisionKind: kind, author, markDirection } = item;
    if (inline(kind)) return [];
    const range = item.ranges.find(({ start }) => start.paragraphId === paragraph);
    if (!range) return [];
    const at = offsets.findIndex((offset) => offset >= range.start.offset);
    const start = at === -1 ? offsets.length - 1 : at;
    const detail = [
      ...(item.formattingChanges ?? []).map(({ property, value }) => `${property}=${value}`),
      ...(item.formattingLanguages ?? []),
      ...(item.structuralChanges ?? []),
      ...(markDirection ? [markDirection] : []),
    ].join(", ");
    return [
      {
        id: digest(JSON.stringify([item.id, paragraph, start, detail])),
        wordIds: item.addresses.map(({ id }) => id),
        kind,
        author,
        start,
        original: kind === "moveFrom" ? item.text : "",
        proposed: kind === "moveTo" ? item.text : "",
        ...(detail && { detail }),
        reviewable: false,
      },
    ];
  });
}

/** A paragraph break and its text can be one decision, including across paragraphs. */
export function reviewTargets(
  items: ReadonlyArray<Item>,
  nodeId: string,
  revisions: ReadonlyArray<Pending>,
  revision: Pending,
) {
  const { author, wordIds } = revision;
  const chosen = items.filter(
    (item) =>
      inline(item.revisionKind) &&
      item.author === author &&
      item.addresses.some(({ id }) => wordIds.includes(id)) &&
      item.ranges.some((range) => range.start.paragraphId === nodeId),
  );
  if (
    revisions.some(
      (other) =>
        other !== revision &&
        inline(other.kind) &&
        other.wordIds.some((id) => wordIds.includes(id)),
    ) ||
    chosen.some(
      (item) =>
        item.readOnly ||
        item.nesting !== 0 ||
        item.addresses.some(({ id }) => !wordIds.includes(id)) ||
        item.ranges.some(
          (range) => range.start.paragraphId !== nodeId || range.end.paragraphId !== nodeId,
        ),
    )
  )
    return [];
  return chosen;
}

/** Moving a section boundary changes the address of every following paragraph.
 * Keep the address in the read guard, but only report the edited content. */
export const paragraphContent = ({
  text,
  revisions,
  comments,
  style,
  headingLevel,
}: WordParagraph) => JSON.stringify([text, revisions, comments, style, headingLevel]);

/** Invalidate a read if the words, review thread, style or location changed. */
export const textAndReview = ({
  text,
  revisions,
  comments,
  style,
  cell,
  section,
  headingLevel,
}: WordParagraph) =>
  JSON.stringify([text, revisions, comments, style, cell, section, headingLevel]);

function projectParagraph(node: WordElement) {
  let text = "";
  const offsets: number[] = [];
  const within = new Map<number, number>();
  const marked = new Map<WordElement, { start: number; end: number; text: string }>();
  for (const piece of piecesOf(node)) {
    if (piece.end === piece.start && !piece.text) continue;
    for (const wrap of piece.wraps) {
      if (wrap.localName !== "del" && wrap.localName !== "ins") continue;
      const part = marked.get(wrap) ?? { start: text.length, end: text.length, text: "" };
      if (!piece.struck) part.end += piece.value.length;
      part.text += piece.value;
      marked.set(wrap, part);
    }
    if (piece.struck) continue;
    for (let i = 0; i < piece.value.length; i += 1) {
      if (piece.within) within.set(offsets.length, piece.end);
      offsets.push(piece.within ? piece.start : piece.start + i);
    }
    text += piece.value;
  }
  offsets.push(paragraphOffsetIndex(toEngine(node) as never).length);
  return { text, offsets, within, marked };
}

/** The caret counts deleted runs and treats a field as one object. A read
 * excludes deletions and includes the field's result. At a gap in the read,
 * both edges of a deletion map to the next surviving letter. */
export function readOffsetOf(node: WordNode | undefined) {
  if (!node || isText(node) || !isParagraph(node)) return;
  const { offsets, within } = projectParagraph(node);
  // A field's displayed characters share its end offset. Skip them only when
  // the caret has reached that end, so a quote can stop just before a field.
  return (position: number) =>
    offsets.findIndex((offset, i) => (within.has(i) ? offset > position : offset >= position));
}

/** Every paragraph as a reader sees it: tracked deletions left out, objects as one sign. */
export function paragraphsIn(pkg: WordPackage): WordParagraph[] {
  const found: WordParagraph[] = [];
  const byParagraph = new Map<string, Item[]>();
  for (const item of revisionItemsOf(pkg.parts.get(pkg.mainDocumentPart)!)) {
    for (const id of new Set(item.ranges.map(({ start }) => start.paragraphId))) {
      const items = byParagraph.get(id) ?? [];
      items.push(item);
      byParagraph.set(id, items);
    }
  }
  const styles = stylesOf(pkg);
  const sections = new Map<string, string>();
  let comments: ReturnType<typeof commentsIn>;
  type Grid = { first?: string; row: number; column: number };
  const walk = (node: WordNode, story: string, cell?: Omit<Cell, "table">, grid?: Grid) => {
    if (isText(node)) return;
    if (!isParagraph(node)) {
      const inner = /^(?:footnote|endnote|comment)$/u.test(node.localName)
        ? `${story}#${attributeOf(node, "id")}`
        : story;
      if (node.localName === "tbl") {
        const nested: Grid = { row: 0, column: 1 };
        for (const child of node.children) walk(child, inner, undefined, nested);
        return;
      }
      if (grid && node.localName === "tr") {
        grid.row++;
        const trPr = childNamed(node, "trPr");
        grid.column =
          1 + Math.max(0, Number(trPr && attributeOf(childNamed(trPr, "gridBefore"), "val")) || 0);
      }
      if (grid && node.localName === "tc") {
        const tcPr = childNamed(node, "tcPr");
        const columnSpan = Math.max(
          1,
          Number(tcPr && attributeOf(childNamed(tcPr, "gridSpan"), "val")) || 1,
        );
        cell = { row: grid.row, column: grid.column, columnSpan };
        grid.column += columnSpan;
      }
      for (const each of node.children) walk(each, inner, cell, grid);
      return;
    }
    const { text, offsets, within, marked } = projectParagraph(node);
    const props = childNamed(node, "pPr");
    const styleId = attributeOf(props && childNamed(props, "pStyle"), "val");
    const style = styleId === undefined ? styles.usual : (styles.names.get(styleId) ?? styleId);
    const id = attributeOf(node, "paraId") ?? node.id;
    const pending =
      marked.size === 0
        ? []
        : suggestionsIn(node).flatMap(({ author, goes, comes }) => {
            const parts = [...goes, ...comes];
            if (!parts.every((part) => marked.has(part))) return [];
            const words = (nodes: ReadonlyArray<WordElement>) =>
              nodes.map((part) => marked.get(part)!.text).join("");
            const kind: WordRevision["kind"] =
              goes.length === 0 ? "insert" : comes.length === 0 ? "delete" : "replace";
            const revision = {
              kind,
              wordIds: parts.map((part) => attributeOf(part, "id") ?? ""),
              author,
              original: words(goes),
              proposed: words(comes),
              start: Math.min(...parts.map((part) => marked.get(part)!.start)),
            };
            const dates = parts.map((part) => attributeOf(part, "date"));
            return [{ id: digest(JSON.stringify([id, revision, dates])), ...revision }];
          });
    const items = byParagraph.get(node.id) ?? [];
    const revisions: WordRevision[] = pending.map((revision) => ({
      ...revision,
      reviewable: story === "body" && reviewTargets(items, node.id, pending, revision).length > 0,
    }));
    revisions.push(...readOnlyRevisions(items, node.id, offsets));
    const headingLevel = headingLevelOf(styles, props, styleId, style);
    if (headingLevel && !cell) sections.set(story, id);
    const section = sections.get(story);
    const thread = comments.get(node.id);
    found.push({
      nodeId: node.id,
      id,
      story,
      text,
      offsets,
      within,
      style,
      revisions,
      insertions:
        marked.size === 0
          ? []
          : Array.from(marked).flatMap(([mark, { start, end }]) =>
              mark.localName === "ins" && end > start ? [{ nodeId: mark.id, start, end }] : [],
            ),
      // Anchor the table to its first own paragraph, not an engine-local node ID.
      ...(cell && grid && { cell: { ...cell, table: (grid.first ??= id) } }),
      ...(headingLevel && { headingLevel }),
      ...(section && { section }),
      ...(thread && { comments: thread.map((entry) => visibleComment(entry, offsets)) }),
    });
  };
  for (const [name, part] of pkg.parts) {
    const root = part.root as unknown as WordElement;
    if (!READABLE.has(root.localName)) continue;
    comments = commentsIn(pkg, name);
    walk(root, name === pkg.mainDocumentPart ? "body" : name);
  }
  return found;
}
