import type { CollaborationSelectionMove } from "@docx-editor.dev/core/collaboration";
import {
  type CollaborationDocumentPort,
  mapOffsetAcrossText,
} from "@docx-editor.dev/core/collaboration/replication";
import { paragraphOffsetIndex } from "@docx-editor.dev/core/store";

import { isParagraph, isText, nodeIn, type WordNode, type WordPackage } from "../word/tree.ts";
import { contentIn } from "./drafts.ts";
import type { WordTree } from "./tree.ts";

type Selection = CollaborationSelectionMove["from"];
type Position = Selection["head"];

type Paragraph = Parameters<typeof paragraphOffsetIndex>[0];
const offsetsIn = (paragraph: WordNode) => paragraphOffsetIndex(paragraph as unknown as Paragraph);

/**
 * Where a place in a paragraph that is gone is now: beside the letter it was beside, if that is
 * in another paragraph since, as when two are joined.
 */
export function movedTo(was: WordPackage, is: WordTree, paragraph: string, offset: number) {
  const gone = nodeIn(was, paragraph);
  if (gone === null || isText(gone) || !isParagraph(gone)) return null;
  const far = ({ start, end }: { start: number; end: number }) =>
    Math.max(start - offset, offset - end, 0);
  for (const { node, start, end } of offsetsIn(gone).segments.toSorted((a, b) => far(a) - far(b))) {
    let at: string | undefined = node.id;
    for (; at !== undefined; at = is.parentOf(at)) {
      const into = is.node(at);
      if (into === undefined || isText(into) || !isParagraph(into)) continue;
      const span = offsetsIn(into).spanOf(node.id);
      if (span === null) break;
      const by = Math.min(Math.max(offset, start), end) - start;
      return { paragraph: at, offset: Math.min(span.start + by, span.end) };
    }
  }
  return null;
}

/**
 * Where a place in a paragraph is once that changed, when the piece of text it is in is still as it
 * was, or only one of the two beside it. The words alone cannot tell which of two equal ones went.
 */
export function besideIn(was: WordPackage, is: WordTree, paragraph: string, offset: number) {
  const [before, now] = [nodeIn(was, paragraph), is.node(paragraph)];
  if (before === null || isText(before) || now === undefined || isText(now)) return null;
  const { segments } = offsetsIn(before);
  const index = offsetsIn(now);
  const spanOf = ({ node }: (typeof segments)[number]) => {
    const there = is.node(node.id);
    const same = there !== undefined && contentIn(there) === contentIn(node as unknown as WordNode);
    return same ? index.spanOf(node.id) : null;
  };
  const inside = segments.find(({ start, end }) => start < offset && offset < end);
  const kept = inside && spanOf(inside);
  if (kept) return kept.start + offset - inside.start;
  const behind = segments.find(({ start, end }) => start < offset && offset === end);
  const ahead = segments.find(({ start, end }) => start === offset && offset < end);
  if (behind === undefined && ahead === undefined) return null;
  // At an edge of the paragraph it stays there, unless something came in between.
  const last = index.segments.at(-1)?.end ?? 0;
  if (behind === undefined) return spanOf(ahead!)?.start === 0 ? 0 : null;
  if (ahead === undefined) return spanOf(behind)?.end === last ? last : null;
  const [left, right] = [spanOf(behind), spanOf(ahead)];
  if ((left === null) === (right === null)) return null;
  return left?.end ?? right!.start;
}

/** What came into one paragraph: how much, and where a place in it is after that. */
export interface After {
  readonly paragraph: string;
  readonly by: number;
  /** `isStart`: something is selected from there on. `isAlone`: nothing is selected. */
  readonly to: (offset: number, isStart: boolean, isAlone: boolean) => number | null;
}
/** What one key did in a paragraph: letters that came in, or that went. */
export interface Typing {
  readonly paragraph: string;
  readonly start: number;
  readonly end: number;
  readonly isIn: boolean;
  /** They are struck now, and still there. */
  readonly isStruck: boolean;
}
const growthOf = ({ start, end, isIn, isStruck }: Typing) =>
  isIn ? end - start : isStruck ? 0 : start - end;
