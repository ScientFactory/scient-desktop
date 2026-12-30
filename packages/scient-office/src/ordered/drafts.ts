import {
  createCollaborationDocumentPort,
  type CollaborationDocumentPort,
} from "@docx-editor.dev/core/collaboration/replication";
import type { EditorCollaborationSession } from "@docx-editor.dev/core/collaboration";
import { paragraphOffsetIndex, TreePackageStore } from "@docx-editor.dev/core/store";

import { type TextHunk, textHunks } from "../merge.ts";
import { attributeOf } from "../word/props.ts";
import {
  isParagraph,
  isText,
  nodeIn,
  type WordElement,
  type WordNode,
  type WordPackage,
  wordShell,
} from "../word/tree.ts";
import type { Effect } from "./change.ts";
import { type Changed, changedIn } from "./back.ts";

type Gate = EditorCollaborationSession["gateOperations"];
type Ops = Parameters<Gate>[0];
type Scope = Parameters<Gate>[1];

/** A stretch of what a paragraph said. */
export type Place = Pick<TextHunk, "start" | "end">;
const touches = (a: Place, b: Place) => a.start <= b.end && b.start <= a.end;
/** Adds a place to others, unless they have it. */
export const withPlace = (all: ReadonlyArray<Place>, { start, end }: Place): Place[] =>
  all.some((each) => each.start <= start && each.end >= end)
    ? [...all]
    : [...all.filter((each) => each.start < start || each.end > end), { start, end }];

/** A paragraph that did not go in, because someone else wrote there. */
export interface WordDraft {
  /** The same for all paragraphs of one edit. */
  readonly edit: string;
  readonly paragraph: string;
  readonly text: string;
  /** Where this person was writing in it. */
  readonly at: number;
  /** The paragraph as the person had it, with all that is in it. */
  readonly content: WordElement;
  /** What was in it before they wrote, when it is known. To compare. */
  readonly was?: string;
  /** Where in that they changed something and changed it back. It may have been taken meanwhile. */
  readonly undone?: ReadonlyArray<Place>;
  /** They suggest something else for what someone suggested. It becomes a comment on that. */
  readonly over?: true;
  /** It becomes a suggestion at the next pause, if its paragraph is still as they saw it. */
  readonly waits?: true;
}

const SHOWN: Record<string, string> = {
  tab: "\t",
  ptab: "\t",
  br: "\n",
  cr: "\n",
  noBreakHyphen: "\u2011",
  softHyphen: "\u00ad",
};
/** What is suggested to go is not what one reads. */
const HIDDEN = new Set(["del", "moveFrom", "instrText", "delText", "delInstrText"]);
/** Shown as what they are: the digits of 10¹² read as 1012 on their own. */
const THINGS: Record<string, string> = {
  oMath: "formula",
  oMathPara: "formula",
  drawing: "picture",
  pict: "picture",
  object: "object",
  footnoteReference: "note",
  endnoteReference: "note",
};

/** Letters of one text, or a thing among them, which is one piece whatever is in it. */
interface Piece {
  readonly text: string;
  readonly nodes: ReadonlyArray<string>;
  readonly isThing: boolean;
}
const thing = (name: string, nodes: ReadonlyArray<string>): Piece => ({
  text: `{${name}}`,
  nodes,
  isThing: true,
});
const idsIn = (node: WordNode): string[] => [
  node.id,
  ...(isText(node) ? [] : node.children.flatMap(idsIn)),
];
const codeIn = (node: WordNode): string =>
  isText(node)
    ? ""
    : node.localName === "instrText"
      ? node.children.map((child) => (isText(child) ? child.value : "")).join("")
      : node.children.map(codeIn).join("");

