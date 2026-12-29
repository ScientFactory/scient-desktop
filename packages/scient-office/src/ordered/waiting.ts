import {
  type CanonicalPrimitiveJournal,
  createCollaborationDocumentPort,
} from "@docx-editor.dev/core/collaboration/replication";
import { TreePackageStore } from "@docx-editor.dev/core/store";

import { numbersIn, type Stretch, valuesIn } from "../word/values.ts";
import { isText, nodeIn, type WordElement, type WordNode, type WordPackage } from "../word/tree.ts";
import { changedIn } from "./back.ts";
import { offsetAt, type WordDraft, wordsIn } from "./drafts.ts";
import { isAboutOther, meetIn, overlapIn, WORDS } from "./suggestions.ts";

/**
 * A paragraph as someone saw it when they began to write beside it, with the settings of the rows
 * and cells around it. Null outside the text of the document, where nothing waits.
 */
export function sightOf(
  { parts, mainDocumentPart }: WordPackage,
  paragraph: string,
): string | null {
  const find = (node: WordNode): ReadonlyArray<WordNode> | null => {
    if (isText(node)) return null;
    if (node.id === paragraph) return [node];
    for (const child of node.children) {
      const found = find(child);
      if (found === null) continue;
      const own = node.children.filter(
        (each) => !isText(each) && /^t(?:r|c|bl)Pr$/u.test(each.localName),
      );
      return [...found, ...own];
    }
    return null;
  };
  const root = parts.get(mainDocumentPart)?.root as WordNode | undefined;
  const found = root === undefined ? null : find(root);
  return found === null ? null : JSON.stringify(found);
}