/**
 * Where a cursor is after that: in front of the letter it was in front of or, when that went,
 * behind the one it was behind.
 */
function cursorAfter(here: ReadonlyArray<Typing>, offset: number): number | null {
  let behind: number | null = offset;
  let ahead: number | null = offset;
  for (const each of here) {
    const { start, end, isIn } = each;
    const by = growthOf(each);
    const isGone = (letter: number) => !isIn && start <= letter && letter < end;
    if (behind !== null) behind = isGone(behind - 1) ? null : behind > start ? behind + by : behind;
    if (ahead !== null) ahead = isGone(ahead) ? null : ahead >= start ? ahead + by : ahead;
  }
  return ahead ?? behind;
}
/** Where places in a paragraph are after what this person typed. Null where the letters went. */
export function afterTyping(all: ReadonlyArray<Typing>, paragraph: string): After {
  const here = all.filter((each) => each.paragraph === paragraph);
  return {
    paragraph,
    by: here.reduce((sum, each) => sum + growthOf(each), 0),
    to: (offset, isStart, isAlone) => {
      if (isAlone) return cursorAfter(here, offset);
      let at = offset;
      for (const each of here) {
        const { start, end, isIn, isStruck } = each;
        // The end of what is selected stays in front of what was typed right behind it.
        if (isIn) at += at > start || (at === start && isStart) ? end - start : 0;
        else if (!isStruck && at > start && at < end) return null;
        else if (at >= end) at += growthOf(each);
      }
      return at;
    },
  };
}
/** Where something is selected: in all of these paragraphs, from here in the first to there. */
export interface Stretch {
  readonly names: ReadonlyArray<string>;
  readonly start: number;
  readonly end: number;
}
/** Whether something this person typed came or went between the two ends of that. */
export function isTypedIn(all: ReadonlyArray<Typing>, { names, ...at }: Stretch): boolean {
  let [from, to] = [at.start, at.end];
  for (const each of all) {
    const { paragraph, start, end, isIn } = each;
    const index = names.indexOf(paragraph);
    if (index < 0) continue;
    const [isFirst, isLast] = [index === 0, index === names.length - 1];
    if (isFirst && (isIn ? start : end) <= from) {
      from += growthOf(each);
      if (isLast) to += growthOf(each);
    } else if (!isLast || start < to) return true;
  }
  return false;
}
const STRUCK = new Set(["del", "moveFrom"]);
/** Everything in a paragraph that is suggested to go. */
const struckIn = (node: WordNode, isIn = false): string[] => [
  ...(isIn ? [node.id] : []),
  ...(isText(node) ? [] : node.children).flatMap((each) =>
    struckIn(each, isIn || (!isText(node) && STRUCK.has(node.localName))),
  ),
];
/** Where the editor writes when the cursor is in the middle of something struck: behind it. */
export function pastStruck(pkg: WordPackage, paragraph: string, offset: number): number {
  const node = nodeIn(pkg, paragraph);
  if (node === null) return offset;
  const struck = new Set(struckIn(node));
  return offsetsIn(node).segments.reduce(
    (at, each) => (struck.has(each.node.id) && each.start <= at && at < each.end ? each.end : at),
    offset,
  );
}
/** All that is there, letter by letter, and which of it is struck. */
export function saysIn(pkg: WordPackage, { names, start, end }: Stretch): string {
  const inOne = (name: string, i: number) => {
    const node = nodeIn(pkg, name);
    if (node === null) return "";
    const struck = new Set(struckIn(node));
    const [from, to] = [i === 0 ? start : 0, i === names.length - 1 ? end : Infinity];
    return offsetsIn(node).segments.map((each) => {
      const [a, b] = [Math.max(from, each.start), Math.min(to, each.end)];
      if (a >= b) return "";
      const says = contentIn(each.node as unknown as WordNode);
      const isPlain = says.length === each.end - each.start;
      const letters = isPlain ? says.slice(a - each.start, b - each.start) : [says];
      return Array.from(letters, (one) => (struck.has(each.node.id) ? `[${one}]` : one)).join("");
    });
  };
  return names.flatMap(inOne).join("");
}
/** The letter behind a cursor or, with -1, in front of it. */
export const besideSays = (pkg: WordPackage, { names, start: at }: Stretch, by: number) =>
  saysIn(pkg, { names, start: Math.min(at, at + by), end: Math.max(at, at + by) });