/** What a node says to whoever reads it, piece by piece. */
function piecesOf(root: WordNode): Piece[] {
  interface Open {
    readonly nodes: string[];
    readonly inside: Piece[];
    code: string;
    hasResult: boolean;
  }
  const row: Piece[] = [];
  const fields: Open[] = [];
  const put = (piece: Piece) => {
    const field = fields.at(-1);
    if (field === undefined) row.push(piece);
    else if (field.hasResult) field.inside.push(piece);
    else field.nodes.push(...piece.nodes);
  };
  /** A field says its result, or what kind it is. */
  const asField = (inside: ReadonlyArray<Piece>, code: string, nodes: ReadonlyArray<string>) => {
    const says = inside.map(({ text }) => text).join("");
    return thing(says || (code.trim().split(/\s+/u)[0] ?? "") || "field", [
      ...nodes,
      ...inside.flatMap((each) => each.nodes),
    ]);
  };
  const go = (node: WordNode) => {
    if (isText(node)) return put({ text: node.value, nodes: [node.id], isThing: false });
    const { localName: name } = node;
    if (name === "instrText") {
      const field = fields.at(-1);
      if (field !== undefined) field.code += codeIn(node);
      field?.nodes.push(...idsIn(node));
      return;
    }
    if (HIDDEN.has(name) || /Pr$/u.test(name)) return;
    if (name === "fldChar") {
      const kind = attributeOf(node, "fldCharType");
      if (kind === "begin")
        fields.push({ nodes: [node.id], inside: [], code: "", hasResult: false });
      const field = fields.at(-1);
      if (kind === "separate" && field !== undefined) field.hasResult = true;
      if (kind === "end" && field !== undefined) {
        fields.pop();
        put(asField(field.inside, field.code, [...field.nodes, node.id]));
      }
      return;
    }
    if (name === "fldSimple") {
      const inside = node.children.flatMap(piecesOf);
      return put(asField(inside, attributeOf(node, "instr") ?? "", [node.id]));
    }
    // The other choices say the same once more.
    if (name === "AlternateContent") return node.children.slice(0, 1).forEach(go);
    const known = THINGS[name];
    if (known !== undefined) {
      const box = known === "note" || known === "formula" ? "" : boxIn(node);
      return put(thing(box || known, idsIn(node)));
    }
    const shown = SHOWN[name];
    if (shown !== undefined) return put({ text: shown, nodes: [node.id], isThing: false });
    node.children.forEach(go);
  };
  go(root);
  // Of a field that goes on after this paragraph only its letters are here.
  for (const { inside } of fields) row.push(...inside);
  return row;
}
/** The words in a text box. */
const boxIn = (node: WordNode): string =>
  isText(node)
    ? ""
    : node.localName === "txbxContent"
      ? node.children.map(wordsIn).join("\n")
      : (node.localName === "AlternateContent" ? node.children.slice(0, 1) : node.children)
          .map(boxIn)
          .join("");

/** What a paragraph says to whoever reads it. */
export const wordsIn = (node: WordNode | undefined): string =>
  node === undefined
    ? ""
    : piecesOf(node)
        .map(({ text }) => text)
        .join("");

/** All that someone put in a paragraph, seen or not, but not how it looks. To compare. */
export function contentIn(node: WordNode | undefined): string {
  if (node === undefined) return "";
  if (isText(node)) return node.value;
  if (/Pr$/u.test(node.localName) || UNWRITTEN.test(node.localName)) return "";
  const inside = node.children.map(contentIn).join("");
  if (PLAIN.has(node.localName)) return inside;
  const kind = attributeOf(node, "fldCharType") ?? attributeOf(node, "instr") ?? "";
  return `<${node.localName} ${kind}>${inside}</>`;
}
const PLAIN = new Set(["p", "r", "t", "ins", "hyperlink", "smartTag"]);
const UNWRITTEN =
  /^(?:commentR|bookmark|move\w+Range|customXml\w+Range|perm|proofErr|lastRendered)/u;

/** How all of a paragraph looks, whatever pieces its text is in. */
export function lookOf(paragraph: WordNode | undefined): string {
  const row: Array<[string, string]> = [];
  const plain = (node: WordNode): unknown =>
    isText(node)
      ? node.value
      : [
          node.localName,
          node.attributes.map(({ localName, value }) => [localName, value]),
          node.children.map(plain),
        ];
  const go = (node: WordNode, look: string) => {
    if (isText(node)) {
      const last = row.at(-1);
      if (last?.[0] === look) last[1] += node.value;
      else if (node.value !== "") row.push([look, node.value]);
      return;
    }
    const isLook = (child: WordNode) => !isText(child) && /Pr$/u.test(child.localName);
    const own = node.children.filter(isLook);
    const inside = own.length === 0 ? look : look + JSON.stringify(own.map(plain));
    if (node === paragraph) row.push([inside, ""]);
    for (const child of node.children) if (!isLook(child)) go(child, inside);
  };
  if (paragraph !== undefined) go(paragraph, "");
  return JSON.stringify(row);
}

