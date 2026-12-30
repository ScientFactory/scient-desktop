import {
  type CanonicalPrimitiveJournal,
  type CollaborationDocumentPort,
  createCollaborationDocumentPort,
  historyGroupOfJournal,
} from "@docx-editor.dev/core/collaboration/replication";
import {
  addPackageComment,
  ORIGIN_IDS,
  paragraphOffsetIndex,
  type TreeDocOp,
  TreePackageStore,
} from "@docx-editor.dev/core/store";

import { openWord } from "../word/open.ts";
import { textHunks } from "../merge.ts";
import { markOf } from "../word/marks.ts";
import { attributeOf } from "../word/props.ts";
import {
  isParagraph,
  isText,
  toEngine,
  type WordElement,
  type WordNode,
  type WordPackage,
} from "../word/tree.ts";
import { changedIn, changesTo, Steps } from "./back.ts";
import {
  base64Of,
  type Change,
  type Effect,
  type Entry,
  isChange,
  isRefused,
  NotApplicable,
  type RefusalKind,
  OPENING,
  refuse,
} from "./change.ts";
import { breaks } from "./check.ts";
import { commentDates } from "./commentDates.ts";
import { besideIn, Cursor, movedTo } from "./cursor.ts";
import {
  contentIn,
  type DraftPad,
  draftsIn,
  type Place,
  withPlace,
  type WordDraft,
  wordsAfter,
  wordsIn,
} from "./drafts.ts";
import { halves, leftovers, pastedOver, withItsLinks } from "./leftovers.ts";
import { Suggested } from "./numbers.ts";
import { following, isAboutOther, meetIn, type Mode, overlapIn, saysOf } from "./suggestions.ts";
import { type Plan, WordTree } from "./tree.ts";
import { type Revision, sightOf, type Suggesting, suggesting } from "./waiting.ts";

export type { WordDraft };

/** All letters, also those that are suggested to go. */
const lettersIn = (node: WordNode): string =>
  isText(node) ? node.value : node.children.map(lettersIn).join("");
/** Whether a paragraph only lost a piece, so that nothing was written. */
function isLess(now: WordElement, was: WordElement): boolean {
  const [text, of] = [lettersIn(now), lettersIn(was)];
  let [head, tail] = [0, 0];
  while (head < text.length && text[head] === of[head]) head += 1;
  while (tail < text.length - head && text.at(-1 - tail) === of.at(-1 - tail)) tail += 1;
  return text.length <= of.length && head + tail === text.length;
}

/** What holds the letters of a run, also of a deleted one. */
const WORDS = new Set(["t", "delText", "instrText", "delInstrText"]);

type Paragraph = Parameters<typeof paragraphOffsetIndex>[0];

/** What a window that closes leaves for the next one. */
export interface WordLeft {
  /** What the server has not answered. It goes in if nobody changed the document since. */
  readonly waiting: ReadonlyArray<Change>;
  readonly drafts: ReadonlyArray<WordDraft>;
  /**
   * The paragraphs as `waiting` leaves them, for a document it cannot go in. Without a word in it,
   * one was emptied or taken away. An older Scient kept `waiting` without it.
   */
  readonly last?: ReadonlyArray<WordDraft>;
  /** What waits is something else than text, such as how a paragraph looks. */
  readonly isOther?: true;
  /** Something without words waited for the turn, such as a new look. It was not done. */
  readonly isLost?: true;
}
/** Whether an older Scient kept it, so that only the document it was made on can tell what it says. */
export const isOld = ({ waiting, last }: WordLeft) => waiting.length > 0 && last === undefined;
/** What of that is to be shown beside another document, and whether something can only be told. */
export function carried({ drafts, last = [], isOther }: WordLeft, next: WordPackage) {
  const all = draftsIn(next, [...drafts, ...last]);
  const shown = all.filter(({ text }) => text !== "");
  return { drafts: shown, isRefused: isOther === true || shown.length < all.length };
}

const resting = ({ waits: _, ...draft }: WordDraft): WordDraft => draft;
/** It only stands there. A window that finds it does not know what they saw. */
const standing = ({ waits: _, over: __, ...draft }: WordDraft): WordDraft => draft;

/** What is selected. */
export interface Range {
  readonly anchor: { readonly blockId: string; readonly offset: number };
  readonly head: Range["anchor"];
}
/** Why an edit was not made, or taken back. */
export interface Blocked {
  /** For whoever looks into it; nothing to show. */
  readonly why?: string;
  /** What they saw was not what is there now. They can look again and decide. */
  readonly isStale?: boolean;
  /** What they wrote with it is a draft, and shows that it did not go in. */
  readonly isKept?: boolean;
  /** What stood in the way, for usage reports, where it is neither of these. */
  readonly kind?: RefusalKind;
  /** Something that should not happen. The document is sound all the same. */
  readonly fault?: unknown;
}
/**
 * A command of several steps can say twice that a child goes elsewhere among the others, the second
 * time counted from where it stood at first. This is which one that is about.
 */
function movedAgain({ effects }: CanonicalPrimitiveJournal, at: number): string | null {
  const [out, back] = [effects[at]!, effects[at + 1]];
  if (out.kind !== "spliceChildren" || back?.kind !== "spliceChildren") return null;
  if (out.parentLogicalId !== back.parentLogicalId) return null;
  if (out.deleteCount !== 1 || out.childLogicalIds.length > 0) return null;
  if (back.deleteCount > 0 || back.childLogicalIds.length !== 1) return null;
  return back.childLogicalIds[0]!;
}
/** A suggestion about someone else's suggestion. The document takes it only as a comment. */
class OverOther extends NotApplicable {
  override readonly kind = "other-suggestion";
  readonly paragraphs: ReadonlyArray<WordElement>;
  constructor(paragraphs: ReadonlyArray<WordElement>) {
    super("it is about someone else's suggestion");
    this.paragraphs = paragraphs;
  }
}