/**
 * Where a place is after a change of which that is known, or that left the words as they were.
 * Null when nobody can tell.
 */
export function placeAfter(
  was: WordPackage,
  is: WordTree,
  { blockId, offset }: { readonly blockId: string; readonly offset: number },
  isStart: boolean,
  after: After | null,
  isAlone = false,
): number | null {
  const [before, now] = [nodeIn(was, blockId), is.node(blockId)];
  if (before === null || now === undefined) return null;
  if (before === now) return offset;
  const [had, has] = [before, now].map((node) => offsetsIn(node).segments.at(-1)?.end ?? 0);
  if (after?.paragraph === blockId)
    return has === had! + after.by ? after.to(offset, isStart, isAlone) : null;
  if (has === had && contentIn(before) === contentIn(now)) return offset;
  // Nothing stood before it, or behind it, and nothing came.
  if (isAlone && has! < had! && (offset === 0 || offset === had)) return offset === 0 ? 0 : has!;
  return besideIn(was, is, blockId, offset);
}

/**
 * Where this person's cursor belongs after the document changed under it. The editor works that
 * out from what is on the screen, which it cannot when their own last letter is not drawn yet.
 * Then it asks here. Without an answer the next letter goes to the old place.
 */
export class Cursor {
  #from: Selection | null = null;
  #to: Selection | null = null;
  /** What was around it is gone. The editor puts it somewhere, and that is what it says next. */
  #isAdrift = false;

  /** The editor says where it is. */
  seen(selection: Selection | null) {
    this.#from = selection;
    this.#to = selection;
    this.#isAdrift = false;
  }
  /** Whether the document took it there, and not the person. */
  isCarriedTo({ anchor, head }: Selection): boolean {
    if (this.#isAdrift) return true;
    const isIt = (a: Position, b: Position) => a.nodeId === b.nodeId && a.offset === b.offset;
    const [from, to] = [this.#from, this.#to];
    if (from === null || to === null || from === to) return false;
    return isIt(to.anchor, anchor) && isIt(to.head, head);
  }
  /**
   * `apply` changes the document in the editor. `follow` says where the letters around a place
   * are after that, when their paragraph is gone. `beside` says it when that is still there.
   */
  over<T>(
    port: CollaborationDocumentPort,
    apply: () => T,
    follow: (at: Position) => Position | null,
    beside: (at: Position) => number | null,
  ): T {
    const to = this.#to;
    if (to === null) return apply();
    const textOf = ({ nodeId }: Position) => port.paragraphByNodeId(nodeId)?.text;
    const [anchor, head] = [textOf(to.anchor), textOf(to.head)];
    const done = apply();
    const carry = (at: Position, was: string | undefined): Position | null => {
      const now = textOf(at);
      if (was === undefined) return null;
      if (now === undefined) return follow(at);
      if (at.offset > now.length && was.startsWith(now)) {
        // Someone pressed Enter before it.
        const all = port.paragraphs();
        const next = all[all.findIndex(({ nodeId }) => nodeId === at.nodeId) + 1];
        if (next?.text.startsWith(was.slice(now.length)) !== true) return null;
        return { nodeId: next.nodeId, offset: at.offset - now.length };
      }
      return { ...at, offset: beside(at) ?? mapOffsetAcrossText(at.offset, was, now) };
    };
    const next = { anchor: carry(to.anchor, anchor), head: carry(to.head, head) };
    this.#to =
      next.anchor === null || next.head === null ? null : { anchor: next.anchor, head: next.head };
    this.#isAdrift = this.#to === null;
    return done;
  }
  move = (): CollaborationSelectionMove | null =>
    this.#from === null || this.#to === null ? null : { from: this.#from, to: this.#to };
}