/** Where in those words a place in one of its texts is. */
function indexOf(content: WordNode, node: string, offset: number): number | null {
  let count = 0;
  for (const { text, nodes, isThing } of piecesOf(content)) {
    if (nodes.includes(node))
      return count + (isThing ? text.length : Math.min(offset, text.length));
    count += text.length;
  }
  return null;
}
/** The words of a paragraph, and where in them this change wrote last. */
export function wordsAfter(content: WordNode, effects: ReadonlyArray<Effect>) {
  const text = wordsIn(content);
  let at = text.length;
  for (const effect of effects)
    if (effect.kind === "spliceText") {
      const { logicalId, utf16Start, insert } = effect;
      at = indexOf(content, logicalId, utf16Start + insert.length) ?? at;
    }
  return { text, at };
}
/** Whether a paragraph is as this person left it, whatever else is new there. */
function isDone(at: WordElement | undefined, { content, was, undone = [] }: WordDraft): boolean {
  const mine = contentIn(content);
  // One that was taken away, and is not there either.
  if (at === undefined) return mine === "" || mine === was;
  const says = contentIn(at);
  if (says === mine || was === undefined) return says === mine;
  const own = new Set(textHunks(was, mine).map((each) => JSON.stringify(each)));
  const others = textHunks(was, says).filter((each) => !own.delete(JSON.stringify(each)));
  return own.size === 0 && !others.some((each) => undone.some((place) => touches(each, place)));
}
/**
 * The same drafts beside the same paragraphs of another document, by the ids those have in the
 * file. What that document says already is no draft any more.
 */
export function draftsIn(next: WordPackage, drafts: ReadonlyArray<WordDraft>): WordDraft[] {
  const there = new Map<string, WordElement>();
  const look = (node: WordNode) => {
    if (isText(node)) return;
    const id = isParagraph(node) ? attributeOf(node, "paraId") : undefined;
    if (id !== undefined && !there.has(id)) there.set(id, node);
    node.children.forEach(look);
  };
  for (const { root } of next.parts.values()) look(root as unknown as WordNode);
  return drafts.flatMap((draft) => {
    const at = there.get(attributeOf(draft.content, "paraId") ?? "");
    if (isDone(at, draft)) return [];
    const { over: _, ...rest } = draft;
    return [{ ...rest, paragraph: at?.id ?? "" }];
  });
}
/** Words without what was around them. */
export function draftOf(text: string, edit: string, paragraph = ""): WordDraft {
  const letters: WordNode = { id: "letters", kind: "textValue", value: text };
  const put = (name: string, child: WordNode): WordElement => ({
    ...wordShell(name === "t" ? "text" : name === "r" ? "run" : "paragraph", name),
    id: name,
    children: [child],
  });
  const content = put("p", put("r", put("t", letters)));
  return { edit, paragraph, text, at: text.length, content };
}
/** The editor counts otherwise than one reads: these turn a place in one into one in the other. */
const offsetsIn = (paragraph: WordElement) =>
  paragraphOffsetIndex(paragraph as unknown as Parameters<typeof paragraphOffsetIndex>[0]);
export function offsetAt(content: WordElement, at: number): number {
  const index = offsetsIn(content);
  let count = 0;
  let last = 0;
  for (const { text, nodes, isThing } of piecesOf(content)) {
    const spans = nodes.flatMap((node) => index.spanOf(node) ?? []);
    const [start, end] = [
      Math.min(...spans.map((span) => span.start)),
      Math.max(...spans.map((span) => span.end)),
    ];
    if (spans.length > 0) {
      if (at <= count) return start;
      if (at < count + text.length) return isThing ? end : start + at - count;
      last = end;
    }
    count += text.length;
  }
  return last;
}
function indexAt(content: WordElement, offset: number): number {
  const { segments } = offsetsIn(content);
  const before = segments.findLast(({ start }) => start < offset);
  if (before === undefined) return 0;
  return indexOf(content, before.node.id, offset - before.start) ?? wordsIn(content).length;
}