/** One edit while it is made: all that comes of one key, command or drag. */
interface Making {
  readonly id: string;
  readonly from: WordTree;
  effects: ReadonlyArray<Effect>;
  mode: Mode;
  readonly back: boolean;
  group: symbol | undefined;
  /** What it may have left without what it leads to. */
  readonly open: Set<string>;
}

interface Options {
  /** This window, as the server named it. */
  readonly by: string;
  readonly opening: WordPackage;
  /** Everything the server answered so far. */
  readonly log?: ReadonlyArray<Entry>;
  /** What earlier windows of this person left. */
  readonly left?: ReadonlyArray<WordLeft>;
  readonly port: CollaborationDocumentPort;
  readonly send: (change: Change) => void;
  /** The number of the turn this window has. */
  readonly turn: () => number | null;
  /** How the person edits right now. */
  readonly mode?: () => Mode;
  /** What each suggestion said when the person said yes or no; null when that is what it says. */
  readonly seen?: () => ReadonlyMap<string, string> | null;
  /** The engine is still busy with a command, which will do more. */
  readonly isBusy?: () => boolean;
  /** What this window was, when the editor let go of it and takes it up again. */
  readonly was?: ReturnType<WordWindow["was"]>;
  /** An edit is not made, or did not go in. What was written with it is a draft now. */
  readonly onBlocked?: (why: Blocked) => void;
  /** They may still be typing it. `comment` puts it in the document; without this that is at once. */
  readonly onOverlap?: (draft: WordDraft) => void;
}

/**
 * One window's document: always what the server has, and on top of it this window's own changes
 * the server has not answered yet.
 */
export class WordWindow {
  /** This window, from the server. */
  readonly by: string;
  /** What the server has. */
  confirmed: WordTree;
  /** What the editor shows. The same object while nothing waits. */
  shown: WordTree;
  readonly steps: Steps;
  /** Its own changes that have no answer yet, each made on the one before. */
  pending: Change[] = [];
  drafts: WordDraft[] = [];
  /** By edit: a paragraph as it was before they wrote in someone else's suggestion there. */
  readonly #before = new Map<string, WordElement>();
  /** What each draft that waits was written beside, by its edit. */
  readonly #sights = new Map<string, { readonly paragraph: string; readonly sight: string }>();
  /** What an older Scient kept, and nothing here can tell what it says. */
  readonly unread: WordLeft[] = [];
  /** The document after each of `pending`, by its name. */
  readonly #after = new Map<string, WordPackage>();
  /** Where the first `count` of `pending` wrote, in what the paragraphs say in `from`. */
  #wrote: { from: WordPackage; count: number; places: Map<string, Place[]> } | null = null;
  readonly cursor = new Cursor();
  readonly #numbers: Suggested;
  readonly #options: Options;
  readonly #port: CollaborationDocumentPort;
  readonly #agents = new Set<string>();
  #stop: () => void;
  #count = 0;
  /** The last change in `confirmed`. */
  #last = OPENING;
  get lastChange() {
    return this.#last;
  }
  #making: Making | null = null;
  #writing: Range["head"] | null = null;
  /** The editor has something else than `shown`. */
  #differs = false;
  /** What the editor showed last. */
  #drawn: WordPackage;
  /** This engine names its own new nodes; everyone else knows them by a name nobody else gives. */
  readonly #wire = new Map<string, string>();
  readonly #local = new Map<string, string>();
  #given = new WeakMap<WordNode, WordNode>();

  constructor(options: Options) {
    this.by = options.by;
    this.#options = options;
    this.#port = options.port;
    this.#count = options.was?.count ?? 0;
    this.steps = options.was?.steps ?? new Steps();
    this.#numbers = options.was?.numbers ?? new Suggested();
    this.confirmed = new WordTree(options.opening);
    const { log = [], left = [], was } = options;
    /** Whether each change went in. */
    const answers = new Map<string, boolean>();
    /** The steps know what this window had heard before the editor let go of it. */
    let isNews = was?.last === OPENING;
    for (const entry of log)
      if (isChange(entry)) {
        const { pkg } = this.confirmed;
        this.confirmed.apply(entry);
        if (isNews) this.#remember(entry, pkg);
        this.#last = entry.id;
        isNews ||= entry.id === was?.last;
        answers.set(entry.id, true);
      } else if (isRefused(entry)) answers.set(entry.refused, false);
      else if (entry.agent) this.#agents.add(entry.opened);
    this.confirmed.settle();
    this.shown = this.confirmed;
    for (const each of left) {
      this.drafts.push(...each.drafts.map(standing));
      this.#takeUp(each, answers, log);
    }
    this.#drawn = this.shown.pkg;
    this.#stop = options.port.observePrimitiveJournal((journal) => this.#journal(journal));
    // `openWord` names paragraphs the editor leaves without a name. When there are none, the
    // editor keeps its own copy of the same document, and would compare and lay out all of it at
    // someone else's first letter. So it gets this one by way of a package that is not the same.
    if (!this.#show()) {
      this.#show([["scient", new Uint8Array()]]);
      this.#show();
    }
  }
  /** What a window that closed had not heard about: it goes in now, or becomes drafts. */
  #takeUp(left: WordLeft, answers: ReadonlyMap<string, boolean>, log: ReadonlyArray<Entry>) {
    const { waiting, last: written = [] } = left;
    const rest = waiting.filter(({ id }) => answers.get(id) !== true);
    const [first] = rest;
    if (first === undefined) return;
    const isOpen = rest.every(({ id }) => !answers.has(id));
    if (isOpen && first.seen === (this.pending.at(-1)?.id ?? this.#last)) {
      const next = new WordTree(this.shown);
      const take = (change: Change) => {
        const why = next.take(change);
        this.#after.set(change.id, next.pkg);
        return why === null;
      };
      if (rest.every(take)) {
        this.pending.push(...rest);
        this.shown = next;
        return;
      }
    }
    // As it was when they wrote it.
    const then = new WordTree(this.#options.opening);
    let last = OPENING;
    for (const change of log.filter(isChange)) {
      if (last === first.seen) break;
      then.apply(change);
      last = change.id;
    }
    const next = new WordTree(then);
    const fits = last === first.seen && rest.every((each) => next.take(each) === null);
    if (!fits && isOld(left)) return void this.unread.push(left);
    const isKept = this.#keep(
      fits ? this.#written(then.pkg, next.pkg, first.id) : draftsIn(this.shown.pkg, written),
    );
    this.steps.clear();
    queueMicrotask(() =>
      this.#options.onBlocked?.({ why: "the document changed", isStale: true, isKept }),
    );
  }
  destroy = () => this.#stop();
  /** What the next one of this same window goes on with. */
  was = () => ({
    count: this.#count,
    steps: this.steps,
    numbers: this.#numbers,
    last: this.#last,
  });