/** Words that go, and words that come in their place. */
interface Span {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
/** Whether one letter of two code units is on both sides of this. */
const isPair = (text: string, at: number) => at > 0 && text.codePointAt(at - 1)! > 0xffff;
/** `at`: where they stopped writing. Of equal letters it tells which are theirs. */
function spanOf(was: string, now: string, at: number): Span {
  const least = Math.min(was.length, now.length);
  let tail = 0;
  const most = Math.min(least, now.length - at);
  while (tail < most && was.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
  let head = 0;
  while (head < least - tail && was[head] === now[head]) head += 1;
  while (tail < least - head && was.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
  if (isPair(was, head) || isPair(now, head)) head -= 1;
  if (isPair(was, was.length - tail) || isPair(now, now.length - tail)) tail -= 1;
  return { start: head, end: was.length - tail, text: now.slice(head, now.length - tail) };
}

const partsIn = (text: string): Stretch[] =>
  [...text.matchAll(WORDS)].map(({ 0: { length }, index }) => [index, index + length]);
/** The same without cutting a word or number that something in it goes from, or any number. */
function wholeOf(
  was: string,
  now: string,
  { start, end, text }: Span,
  tokens: (from: string) => ReadonlyArray<Stretch>,
): Span {
  const rows = [was, now].map((from) => ({ from, all: tokens(from) }));
  let [left, right, hasNumber] = [start, was.length - end, false];
  for (let more = true; more;) {
    more = false;
    for (const { from, all } of rows)
      for (const [a, b] of all) {
        const last = from.length - right;
        if ((a >= left || b <= left) && (a >= last || b <= last)) continue;
        hasNumber ||= /\p{Nd}/u.test(from.slice(a, b));
        [left, right] = [Math.min(left, a), Math.min(right, from.length - b)];
        more = true;
      }
  }
  if (end === start && !hasNumber) return { start, end, text };
  return { start: left, end: was.length - right, text: now.slice(left, now.length - right) };
}

/** The words with some of the changes in them, and where each change is then. In their order. */
function withSome(was: string, all: ReadonlyArray<Span>, isIn: (span: Span) => boolean) {
  let [text, last] = ["", 0];
  const places = all.map((span): Stretch => {
    text += was.slice(last, span.start);
    last = span.end;
    const from = text.length;
    text += isIn(span) ? span.text : was.slice(span.start, span.end);
    return [from, text.length];
  });
  return { text: text + was.slice(last), places };
}
/**
 * Whether two changes are about one word or value: as it was, with one of them, or once all are in.
 * Both together would say something that nobody wrote.
 */
const meetInOne = (was: string, all: ReadonlyArray<Span>): boolean =>
  [() => false, () => true, ...all.map((one) => (each: Span) => each === one)].some((isIn) => {
    const { text, places } = withSome(was, all, isIn);
    return [...valuesIn(text), ...partsIn(text)].some(
      ([from, to]) => places.filter(([start, end]) => start < to && end > from).length > 1,
    );
  });

const UNSEEN = /^(?:commentR|bookmark|move\w+Range|customXml\w+Range|perm|proofErr|lastRendered)/u;
const HOLDS = /^(?:p|r|t|delText|ins|del|moveFrom|moveTo)$/u;
/** Every letter and thing with how it looks, once all suggestions were accepted or rejected. */
function readIn(paragraph: WordElement, way: "accepted" | "rejected"): string {
  const gone = way === "accepted" ? /^(?:del|moveFrom)$/u : /^(?:ins|moveTo)$/u;
  const row: string[] = [];
  const looks = (node: WordNode): unknown =>
    isText(node)
      ? node.value
      : [
          node.localName,
          node.attributes.map(({ localName, value }) => `${localName}=${value}`).toSorted(),
          node.children
            // The editor sets the language of the letters by itself.
            .filter((each) => isText(each) || !/^(?:lang|ins|del)$/u.test(each.localName))
            .map(looks),
        ];
  const go = (node: WordNode, look: string) => {
    if (isText(node)) return void row.push(...[...node.value].map((char) => char + look));
    const { localName, children } = node;
    if (/Pr$/u.test(localName) || UNSEEN.test(localName) || gone.test(localName)) return;
    const own = children.find((each) => !isText(each) && /^[pr]Pr$/u.test(each.localName));
    const says = own === undefined ? "" : JSON.stringify(looks(own));
    // Settings that say nothing are none.
    const next = localName === "r" && !/^\["rPr",\[\],\[\]\]$/u.test(says) ? look + says : look;
    if (HOLDS.test(localName)) return children.forEach((child) => go(child, next));
    const { attributes } = node;
    const name = JSON.stringify([
      localName,
      attributes.map((each) => `${each.localName}=${each.value}`),
    ]);
    row.push(name + next);
    children.forEach((child) => go(child, next));
    row.push("/");
  };
  go(paragraph, "");
  return row.join("\n");
}

export interface Revision {
  readonly author: string;
  readonly date: string;
}
/** What the engine says of the drafts of one paragraph, once they are suggestions in it. */
export interface Suggesting {
  readonly journals: ReadonlyArray<CanonicalPrimitiveJournal>;
  /** Where whoever wrote the last draft goes on. */
  readonly end: number;
  /** Where a place in the paragraph is with them in it. `isStart`: what is selected begins there. */
  readonly after: (offset: number, isStart: boolean) => number;
  /** How much longer that is. */
  readonly by: number;
}
/**
 * Makes these drafts suggestions in the paragraph they were written beside, which is as it was
 * then. Null when that cannot be told for sure: yes has to give what they wrote and no what was
 * there, letter by letter, and nobody else's suggestion is touched.
 */
export function suggesting(
  pkg: WordPackage,
  paragraphId: string,
  drafts: ReadonlyArray<WordDraft>,
  revision: Revision,
): Suggesting | null {
  const was = nodeIn(pkg, paragraphId);
  if (was === null || isText(was)) return null;
  const says = wordsIn(was);
  /** The document with these in it, or null if they did not go in as they are. */
  const make = (all: ReadonlyArray<Span>) => {
    const store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    const port = createCollaborationDocumentPort(store, { documentId: "suggesting" });
    const journals: CanonicalPrimitiveJournal[] = [];
    const stop = port.observePrimitiveJournal((journal) => journals.push(journal));
    const { ok } = store.transact({ kind: "body" }, (context) => {
      // From the end, so that the places before it stay the same.
      for (const { start, end, text } of all.toSorted((a, b) => b.start - a.start)) {
        const [from, to] = [offsetAt(was, start), offsetAt(was, end)];
        const more = { paragraphId, revision };
        if (text !== "") context.apply({ op: "insertText", offset: to, text, ...more });
        if (to > from) context.apply({ op: "deleteText", start: from, end: to, ...more });
      }
    });
    port.flushPendingJournals();
    stop();
    const after = store.currentPackage();
    const changed = changedIn(pkg, after);
    const now = changed[0]?.now;
    if (!ok || changed.length !== 1 || changed[0]!.was === undefined || now === undefined)
      return null;
    if (readIn(now, "rejected") !== readIn(was, "rejected")) return null;
    if (overlapIn(was, now) !== null || meetIn(was, now) || isAboutOther(pkg, after)) return null;
    return { journals, now };
  };
  const spans = drafts.flatMap(({ text, at, content }) => {
    const span = spanOf(says, text, at);
    // Parts of a number, or letters of one word, can look different. Then those go on their own.
    const whole = [(from: string) => [...numbersIn(from), ...partsIn(from)], partsIn].map(
      (tokens) => wholeOf(says, text, span, tokens),
    );
    const fits = [...whole, span].find((each) => {
      const alone = make([each]);
      return alone !== null && readIn(alone.now, "accepted") === readIn(content, "accepted");
    });
    return fits ?? [];
  });
  if (spans.length < drafts.length) return null;
  const inOrder = spans.toSorted((a, b) => a.start - b.start);
  if (inOrder.some(({ start }, i) => i > 0 && start <= inOrder[i - 1]!.end)) return null;
  if (meetInOne(says, inOrder)) return null;
  const made = make(spans);
  if (made === null || wordsIn(made.now) !== withSome(says, inOrder, () => true).text) return null;
  const [last, { at }] = [spans.at(-1)!, drafts.at(-1)!];
  const more = ({ start, end, text }: Span) => text.length - (end - start);
  // What the others changed before it moves it along.
  const isBefore = (each: Span) =>
    each !== last && each.end <= (at <= last.start ? at : Math.max(last.start, at - more(last)));
  const by = spans.filter(isBefore).reduce((sum, each) => sum + more(each), 0);
  const puts = spans.map(({ start, end, text }) => {
    return { at: offsetAt(was, end), by: text.length, isOver: end > start };
  });
  const after = (offset: number, isStart: boolean) =>
    puts.reduce((sum, put) => {
      // What took the place of something that was selected is selected too.
      const isAhead = put.at < offset || (put.at === offset && (isStart || put.isOver));
      return isAhead ? sum + put.by : sum;
    }, offset);
  const longer = puts.reduce((sum, put) => sum + put.by, 0);
  return { journals: made.journals, end: offsetAfter(made.now, at + by), after, by: longer };
}
/** Right behind the letter before this place, not behind what is struck out after that. */
const offsetAfter = (content: WordElement, at: number) =>
  at === 0 ? 0 : offsetAt(content, at - 1) + 1;