/** Every paragraph an edit wrote in or made, with all that was in it before. */
export const writtenIn = (before: WordPackage, after: WordPackage) =>
  changedIn(before, after).flatMap(({ was, now }: Changed) =>
    now === undefined ? [] : [{ now, was: contentIn(was) }],
  );

const LETTERS = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Where the letter begins that a place stands in or, with `isAfter`, ends. */
function edgeOf(text: string, at: number, isAfter = false): number {
  const letter = LETTERS.segment(text).containing(at);
  if (letter === undefined || letter.index === at) return Math.min(at, text.length);
  return isAfter ? letter.index + letter.segment.length : letter.index;
}
/** The letter before a place or, with `isAfter`, behind it, whatever it is made of. */
const besideOf = (text: string, at: number, isAfter = false) =>
  isAfter ? edgeOf(text, Math.min(at + 1, text.length), true) : edgeOf(text, Math.max(0, at - 1));

export interface Caret {
  readonly paragraph: string;
  readonly start: number;
  readonly end: number;
  /** The paragraph where a selection ends that begins in another one. */
  readonly until?: string;
}

/** A key that changes the text without a letter of its own. */
export type EditKey = "Backspace" | "Delete" | "Enter";
/** What someone typed at one place. */
export type Typed = { readonly text: string } | { readonly key: EditKey };
type Written = ReadonlyArray<ReturnType<typeof writtenIn>[number] & { readonly at: number }>;

/**
 * Where someone writes on while the document itself does not take their letters. It is a copy of
 * the document in the engine, so everything they do there works as it does in the page.
 */
export class DraftPad {
  readonly edit: string;
  readonly #store: TreePackageStore;
  readonly #port: CollaborationDocumentPort;
  readonly #opening: WordPackage;
  /** What is in the page, when that is something else. */
  readonly #shown: WordPackage;
  /** Whether all of what they did last is in here, not only its letters. */
  isIn = false;
  /** Where they write in here. */
  #caret: Caret | null;
  /** Where the page still shows their cursor, or what they have selected. */
  #page: Caret | null;
  /** Where the page would show it, had it taken the last letters. */
  #next: Caret | null = null;
  /** The page can show their cursor anywhere, as what was around it changed. */
  #isAdrift = false;
  /** Every paragraph written in here, by the names the editor uses. */
  readonly written = new Set<string>();