  readonly #name = (local: string) => this.#wire.get(local) ?? local;
  localOf = (name: string) => this.#local.get(name) ?? name;
  nameOf = (local: string) => this.#name(local);

  /** The engine moves insertions inside a deletion to its end. Keep where they began. */
  willWrite(ops: ReadonlyArray<TreeDocOp>) {
    if (this.#making !== null || ops.length === 0) return;
    const [first] = ops;
    this.#writing =
      (first?.op === "insertText" && first.text !== "") ||
      first?.op === "insertHardBreak" ||
      first?.op === "insertTab"
        ? { blockId: this.#name(first.paragraphId), offset: first.offset }
        : null;
  }

  /** Everything done so far goes out now. */
  flush() {
    this.#port.flushPendingJournals();
    this.#finish();
  }
  /** The window has the turn, maybe again: what has no answer yet is sent in it. */
  resend() {
    const turn = this.#options.turn();
    if (turn === null) return;
    this.pending = this.pending.map((change) => ({ ...change, turn }));
    this.pending.forEach(this.#options.send);
  }
  /**
   * Inserting before splits at zero. The editor leaves the original paragraph
   * ID on the new text, and its handle follows the old text into a fresh
   * paragraph. Exchange their positions and contents in this same edit so
   * both the Word ID and our collaboration node stay with the old text.
   */
  keepParagraphAnchors(pairs: ReadonlyArray<readonly [string, string]>) {
    this.flush();
    if (!this.#making || !this.#options.isBusy?.()) refuse("no active paragraph insertion");
    const paragraph = (id: string) => {
      const node = this.shown.node(this.nameOfParagraph(id) ?? "");
      if (!node || isText(node) || !isParagraph(node) || attributeOf(node, "paraId") !== id)
        return refuse("missing split paragraph");
      return node;
    };
    const effects: Effect[] = [];
    for (const [oldId, newId] of pairs) {
      if (oldId === newId) continue;
      const head = paragraph(oldId);
      const tail = paragraph(newId);
      const parent = this.shown.node(this.shown.parentOf(head.id) ?? "");
      if (!parent || isText(parent)) return refuse("missing parent for paragraph insertion");
      const a = parent.children.indexOf(head),
        b = parent.children.indexOf(tail);
      if (a < 0 || b <= a) return refuse("split paragraphs are not in order");
      const span = parent.children.slice(a, b + 1).map((node) => node.id);
      // A range starting exactly at offset zero can be left ahead of
      // the inserted words. Carry its boundary with the original text.
      const markers = head.children.filter(
        (node) =>
          !isText(node) &&
          /^(?:commentRange|bookmark|perm|moveFromRange|moveToRange|customXml.*Range)(?:Start|End)$/u.test(
            node.localName,
          ),
      );
      const original = [...tail.children];
      original.splice(original[0]?.kind === "paragraphProperties" ? 1 : 0, 0, ...markers);
      effects.push(
        {
          kind: "splice",
          parent: parent.id,
          after: null,
          gone: span,
          put: [tail.id, ...span.slice(1, -1), head.id],
        },
        {
          kind: "splice",
          parent: head.id,
          after: null,
          gone: head.children.map((c) => c.id),
          put: original.map((c) => c.id),
        },
        {
          kind: "splice",
          parent: tail.id,
          after: null,
          gone: tail.children.map((c) => c.id),
          put: head.children.filter((c) => !markers.includes(c)).map((c) => c.id),
        },
      );
    }
    if (effects.length) {
      this.#make(effects);
      this.#show();
    }
  }
  /** The name of a paragraph the editor knows by the id that is written to the file. */
  nameOfParagraph(paraId: string): string | undefined {
    const found = this.#port.paragraphByStableId(paraId);
    return found === null ? undefined : this.#name(found.nodeId);
  }
  placeOf(paragraph: string, offset: number) {
    const found = this.#port.paragraphByNodeId(this.localOf(paragraph));
    if (!found) return undefined;
    const { nodeId, paragraphId, text } = found;
    return { nodeId, paragraphId: paragraphId ?? nodeId, offset: Math.min(offset, text.length) };
  }
  /** The document, or an earlier one, as the editor has it, or with a draft in place of its paragraph. */
  copy(draft?: Pick<WordDraft, "paragraph" | "content">, of = this.shown.pkg): WordPackage {
    const pkg = this.#named(of);
    if (draft === undefined) return pkg;
    const [id, content] = [this.localOf(draft.paragraph), this.#give(draft.content)];
    const parts = new Map(pkg.parts);
    const put = (node: WordNode): WordNode => {
      if (node.id === id) return { ...content, id };
      if (isText(node)) return node;
      const children = node.children.map(put);
      return children.every((child, i) => child === node.children[i])
        ? node
        : { ...node, children };
    };
    for (const [name, part] of parts) {
      const root = put(part.root as unknown as WordNode);
      if (root !== (part.root as unknown)) parts.set(name, { ...part, root: root as never });
    }
    return { ...pkg, parts };
  }
  /** What they are about to write in this paragraph, as it was in `seen`, waits for a pause. */
  willWait(edit: string, local: string, seen = this.shown.pkg) {
    const paragraph = this.#name(local);
    const sight = sightOf(seen, paragraph);
    if (sight !== null) this.#sights.set(edit, { paragraph, sight });
  }
  /** Whether a draft still waits, and beside what they saw. */
  waits(edit: string): boolean {
    const seen = this.#sights.get(edit);
    if (seen === undefined || !this.drafts.some((each) => each.edit === edit && each.waits))
      return false;
    return sightOf(this.shown.pkg, seen.paragraph) === seen.sight;
  }
  /** They do not want it any more, whatever letters came to it meanwhile. */
  discard({ edit, paragraph }: WordDraft) {
    this.#sights.delete(edit);
    this.#before.delete(`${edit} ${paragraph}`);
    this.drafts = this.drafts.flatMap((each) =>
      each.edit !== edit ? [each] : each.paragraph === paragraph ? [] : [resting(each)],
    );
  }
  #stopWaiting(edits: ReadonlyArray<string>) {
    for (const edit of edits) this.#sights.delete(edit);
    this.drafts = this.drafts.map((each) => (edits.includes(each.edit) ? resting(each) : each));
  }
  /**
   * Makes suggestions of the drafts that waited in one paragraph, in one step. If someone changed
   * it meanwhile, or it is not sure what they would say, they stay drafts and wait no more.
   * Returns where the last of them ends, and where other places in it are then.
   */
  suggest(
    edits: ReadonlyArray<string>,
    revision: Revision,
  ): ({ readonly end: Range["head"] } & Pick<Suggesting, "after" | "by">) | null {
    this.flush();
    const drafts = this.drafts.filter((each) => each.waits && edits.includes(each.edit));
    const isSafe = drafts.length > 0 && edits.every((edit) => this.waits(edit));
    this.#stopWaiting(edits);
    if (!isSafe) return null;
    const blockId = this.localOf(drafts[0]!.paragraph);
    const made = suggesting(this.copy(), blockId, drafts, revision);
    if (made === null) return null;
    const from = this.shown;
    try {
      for (const journal of made.journals)
        this.#make(withItsLinks(this.#outgoing(journal), this.shown), { mode: "suggest" });
    } catch {
      this.#making = null;
      this.shown = from;
      return null;
    }
    this.#differs = true;
    // Once it is sent, it is kept with what has no answer yet.
    const before = this.drafts;
    this.drafts = before.filter(({ edit }) => !edits.includes(edit));
    if (this.#finish()) return { ...made, end: { blockId, offset: made.end } };
    this.drafts = [...before, ...this.drafts.filter((each) => !before.includes(each))];
    return null;
  }
  /** What one edit in a place someone else writes in made of it. */
  draft(
    { edit, written, isInOne }: Pick<DraftPad, "edit" | "written" | "isInOne">,
    paragraphs: ReadonlyArray<{ readonly now: WordElement; readonly at: number }>,
  ) {
    const names = new Set([...written].map(this.#name));
    const over = new Set(
      this.drafts.filter((each) => each.edit === edit && each.over).map((each) => each.paragraph),
    );
    const seen = this.#sights.get(edit)?.paragraph;
    const waits = isInOne && paragraphs.every(({ now }) => this.#name(now.id) === seen);
    if (!waits) this.#stopWaiting([edit]);
    this.drafts = [
      ...this.drafts.filter((each) => each.edit !== edit || !names.has(each.paragraph)),
      ...paragraphs.map(({ now, at }) => ({
        edit,
        paragraph: this.#name(now.id),
        text: wordsIn(now),
        at,
        content: now,
        ...(over.has(this.#name(now.id)) && { over: true as const }),
        ...(waits && { waits }),
      })),
    ];
  }
  /**
   * Puts what someone suggests about another's suggestion beside that, as a comment on it. The
   * draft goes once that is in. False when there is nothing to put it on any more.
   */
  comment(draft: WordDraft): boolean {
    this.flush();
    const node = this.shown.node(draft.paragraph);
    if (node === undefined || isText(node)) return false;
    const now = this.#give(node) as WordElement;
    const before = this.#before.get(`${draft.edit} ${draft.paragraph}`);
    const overlap = overlapIn(
      before === undefined ? now : (this.#give(before) as WordElement),
      this.#give(draft.content) as WordElement,
    );
    // Whoever reads the comment sees nothing of the rest.
    if (overlap === null || !overlap.isAll) return false;
    const { on, own, was, now: says } = overlap;
    const index = paragraphOffsetIndex(toEngine(now) as Paragraph);
    const spans = [...on.goes, ...on.comes].flatMap(({ id }) => index.spanOf(id) ?? []);
    const [first] = [...own.comes, ...own.goes];
    const date = first && attributeOf(first, "date");
    if (spans.length === 0 || !date) return false;
    const pkg = this.copy();
    const store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    const journals: CanonicalPrimitiveJournal[] = [];
    const port = createCollaborationDocumentPort(store, { documentId: "comment" });
    const stop = port.observePrimitiveJournal((journal) => journals.push(journal));
    const done = addPackageComment(store, {
      anchor: {
        paragraphId: now.id,
        start: Math.min(...spans.map(({ start }) => start)),
        end: Math.max(...spans.map(({ end }) => end)),
      },
      author: own.author,
      date,
      text: `${was} \u2192 ${says}`,
      actorId: this.by,
    });
    port.flushPendingJournals();
    stop();
    if (!done.ok || journals.length === 0) return false;
    try {
      for (const journal of journals)
        this.#make(withItsLinks(this.#outgoing(journal), this.shown), { mode: "suggest" });
    } catch (caught) {
      this.#giveUp(caught);
      return false;
    }
    this.#differs = true;
    this.drafts = this.drafts.filter((each) => each !== draft);
    this.#before.delete(`${draft.edit} ${draft.paragraph}`);
    return this.#finish();
  }

  // ── what this window changed ─────────────────────────────────────────────────────────────

  #journal(journal: CanonicalPrimitiveJournal) {
    const group = historyGroupOfJournal(journal);
    try {
      const said = this.#outgoing(journal);
      if (said.length === 0) return;
      const effects = withItsLinks(said, this.shown);
      // The engine keeps the type of a file it takes away, and does not say so of a file's bytes.
      this.#differs ||= effects.some(({ kind }) => /^delete(?:XmlPart|Binary)$/u.test(kind));
      this.#differs ||= effects.length > said.length;
      this.#make(effects, { group, mode: this.#options.mode?.() ?? "direct" });
      this.#drawn = this.shown.pkg;
    } catch (caught) {
      this.#giveUp(caught);
    }
  }
  /** Adds to the edit that is being made, or starts one. */
  #make(
    effects: ReadonlyArray<Effect>,
    { mode, group, back = false }: Partial<Pick<Making, "mode" | "group" | "back">> = {},
  ) {
    const next = new WordTree(this.shown);
    const [plan, own] = this.#planOwn(back ? effects : this.#suggested(effects), next);
    plan.make();
    this.#differs ||= own !== effects;
    if (this.#making === null) {
      const id = `${this.by}:${(this.#count += 1)}`;
      const open = new Set<string>();
      const from = this.shown;
      this.#making = { id, from, back, open, effects: [], group, mode: mode ?? "direct" };
      queueMicrotask(() => this.#finish());
    }
    this.shown = next;
    const making = this.#making;
    making.effects = [...making.effects, ...own];
    making.group = group ?? making.group;
    if (mode === "decide") making.mode = mode;
    for (const name of plan.open) making.open.add(name);
  }
  #suggested = (effects: ReadonlyArray<Effect>) =>
    this.#numbers.own(effects, this.shown.pkg, (id) => {
      const node = this.shown.node(id);
      return node === undefined || isText(node) ? "" : node.localName;
    });
  /** The engine can give two paragraphs one id. The second gets another before anyone sees it. */
  #planOwn(effects: ReadonlyArray<Effect>, tree: WordTree): readonly [Plan, ReadonlyArray<Effect>] {
    const plan = tree.plan(effects, true);
    if (plan.twice.size === 0) return [plan, effects];
    const made = new Set(
      effects.flatMap((each) => (each.kind === "putNode" ? [each.descriptor.logicalId] : [])),
    );
    const own = effects.map((each) =>
      each.kind === "setAttribute" &&
      made.has(each.logicalId) &&
      /^paraId/u.test(each.qname.localName) &&
      plan.twice.has(each.value ?? "")
        ? { ...each, value: plan.twice.get(each.value!)! }
        : each,
    );
    return [tree.plan(own, true), own];
  }
  /** The key or gesture is over. False when it is taken back after all. */
  #finish(): boolean {
    const making = this.#making;
    if (this.#options.isBusy?.()) return true;
    const writing = this.#writing;
    this.#writing = null;
    if (making === null) return true;
    const { id, from, back, group } = making;
    try {
      this.#complete(making, writing);
      const { pkg } = this.shown;
      const why = breaks(from.pkg, pkg, back ? this.#options.opening : undefined);
      if (why !== null) refuse(why);
      if (!back && isAboutOther(from.pkg, pkg))
        refuse("it is about someone else's suggestion", "other-suggestion");
      if (this.#options.turn() === null) refuse("it is not their turn", "waiting");
    } catch (cause) {
      this.#giveUp(cause);
      return false;
    }
    this.#making = null;
    if (this.#differs) this.#show();
    this.#numbers.settle();
    const change: Change = {
      id,
      by: this.by,
      turn: this.#options.turn()!,
      seen: this.pending.at(-1)?.id ?? this.#last,
      effects: making.effects,
      ...(back && { back }),
    };
    this.pending.push(change);
    this.#after.set(id, this.shown.pkg);
    if (!back) this.steps.did(from.pkg, this.shown.pkg, group);
    this.#options.send(change);
    return true;
  }
  /** What follows from an edit: the rest of a suggestion, and what was left behind. */
  #complete(making: Making, writing: Range["head"] | null) {
    const { from, back, mode, open } = making;
    if (back) return;
    const add = (more: ReadonlyArray<Effect>) => {
      if (more.length === 0) return false;
      this.#make(more);
      return (this.#differs = true);
    };
    const changed = changedIn(from.pkg, this.shown.pkg);
    if (mode === "suggest") {
      const over = changed.flatMap(({ was, now }) =>
        now !== undefined && overlapIn(was ?? null, now) !== null ? [now] : [],
      );
      if (over.length > 0) throw new OverOther(over);
      if (changed.some(({ was, now }) => was && now && meetIn(was, now)))
        refuse("it would run into someone else's suggestion", "other-suggestion");
    }
    const seen = mode === "decide" ? (this.#options.seen?.() ?? null) : null;
    const now = seen && saysOf(from.pkg);
    const isSeen = (name: string) => seen === null || seen.get(name) === now!.get(name);
    let index: ReturnType<typeof paragraphOffsetIndex> | undefined;
    const isInside = (id: string) => {
      if (writing === null) return false;
      const paragraph = from.node(writing.blockId);
      if (!paragraph || isText(paragraph)) return false;
      index ??= paragraphOffsetIndex(toEngine(paragraph) as Paragraph);
      const span = index.spanOf(id);
      return span !== null && span.start < writing.offset && writing.offset < span.end;
    };
    add(following(changed, mode, (node) => this.shown.parentOf(node)!, isSeen, isInside));
    // Taking one thing away can leave another without what it is for.
    add(halves(from.pkg, this.shown));
    while (add(leftovers(open, this.shown)));
    add(commentDates(this.shown, making.effects, this.localOf));
  }
  /**
   * Nobody else could take this, so it may not stay here either. The words stay as a draft, and
   * the person is told.
   */
  #giveUp(cause: unknown) {
    const { length } = this.drafts;
    const had = this.#attempted();
    const making = this.#making;
    this.#making = null;
    if (making !== null) this.shown = making.from;
    const edit = `${this.by}!${(this.#count += 1)}`;
    const paragraphs = cause instanceof OverOther ? cause.paragraphs : [];
    for (const { paragraph, content } of paragraphs.length > 0 ? [] : had) {
      const text = wordsIn(content);
      const was = this.shown.node(paragraph);
      if (was === undefined || contentIn(content) === contentIn(was)) continue;
      // Nothing is written that could be lost.
      if (isLess(content, was as WordElement)) continue;
      this.drafts.push({ edit, paragraph, text, at: text.length, content });
    }
    const over = paragraphs.map((content): WordDraft => {
      const { text, at } = wordsAfter(content, making!.effects);
      const before = making!.from.node(content.id);
      if (before !== undefined && !isText(before))
        this.#before.set(`${edit} ${content.id}`, before);
      return { edit, paragraph: content.id, text, at, content, over: true };
    });
    this.drafts.push(...over);
    this.#show();
    for (const draft of over)
      if (this.#options.onOverlap !== undefined) this.#options.onOverlap(draft);
      else this.comment(draft);
    if (over.length > 0) return;
    this.#options.onBlocked?.({
      ...(cause instanceof NotApplicable
        ? { why: cause.message, kind: cause.kind }
        : { fault: cause }),
      isKept: this.drafts.length > length,
    });
  }
  /** Every paragraph as it is in the editor now, before anything is taken back. */
  #attempted(): Array<{ readonly paragraph: string; readonly content: WordElement }> {
    const names = new Map<string, string>();
    for (const { nodeId, paragraphId } of this.#port.paragraphs())
      if (paragraphId !== null) names.set(paragraphId, this.#name(nodeId));
    const found: Array<{ readonly paragraph: string; readonly content: WordElement }> = [];
    const look = (node: WordNode) => {
      if (isText(node)) return;
      const paragraph = isParagraph(node) && names.get(attributeOf(node, "paraId") ?? "");
      if (paragraph) found.push({ paragraph, content: node });
      node.children.forEach(look);
    };
    for (const { root } of openWord(this.#port.save()).parts.values())
      look(root as unknown as WordNode);
    return found;
  }
  /** Goes back to the document before the last step, or on to the one after it. */
  step(way: "undo" | "redo"): boolean {
    this.flush();
    const to = this.steps.to(way);
    if (to === null) return false;
    if (!this.#makeAgain(to)) {
      this.steps.clear();
      return false;
    }
    this.steps.took(way);
    return this.#finish();
  }
  /** Makes the document this earlier state of it. */
  backTo(state: WordPackage): boolean {
    this.flush();
    return this.#makeAgain(state) && this.#finish();
  }
  #makeAgain(state: WordPackage): boolean {
    const effects = changesTo(state, this.shown);
    try {
      if (effects.length > 0) this.#make(effects, { back: true });
    } catch (caught) {
      this.#giveUp(caught);
      return false;
    }
    return (this.#differs = true);
  }

  /**
   * The engine gives a new node the name of one that is gone. That one can still come back here,
   * and then needs another.
   */
  #free(local: string) {
    const had = this.#name(local);
    const other = `${had}'${(this.#count += 1)}`;
    this.#wire.set(other, had);
    this.#local.set(had, other);
    if (this.shown.node(had) !== undefined) this.#given = new WeakMap();
  }

  /**
   * The engine declares a node again when it only turns it into another kind, as it does with the
   * letters of a rejected deletion. A new node can have the name of one that goes in the same
   * change; that one is put somewhere, and filled from empty.
   */
  #turns(journal: CanonicalPrimitiveJournal, at: number, name: string) {
    const effect = journal.effects[at]!;
    const was = this.shown.node(name);
    if (effect.kind !== "putNode" || !("qname" in effect.descriptor)) return false;
    if (was === undefined || isText(was)) return false;
    const { logicalId: id, kind, qname } = effect.descriptor;
    if (was.kind === kind && was.localName === qname.localName) return false;
    const later = journal.effects.slice(at + 1);
    const placed = later.some(
      (each) =>
        (each.kind === "spliceChildren" && each.childLogicalIds.includes(id)) ||
        (each.kind === "moveNode" && each.logicalId === id) ||
        (each.kind === "putXmlPart" && each.rootLogicalId === id),
    );
    if (!placed) return true;
    const fill = later.find(
      (each) => each.kind === "spliceChildren" && each.parentLogicalId === id,
    );
    if (fill?.kind !== "spliceChildren")
      return WORDS.has(was.localName) && WORDS.has(qname.localName);
    return fill.start !== 0 || fill.deleteCount !== 0;
  }

  #outgoing(journal: CanonicalPrimitiveJournal): Effect[] {
    const children = new Map<string, string[]>();
    const childrenOf = (name: string) => {
      let held = children.get(name);
      if (held === undefined) {
        const node = this.shown.node(name);
        held = node === undefined || isText(node) ? [] : node.children.map((c) => c.id);
        children.set(name, held);
      }
      return held;
    };
    const parents = new Map<string, string>();
    const named = this.#name;
    const first = pastedOver(journal, this.shown).map(({ parent, mark }): Effect => {
      const all = childrenOf(parent);
      all.splice(all.indexOf(mark), 1);
      return { kind: "splice", parent, after: null, gone: [mark], put: [] };
    });
    const rest = journal.effects.flatMap((effect, at): Effect | Effect[] => {
      switch (effect.kind) {
        case "putNode": {
          const local = effect.descriptor.logicalId;
          const turn = this.#turns(journal, at, named(local));
          if (!turn) {
            const name = `${this.by}~${(this.#count += 1)}`;
            this.#free(local);
            this.#wire.set(local, name);
            this.#local.set(name, local);
            children.set(name, []);
          }
          const descriptor = { ...effect.descriptor, logicalId: named(local) };
          return turn ? { ...effect, descriptor, turn } : { ...effect, descriptor };
        }
        case "spliceChildren": {
          const parent = named(effect.parentLogicalId);
          const all = childrenOf(parent);
          const again = movedAgain(journal, at);
          if (again !== null && all.includes(named(again))) {
            const id = named(again);
            const from = all.indexOf(id);
            all.splice(from, 1);
            return { kind: "splice", parent, after: all[from - 1] ?? null, gone: [id], put: [] };
          }
          const after = effect.start === 0 ? null : all[effect.start - 1]!;
          const put = effect.childLogicalIds.map(named);
          const gone = all.splice(effect.start, effect.deleteCount, ...put);
          for (const id of put) parents.set(id, parent);
          return { kind: "splice", parent, after, gone, put };
        }
        case "moveNode": {
          const id = named(effect.logicalId);
          const parent = named(effect.destinationParentLogicalId);
          const from = parents.get(id) ?? this.shown.parentOf(id) ?? parent;
          const had = childrenOf(from);
          const at = had.indexOf(id);
          had.splice(at, 1);
          const all = childrenOf(parent);
          const after = effect.destinationIndex === 0 ? null : all[effect.destinationIndex - 1]!;
          all.splice(effect.destinationIndex, 0, id);
          parents.set(id, parent);
          return [
            { kind: "splice", parent: from, after: had[at - 1] ?? null, gone: [id], put: [] },
            { kind: "splice", parent, after, gone: [], put: [id] },
          ];
        }
        case "putXmlPart":
          return { ...effect, rootLogicalId: named(effect.rootLogicalId) };
        case "putBinary":
          return {
            ...effect,
            bytes: base64Of(
              this.#port.binaryPart(effect.descriptor.storageKey) ?? new Uint8Array(),
            ),
          };
        case "spliceText":
        case "setAttribute":
        case "setNamespaceBinding":
          return { ...effect, logicalId: named(effect.logicalId) };
        default:
          return effect;
      }
    });
    return [...first, ...rest];
  }

  // ── what the server says ─────────────────────────────────────────────────────────────────

  /** What the server answered, in its order; this window's own changes among it. */
  receive(entries: ReadonlyArray<Entry>) {
    this.flush();
    const before = this.shown;
    for (const entry of entries) {
      if (isChange(entry)) this.#take(entry);
      else if (isRefused(entry)) {
        const at = this.pending.findIndex(({ id }) => id === entry.refused);
        if (at >= 0) this.#lose(at, entry.why);
      } else if (entry.agent) this.#agents.add(entry.opened);
    }
    if (this.pending.length === 0) this.confirmed.settle();
    if (this.shown !== before || this.#drawn !== this.shown.pkg) this.#show();
  }
  #take(change: Change) {
    const { id } = change;
    if (this.pending[0]?.id === id) {
      if (this.pending.length === 1) this.confirmed = this.shown;
      else this.confirmed.apply(change);
      this.pending.shift();
      this.#after.delete(id);
      this.#last = id;
      return;
    }
    // Whatever still waits was made on another document now, and cannot go in.
    if (this.pending.length > 0) this.#lose(0, "the document changed", change);
    const { pkg } = this.confirmed;
    if (this.#last !== change.seen) return;
    this.confirmed.apply(change);
    this.shown = this.confirmed;
    this.#last = id;
    this.#remember(change, pkg);
  }
  /** What an agent did can be taken back like one's own. After anyone else nothing can. */
  #remember({ by }: Change, was: WordPackage) {
    if (this.#agents.has(by)) this.steps.did(was, this.confirmed.pkg);
    else if (by !== this.by) this.steps.clear();
  }
  /** These of its own did not go in. What was written with them is kept. */
  #lose(from: number, why: string, change?: Change) {
    const lost = this.pending.splice(from);
    for (const { id } of lost) this.#after.delete(id);
    this.#wrote = null;
    const base = new WordTree(this.confirmed);
    for (const each of this.pending) base.apply(each);
    const { pkg } = this.shown;
    this.shown = this.pending.length === 0 ? this.confirmed : base;
    if (change !== undefined) base.apply(change);
    const isKept = this.#keep(this.#written(this.shown.pkg, pkg, lost[0]!.id, base));
    this.steps.clear();
    this.#options.onBlocked?.({ why, isStale: true, isKept });
  }
  /** Whether these drafts show all of what did not go in. */
  #keep(all: ReadonlyArray<WordDraft>): boolean {
    const shown = all.filter(({ text }) => text !== "");
    this.drafts.push(...shown);
    return shown.length > 0 && shown.length === all.length;
  }
  /** All paragraphs that say something else in the second state, unless the document does, too. */
  #written(from: WordPackage, to: WordPackage, edit: string, now = this.shown): WordDraft[] {
    return changedIn(from, to).flatMap(({ was, now: is }) => {
      const content: WordElement = is ?? { ...was!, children: [] };
      const says = contentIn(content);
      const { id: paragraph } = content;
      if (says === contentIn(was) || says === contentIn(now.node(paragraph))) return [];
      const text = wordsIn(content);
      const before = was !== undefined && { was: contentIn(was) };
      return [{ edit, paragraph, text, at: text.length, content, ...before }];
    });
  }

  /** Where the changes that wait wrote, also if a later one took that back. */
  #places(): ReadonlyMap<string, ReadonlyArray<Place>> {
    const { pkg: from } = this.confirmed;
    if (this.#wrote?.from !== from) this.#wrote = { from, count: 0, places: new Map() };
    const { count, places } = this.#wrote;
    let before = count === 0 ? from : this.#after.get(this.pending[count - 1]!.id)!;
    for (const { id } of this.pending.slice(count)) {
      const after = this.#after.get(id)!;
      for (const { now } of changedIn(before, after)) {
        const was = now && this.confirmed.node(now.id);
        if (was === undefined) continue;
        const hunks = textHunks(contentIn(was), contentIn(now));
        if (hunks.length > 0)
          places.set(now!.id, hunks.reduce(withPlace, places.get(now!.id) ?? []));
      }
      before = after;
    }
    this.#wrote.count = this.pending.length;
    return places;
  }

  /** What to keep outside this window, in case it closes before the server answers. */
  left(): WordLeft {
    this.flush();
    const { pending: waiting, confirmed } = this;
    const drafts = this.drafts.map(standing);
    if (waiting.length === 0) return { waiting, drafts };
    const [from, to] = [confirmed.pkg, this.shown.pkg];
    const edit = waiting[0]!.id;
    const all = this.#written(from, to, edit, confirmed);
    const places = this.#places();
    const last = all.map((each) => ({ ...each, undone: places.get(each.paragraph) ?? [] }));
    const known = new Set(all.map(({ paragraph }) => paragraph));
    for (const [paragraph, undone] of places) {
      const content = this.shown.node(paragraph);
      if (known.has(paragraph) || content === undefined || isText(content)) continue;
      // It says what it did at first, but the server may have taken what was there between.
      const [text, was] = [wordsIn(content), contentIn(content)];
      last.push({ edit, paragraph, text, at: text.length, content, was, undone });
    }
    const isOther =
      all.length === 0 && changedIn(from, to).some(({ was, now }) => markOf(was) !== markOf(now));
    return { waiting, drafts, last, ...(isOther && { isOther }) };
  }

  /** The document as this engine names it. */
  #give(node: WordNode): WordNode {
    let given = this.#given.get(node);
    if (given === undefined) {
      const id = this.localOf(node.id);
      if (isText(node)) given = id === node.id ? node : { ...node, id };
      else {
        const children = node.children.map((child) => this.#give(child));
        const same = id === node.id && children.every((child, i) => child === node.children[i]);
        given = same ? node : { ...node, id, children };
      }
      this.#given.set(node, given);
    }
    return given;
  }
  #applied = 0;
  #named(pkg: WordPackage): WordPackage {
    const parts = new Map(pkg.parts);
    for (const [name, part] of parts) {
      const root = this.#give(part.root as unknown as WordNode);
      if (root !== (part.root as unknown)) parts.set(name, { ...part, root: root as never });
    }
    return { ...pkg, parts };
  }
  #show(more: ReadonlyArray<readonly [string, Uint8Array]> = []): boolean {
    this.#differs = false;
    const pkg = this.#named(this.shown.pkg);
    const partBytes = more.length === 0 ? pkg.partBytes : new Map([...pkg.partBytes, ...more]);
    const from = {
      // Only with this does the editor keep the cursor and the page where the person has them.
      origin: ORIGIN_IDS.mutationRemote,
      actorId: "server",
      operationId: `r${(this.#applied += 1)}`,
    } as const;
    const was = this.#drawn;
    const result = this.cursor.over(
      this.#port,
      () => this.#port.applyRemotePackage({ ...pkg, partBytes }, from),
      ({ nodeId, offset }) => {
        const to = movedTo(was, this.shown, this.#name(nodeId), offset);
        return to && { nodeId: this.localOf(to.paragraph), offset: to.offset };
      },
      ({ nodeId, offset }) => besideIn(was, this.shown, this.#name(nodeId), offset),
    );
    this.#drawn = this.shown.pkg;
    if (!result.ok) throw new Error(`The editor refused the document: ${result.reason}`);
    this.#port.flushPendingJournals();
    return result.changed;
  }
}