  /** Whether all of it is in one paragraph that was there before, so that nothing else went. */
  get isInOne() {
    const [first, ...rest] = changedIn(this.#opening, this.#store.currentPackage());
    return rest.length === 0 && first?.was !== undefined && first.now !== undefined;
  }

  /**
   * `from`: they go on in a paragraph that already has their letters, at this place in its words or
   * where their cursor was in it; or they were in this one, when what is in the page now was not
   * there yet.
   */
  constructor(
    edit: string,
    opening: WordPackage,
    page: Caret | null,
    from?:
      | { readonly pkg: WordPackage; readonly paragraph: string; readonly at: number }
      | { readonly pkg: WordPackage; readonly caret: Caret; readonly shown?: WordPackage }
      | Caret,
  ) {
    const pkg = from !== undefined && "pkg" in from ? from.pkg : opening;
    this.edit = edit;
    this.#opening = opening;
    this.#shown = (from !== undefined && "shown" in from && from.shown) || opening;
    this.#store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    this.#port = createCollaborationDocumentPort(this.#store, { documentId: "draft" });
    this.#page = page;
    this.#caret = null;
    if (from === undefined) return;
    if (!("pkg" in from)) {
      this.#caret = from;
      return;
    }
    if ("caret" in from) {
      this.#caret = from.caret;
      this.written.add(from.caret.paragraph);
      return;
    }
    const { paragraph, at } = from;
    const content = nodeIn(pkg, paragraph);
    const start = content === null || isText(content) ? 0 : offsetAt(content, at);
    this.#caret = { paragraph, start, end: start };
    this.written.add(paragraph);
  }

  /**
   * Whether the page's cursor is still where it was. After a word from an input method the editor
   * puts it behind the letters, though they did not go in.
   */
  isAt(now: Caret): boolean {
    const isIt = (at: Caret | null) =>
      at?.paragraph === now.paragraph &&
      at.start === now.start &&
      at.end === now.end &&
      at.until === now.until;
    if (isIt(this.#next)) this.#page = now;
    this.#next = null;
    return this.#page === null ? this.#caret?.paragraph === now.paragraph : isIt(this.#page);
  }

  /** The page's cursor moved along with the letters around it. */
  follow(now: Caret) {
    if (this.#page !== null) this.#page = now;
  }

  /** The page shows their cursor here, if nobody said yet where. */
  rest(now: Caret) {
    this.#page ??= now;
  }

  /** What they write goes on in here, wherever the page shows their cursor by now. */
  goOnFrom(page: Caret | null) {
    this.#page = page;
    this.#next = null;
    this.#isAdrift = page === null;
  }

  /** What is written at the cursor in here, or over all that they had selected. */
  #over(ops: Ops, { paragraph: paragraphId, start, end }: Caret, page: Caret): Ops {
    const here: Array<Ops[number]> = [];
    let length = 0;
    for (const op of ops)
      if (op.op === "insertText") {
        here.push({ ...op, paragraphId, offset: start + length });
        length += op.text.length;
      } else if (
        op.op === "setRunProperties" &&
        op.paragraphId === page.paragraph &&
        page.until === undefined
      ) {
        const by = start - page.start;
        here.push({ ...op, paragraphId, start: Math.max(0, op.start + by), end: op.end + by });
      }
    if (end > start)
      here.push({ op: "deleteText", paragraphId, start: start + length, end: end + length });
    for (const op of ops)
      if (op.op === "splitParagraph") here.push({ ...op, paragraphId, offset: start + length });
    return here;
  }
  /** Which letters go in here for those that a key takes away in the page. */
  #goes(caret: Caret, page: Caret, { start, end }: Place): Place {
    const text = this.#port.paragraphByNodeId(caret.paragraph)?.text ?? "";
    const port = createCollaborationDocumentPort(
      new TreePackageStore(this.#shown, this.#shown.parts.get(this.#shown.mainDocumentPart)!),
      { documentId: "shown" },
    );
    const shown = port.paragraphByNodeId(page.paragraph)?.text ?? "";
    // One letter can be of another length than the one in the page.
    const [isBack, isAhead] = [start < page.start, end > page.end];
    const from = Math.max(0, caret.start - (page.start - start));
    const to = Math.min(text.length, caret.end + (end - page.end));
    return {
      start: !isBack
        ? caret.start
        : start === besideOf(shown, page.start)
          ? besideOf(text, caret.start)
          : edgeOf(text, from),
      end: !isAhead
        ? caret.end
        : end === besideOf(shown, page.end, true)
          ? besideOf(text, caret.end, true)
          : edgeOf(text, to, true),
    };
  }

  /** The same edit where the person is in here, or null when it is about another place. */
  #here(ops: Ops): Ops | null {
    const caret = this.#caret;
    if (caret === null) return ops;
    const at = caretOf(ops);
    if (at === null) return null;
    if (this.#page?.until !== undefined) {
      if (at.paragraph !== this.#page.paragraph && at.paragraph !== this.#page.until) return null;
      // All of that went with the first letter, but the page still has it. Alone, it is the key.
      const isKey = ops.every(({ op }) => op !== "insertText" && op !== "splitParagraph");
      const letter = this.#letter("Backspace");
      if (!isKey) return this.#over(ops, caret, this.#page);
      return letter.end > letter.start ? [{ op: "deleteText", ...letter }] : [];
    }
    if (!this.#isAdrift && (this.#page ?? caret).paragraph !== at.paragraph) return null;
    this.#isAdrift = false;
    const page = (this.#page ??= at);
    const { paragraph: paragraphId, start, end } = caret;
    if (end > start) return this.#over(ops, caret, page);
    const here: Array<Ops[number]> = [];
    // The editor often puts the letters in front of what is selected, and takes that out then.
    let ahead = { at: Infinity, length: 0 };
    const before = (offset: number) => (offset > ahead.at ? offset - ahead.length : offset);
    for (const [i, op] of ops.entries())
      if (!("paragraphId" in op) || op.paragraphId !== at.paragraph) here.push(op);
      else if (op.op === "insertText" || op.op === "splitParagraph") {
        if (op.offset !== page.start && op.offset !== page.end) return null;
        here.push({ ...op, paragraphId, offset: start });
        if (op.op === "insertText") ahead = { at: op.offset, length: op.text.length };
      } else if (op.op === "deleteText") {
        const selected = page.end > page.start;
        const [opStart, opEnd] = [before(op.start), before(op.end)];
        if (
          (i === 0 || ahead.length > 0) &&
          selected &&
          opStart === page.start &&
          opEnd === page.end
        ) {
          // What was selected went with the first letter. Alone, it is the key that deletes.
          if (ops.length === 1 && start > 0) here.push({ ...op, ...this.#letter("Backspace") });
        } else if (opStart === page.start || opEnd === page.end) {
          const { start: from, end: to } = this.#goes(caret, page, { start: opStart, end: opEnd });
          const by = from < start ? 0 : ahead.length;
          if (to > from) here.push({ ...op, paragraphId, start: from + by, end: to + by });
        } else return null;
      } else if (op.op === "setRunProperties") {
        // Such as the language of the letters it goes with.
        const by = start - page.start;
        here.push({ ...op, paragraphId, start: Math.max(0, op.start + by), end: op.end + by });
      } else return null;
    return here;
  }

  /**
   * Writes it in here. Returns the paragraphs that are not as they were, null when it is about
   * another place.
   */
  write(ops: Ops, scope: Scope, page = caretOf(ops)): Written | null {
    this.isIn = false;
    const here = this.#here(ops);
    if (here === null) return null;
    this.#page ??= page;
    for (const op of ops)
      if (op.op === "insertText") {
        const at = op.offset + op.text.length;
        this.#next = { paragraph: op.paragraphId, start: at, end: at };
      }
    const { isDone, written } = this.#apply(here, scope);
    return isDone ? written : (this.putLetters(ops) ?? written);
  }
  /** Letters are never lost, also when the rest of it cannot be in here. */
  putLetters(ops: Ops): Written | null {
    const text = ops.map((op) => (op.op === "insertText" ? op.text : "")).join("");
    const written = text === "" ? null : this.put({ text });
    this.isIn &&= ops.every(({ op }) => op === "insertText");
    return written;
  }
  /** What the letter before or behind the cursor in here is, or what is selected. */
  #letter(key: "Backspace" | "Delete") {
    const { paragraph: paragraphId, start, end } = this.#caret!;
    const text = this.#port.paragraphByNodeId(paragraphId)?.text ?? "";
    if (end > start) return { paragraphId, start, end };
    return key === "Backspace"
      ? { paragraphId, start: besideOf(text, start), end: start }
      : { paragraphId, start, end: besideOf(text, start, true) };
  }
  /** Writes where they are in here, without the page. Null when that is not possible. */
  put(what: Typed): Written | null {
    this.isIn = false;
    const caret = this.#caret;
    if (caret === null) return null;
    const { paragraph: paragraphId, start, end } = caret;
    const gone = { op: "deleteText", ...this.#letter("Delete") } as const;
    const ops: Array<Ops[number]> = [];
    if ("text" in what) {
      ops.push({ op: "insertText", paragraphId, offset: start, text: what.text });
      const by = what.text.length;
      if (end > start) ops.push({ ...gone, start: start + by, end: end + by });
    } else if (what.key === "Enter") {
      if (end > start) ops.push(gone);
      ops.push({ op: "splitParagraph", paragraphId, offset: start });
    } else {
      const letter = this.#letter(what.key);
      if (letter.end > letter.start) ops.push({ op: "deleteText", ...letter });
    }
    const { isDone, written } = this.#apply(ops, { kind: "body" });
    return isDone ? written : null;
  }
  #apply(here: Ops, scope: Scope): { readonly isDone: boolean; readonly written: Written } {
    const apply = (all: Ops) =>
      this.#store.transact(scope, (context) => {
        for (const op of all) context.apply(op);
      });
    // The letters count, also when their look cannot be had.
    const [had, was] = [this.#caret, this.#length()];
    const letters = here.filter(({ op }) => op !== "setRunProperties");
    this.isIn = here.length === 0 || apply(here).ok;
    const done = this.isIn || letters.length === 0 || apply(letters).ok;
    // What it does elsewhere does not take the cursor there.
    const paragraph = (this.#caret ?? caretOf(here))?.paragraph;
    if (done)
      for (const op of here)
        if ("paragraphId" in op && op.paragraphId === (this.#caret?.paragraph ?? paragraph))
          this.#move(op);
    // What Delete only strikes stays in the text, and the cursor goes past it.
    const [key] = here;
    if (done && here.length === 1 && key?.op === "deleteText" && had?.end === key.start) {
      const at = key.end + this.#length() - was;
      this.#caret = { paragraph: had.paragraph, start: at, end: at };
    }
    const caret = this.#caret;
    const written = writtenIn(this.#opening, this.#store.currentPackage()).map((each) => {
      this.written.add(each.now.id);
      const isHere = each.now.id === caret?.paragraph;
      return { ...each, at: isHere ? indexAt(each.now, caret.start) : wordsIn(each.now).length };
    });
    return { isDone: done, written };
  }
  #length = () => this.#port.paragraphByNodeId(this.#caret?.paragraph ?? "")?.text.length ?? 0;
  #move(op: Ops[number]) {
    const to = (paragraph: string, at: number) => (this.#caret = { paragraph, start: at, end: at });
    if (op.op === "insertText") to(op.paragraphId, op.offset + op.text.length);
    else if (op.op === "deleteText") to(op.paragraphId, op.start);
    else if (op.op === "splitParagraph") {
      const all = this.#port.paragraphs();
      const next = all[all.findIndex(({ nodeId }) => nodeId === op.paragraphId) + 1];
      to(next?.nodeId ?? op.paragraphId, 0);
    }
  }
}

/** What an edit writes, without how it looks. The editor asks again without that when it may not. */
export function writes(ops: Ops): string {
  const words = ops.filter(({ op }) => op !== "setRunProperties");
  return JSON.stringify((words.length > 0 ? words : ops).map((op) => ({ ...op, bias: null })));
}

/** Where the cursor was, or what was selected, when the editor asks for this. */
export function caretOf(ops: Ops): Caret | null {
  const [first, ...rest] = ops;
  if (first === undefined || !("paragraphId" in first)) return null;
  const { paragraphId: paragraph } = first;
  if (first.op === "deleteText")
    return rest.length > 0
      ? { paragraph, start: first.start, end: first.end }
      : { paragraph, start: first.end, end: first.end };
  const at = "offset" in first && typeof first.offset === "number" ? first.offset : 0;
  const by = first.op === "insertText" ? first.text.length : 0;
  // What was selected goes after the letters came in front of it.
  const gone = rest.find((op) => op.op === "deleteText" && op.start === at + by);
  return { paragraph, start: at, end: gone?.op === "deleteText" ? gone.end - by : at };
}

/** Where the cursor is after this, or null when it does not say so. */
export function caretAfter(ops: Ops): Caret | null {
  const written = ops.findLast(({ op }) => op === "insertText");
  const last = written ?? ops.findLast(({ op }) => op === "deleteText");
  if (last === undefined || ops.some(({ op }) => op === "splitParagraph")) return null;
  const at =
    last.op === "insertText"
      ? last.offset + last.text.length
      : last.op === "deleteText"
        ? last.start
        : 0;
  return "paragraphId" in last ? { paragraph: last.paragraphId, start: at, end: at } : null;
}
