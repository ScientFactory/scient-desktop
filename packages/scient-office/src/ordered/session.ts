// oxlint-disable effecttsgo/global-timers, effecttsgo/crypto-random-uuid, effecttsgo/global-date -- the editor calls this class directly, outside any Effect.
import type {
  CollaborationIdentity,
  CollaborationLocalSelection,
  CollaborationParticipant,
  CollaborationRemoteSelection,
  CollaborationSelectionMove,
  EditorCollaborationSession,
} from "@docx-editor.dev/core/collaboration";
import { createCollaborationStatusTracker } from "@docx-editor.dev/core/collaboration";
import type { CollaborationDocumentPort } from "@docx-editor.dev/core/collaboration/replication";

import { isParagraph, isText, nodeIn, type WordNode, type WordPackage } from "../word/tree.ts";
import { changedIn } from "./back.ts";
import { type Change, type Entry, isChange, isRefused } from "./change.ts";
import {
  type After,
  afterTyping,
  besideSays,
  isTypedIn,
  pastStruck,
  placeAfter,
  saysIn,
  type Stretch,
  type Typing,
} from "./cursor.ts";
import {
  type Caret,
  caretAfter,
  caretOf,
  contentIn,
  draftOf,
  DraftPad,
  lookOf,
  offsetAt,
  type Typed,
  wordsIn,
  writes,
} from "./drafts.ts";
import { type Acted, type Group, type HandledEditor, Hands } from "./hands.ts";
import { rememberInputRuns, withInputRuns } from "./inputRuns.ts";
import { ParagraphDirection } from "./paragraphDirection.ts";
import { type Mode, saysOf } from "./suggestions.ts";
import { type DragSelection, textDrag } from "./textDrag.ts";
import { PAUSE_MS, Turn } from "./turn.ts";
import type { TurnAnswer, TurnWord } from "./turns.ts";
import {
  type Blocked,
  isOld,
  type Range,
  type WordDraft,
  type WordLeft,
  WordWindow,
} from "./window.ts";

interface Place {
  readonly paragraph: string;
  readonly offset: number;
}
/** Where someone is. */
export interface Whereabouts {
  readonly by: string;
  readonly name: string;
  readonly color?: string;
  readonly at?: { readonly anchor: Place; readonly head: Place; readonly kind?: "cells" };
}
/** Where this person was, and the document then. */
interface Was {
  range: Range | null;
  readonly pkg: WordPackage;
  /** The same, by the names everyone knows. */
  shown: WordPackage;
  /** It waits there, and went along with what this person changed. */
  isCarried?: true;
  /** Keys go there that were typed after others. Then this is where it was at first. */
  first?: { readonly range: Range | null; readonly shown: WordPackage };
  /** Those others changed what was selected there. */
  isLost?: true;
  /** What others had changed by then. */
  readonly news: number;
  /** Whether someone else changed a paragraph since, as it was before the first of these keys. */
  readonly isNew: Map<string, boolean>;
  /** The draft they were writing in. */
  readonly pad: DraftPad | null;
}

type Listener<T> = (value: T) => void;
const TELL_MS = 60;
/** They have to wait, and the editor says so. */
const NO = "collaboration-session-not-ready";
/**
 * All of it is in a draft, or it is done later on its own, or they are told already. There is
 * nothing to do again. Our patch of the editor knows this.
 */
const KEPT = "kept on a card" as string as typeof NO;
/** Only how something looks. */
const LOOKS = /^set(?:Run|Paragraph|List|Table)/u;

/** The paragraphs at both ends of what was selected. */
const placesIn = ({ range }: Was) =>
  range === null ? [] : [range.anchor.blockId, range.head.blockId];

/** Both ends of what was selected, the first one first. */
function inOrder(
  pkg: WordPackage,
  { anchor, head }: Range,
): readonly [Range["head"], Range["head"]] {
  if (anchor.blockId === head.blockId)
    return anchor.offset <= head.offset ? [anchor, head] : [head, anchor];
  const isBefore = [...pkg.parts.values()].some(
    ({ root }) =>
      firstOf(root as unknown as WordNode, [anchor.blockId, head.blockId]) === anchor.blockId,
  );
  return isBefore ? [anchor, head] : [head, anchor];
}
/** Which of these comes first in the document. */
function firstOf(node: WordNode, ids: ReadonlyArray<string>): string | null {
  if (isText(node)) return null;
  if (ids.includes(node.id)) return node.id;
  for (const child of node.children) {
    const found = firstOf(child, ids);
    if (found !== null) return found;
  }
  return null;
}
/** The paragraphs from one end of what was selected to the other. */
function namesIn(pkg: WordPackage, range: Range): ReadonlyArray<string> {
  const [first, last] = inOrder(pkg, range).map(({ blockId }) => blockId);
  if (first === last) return [first!];
  const names: string[] = [];
  let isIn = false;
  const look = (node: WordNode) => {
    if (isText(node)) return;
    if (isParagraph(node)) {
      isIn ||= node.id === first;
      if (isIn) names.push(node.id);
      isIn &&= node.id !== last;
    }
    node.children.forEach(look);
  };
  for (const { root } of pkg.parts.values()) look(root as unknown as WordNode);
  return names;
}
function stretchOf(pkg: WordPackage, range: Range): Stretch {
  const [first, last] = inOrder(pkg, range);
  return { names: namesIn(pkg, range), start: first.offset, end: last.offset };
}
type Position = CollaborationSelectionMove["to"]["head"];
function caretBetween(anchor: Position, head: Position): Caret {
  const [paragraph, until] = [anchor.nodeId, head.nodeId];
  if (paragraph !== until) return { paragraph, start: anchor.offset, until, end: head.offset };
  const [a, b] = [anchor.offset, head.offset];
  return { paragraph, start: Math.min(a, b), end: Math.max(a, b) };
}
const endOf = (pkg: WordPackage, paragraph: string) => {
  const node = nodeIn(pkg, paragraph);
  return node === null || isText(node) ? 0 : offsetAt(node, wordsIn(node).length);
};

/** What typing does. */
const WRITES = new Set(["insertText", "deleteText", "splitParagraph"]);
const caretAt = (point: Range["head"]) =>
  ({ type: "setSelection", range: { anchor: point, head: point } }) as { readonly type: string };

/** Connects one Eigenpal editor to the server's order, through the engine's public contract. */
export class OrderedSession implements EditorCollaborationSession {
  readonly documentId: string;
  readonly sessionId = crypto.randomUUID();
  readonly identity: CollaborationIdentity;
  readonly turn: Turn;
  readonly #options: ConstructorParameters<typeof OrderedSession>[0];
  readonly #tracker = createCollaborationStatusTracker("initializing");
  readonly #status = new Set<Parameters<EditorCollaborationSession["subscribeStatus"]>[0]>();
  readonly #participants = new Set<Listener<ReadonlyArray<CollaborationParticipant>>>();
  readonly #selections = new Set<Listener<ReadonlyArray<CollaborationRemoteSelection>>>();
  readonly #others = new Map<string, Whereabouts>();
  #at: Whereabouts["at"];
  #telling: ReturnType<typeof setTimeout> | null = null;
  #showing: ReturnType<typeof setTimeout> | null = null;
  /** Where a draft goes on, until the cursor moves or nothing was typed for a while. */
  #pad: DraftPad | null = null;
  /** The last one they stopped writing in, until they move the cursor. It goes on from there. */
  #rest: DraftPad | null = null;
  /** Where their cursor is after what they wrote last in the document. */
  #wrote: Caret | null = null;
  #ending: ReturnType<typeof setTimeout> | null = null;
  /** Where keys go that waited too long to go in. */
  #kept: { readonly was: Was; readonly pad: DraftPad } | null = null;
  /** Words of which nobody can tell any more where they were typed. */
  #loose: { readonly was: Was; readonly edit: string; readonly text: string } | null = null;
  /** The paragraphs others changed while keys waited, each with the number of the last time. */
  readonly #news = new Map<string, number>();
  #count = 0;
  /** Where something waits to be done. What this person changes in the document moves it. */
  readonly #follows = new Set<Was>();
  /** How many things without words wait, such as a new look. No card shows those. */
  #wordless = 0;
  /** The cursor goes somewhere for something that waited, and comes back. */
  #isAway = false;
  /** The cursor goes along with what they wrote. The person did not move it. */
  #isTaken = false;
  /** What the editor may do for keys that go somewhere else than where the person is. */
  #typed: { all: Typing[]; isKnown: boolean } | null = null;
  /** What the editor asked about last of what comes of one key, when that went into a draft. */
  #asked: { readonly what: string; readonly answer: typeof NO } | null = null;
  #edits = 0;
  #mode: Mode = "direct";
  /** All this session heard of, for when the editor lets go of it and takes it up again. */
  readonly #log: Entry[];
  #left: ReadonlyArray<WordLeft>;
  #hands: Hands<Was> | null = null;
  #editor: HandledEditor | null = null;
  /** What the server says while a word is being composed. */
  #later: Array<() => void> | null = null;
  #dragUntil = 0;
  #was: ReturnType<WordWindow["was"]> | undefined;
  window: WordWindow | null = null;
  /** What an older Scient kept, and this document cannot tell what it says. */
  readonly unread = new Set<WordLeft>();

  constructor(options: {
    readonly documentId: string;
    /** Its `actorId` is the name the server gave this window. */
    readonly identity: CollaborationIdentity;
    readonly opening: WordPackage;
    readonly log: ReadonlyArray<Entry>;
    /** What earlier windows of this person left. */
    readonly left?: ReadonlyArray<WordLeft>;
    readonly send: (change: Change) => void;
    /** What it says about the turn, after the changes it sent before that. */
    readonly say: (answer: TurnAnswer) => void;
    readonly tell: (whereabouts: Whereabouts) => void;
    readonly onDrafts: () => void;
    /** An edit of this person was not made. What they wrote with it is a draft now. */
    readonly onBlocked?: (why: Blocked) => void;
    /** What this person did with a command, and whether it was done. */
    readonly onAct?: ((acted: Acted) => void) | undefined;
  }) {
    this.#options = options;
    this.documentId = options.documentId;
    this.identity = options.identity;
    this.#log = [...options.log];
    this.#left = options.left ?? [];
    this.turn = new Turn({
      say: options.say,
      flush: () => this.#flush(),
      isBusy: () =>
        this.#later !== null || this.#hands?.isSlow === true || Date.now() < this.#dragUntil,
      whenFree: (run) => void (this.#later === null ? run() : this.#later.push(run)),
      onWaiting: () => options.onDrafts(),
    });
  }

  status = () => this.#tracker.status();
  statusSnapshot = () => this.#tracker.snapshot();
  subscribeStatus: EditorCollaborationSession["subscribeStatus"] = (listener) => {
    this.#status.add(listener);
    return () => this.#status.delete(listener);
  };
  #setStatus(...status: Parameters<ReturnType<typeof createCollaborationStatusTracker>["set"]>) {
    if (!this.#tracker.set(...status)) return;
    for (const listener of this.#status) listener(status[0], status[1], status[2]);
  }
  get isWaiting() {
    return this.#wordless > 0;
  }
  /** Whether anything this person did still waits for the turn, with words or without. */
  get hasUndone() {
    return this.isWaiting || this.turn.isWaiting;
  }
  /** A comment that is being written. The editor's form has it, and it is a draft if that goes. */
  unsent: WordDraft | null = null;
  write(comment: string | null) {
    const { edit = this.#edit(), paragraph = this.#at?.head.paragraph } = this.unsent ?? {};
    this.unsent = comment === null ? null : draftOf(comment, edit, paragraph);
    this.#options.onDrafts();
  }
  get attached() {
    return this.window !== null;
  }

  attach(port: CollaborationDocumentPort): () => void {
    const { opening, send } = this.#options;
    const [left, was] = [this.#left, this.#was];
    this.#hands?.beforeNews();
    this.window = new WordWindow({
      by: this.identity.actorId,
      opening,
      log: this.#log,
      left,
      ...(was && { was }),
      port,
      send,
      turn: () => this.turn.number,
      mode: () => (this.#hands?.isDeciding ? "decide" : this.#mode),
      seen: () => this.#hands?.seen ?? null,
      isBusy: () => this.#hands?.isSlow === true,
      onBlocked: (why) => {
        if (this.#hands?.isTrying) return this.#hands.refused();
        this.#hands?.blocked();
        this.#end();
        this.#options.onDrafts();
        this.#options.onBlocked?.(this.#hands?.hasWords ? { ...why, isKept: true } : why);
      },
      onOverlap: (draft) => {
        this.#goOn(draft);
        this.#options.onDrafts();
      },
    });
    for (const each of this.window.unread) this.unread.add(each);
    // From an earlier window, or from this one before the editor let go of it.
    if (this.turn.number !== null) this.window.resend();
    else if (this.window.pending.length > 0) this.turn.do({ run: () => {}, isRequest: true });
    this.#setStatus("ready");
    return () => {
      if (this.window === null) return;
      this.#left = [this.left()];
      this.#was = this.window.was();
      this.window.destroy();
      this.window = null;
      this.#rest = null;
    };
  }

  /**
   * What to keep when this is the end of it. What still waits for the turn is a draft in that. What
   * an older Scient kept is not in it before an editor has read that.
   */
  left(): WordLeft {
    // Letters the editor has not put in yet came before the keys that wait.
    this.#flush();
    this.#compose(false);
    const isLost = this.isWaiting;
    this.turn.drop();
    this.#end();
    if (this.window !== null)
      return { ...this.window.left(), ...(isLost && { isLost: true as const }) };
    return {
      waiting: this.#left.flatMap((each) => (isOld(each) ? [] : each.waiting)),
      drafts: this.#left.flatMap(({ drafts }) => drafts),
      last: this.#left.flatMap(({ last = [] }) => last),
      ...(this.#left.some(({ isOther }) => isOther) && { isOther: true as const }),
    };
  }
  /** The same while it goes on, for when it ends without a word. */
  kept(): WordLeft | undefined {
    const left = this.window?.left();
    return left && this.isWaiting ? { ...left, isLost: true } : left;
  }
  /** They do not want it any more. */
  discard(draft: WordDraft) {
    const { window } = this;
    if (window === null) return;
    // What they typed before that belongs to it.
    this.#flush();
    this.turn.setAside();
    if (this.#pad?.edit === draft.edit) this.#end();
    if (this.#rest?.edit === draft.edit) this.#rest = null;
    window.discard(draft);
    this.#options.onDrafts();
  }
  #compose(isComposing: boolean) {
    const later = this.#later;
    this.#later = isComposing ? (later ?? []) : null;
    if (!isComposing && later?.length) {
      for (const each of later) each();
      // A deferred change only reached the visible document now.
      this.#options.onDrafts();
    }
  }

  /** The editor, and the element that holds all of it. Returns how to let go of it. */
  watch(editor: HandledEditor, root: Element): () => void {
    this.#editor = editor;
    const hands = new Hands<Was>({
      editor,
      root,
      turn: this.turn,
      isOpen: () => this.window !== null,
      onDirection: () => {
        const at = this.#selected();
        if (at) this.#direction.choose(at.paragraph);
      },
      isBeside: () => this.#pad !== null || (!this.turn.isHeld && this.#isResting()),
      flush: () => this.#flush(),
      place: () => this.#place(),
      placeOf: ({ paragraphId, offset }) => {
        const point = { blockId: this.window!.nameOf(paragraphId), offset };
        return { ...this.#place(), range: { anchor: point, head: point } };
      },
      isThere: ({ range }) =>
        range === null ||
        this.window!.shown.node(range.head.blockId) !== undefined ||
        this.window!.cursor.move() !== null,
      isStill: (was, isLook) => !this.#isNews(was, placesIn(was), isLook),
      isBack: (was) =>
        was.pad === null &&
        placesIn(was).some((name) => (this.#news.get(name) ?? 0) > was.news) &&
        !this.#isNews(was, placesIn(was)),
      isSame: (was, isLook) => this.#isSame(was, isLook),
      isCarried: (was) => was.isCarried === true && this.#isSame(was),
      follow: (was, isTarget) => {
        if (isTarget) was.first ??= { range: was.range, shown: was.shown };
        this.#follows.add(was);
        return () => void this.#follows.delete(was);
      },
      own: (run, isTyped) => {
        this.#isAway = true;
        const typed = isTyped ? { all: [], isKnown: true } : null;
        this.#typed = typed;
        // It is asked about once more now, and can have another answer.
        this.#asked = null;
        try {
          return this.#moving(run, (_, name) =>
            typed?.isKnown ? afterTyping(typed.all, name) : null,
          );
        } finally {
          this.#typed = null;
          this.#isAway = false;
          this.#look(this.#selected());
        }
      },
      settle: (was) => this.#settled(was.range === null ? [] : namesIn(was.shown, was.range)),
      select: (was) => {
        // They went there, and are not in the draft any more that they wrote in before.
        if (was.first) {
          this.#end();
          this.#rest = null;
        }
        if (!was.isLost) return this.#select(was.range);
        this.#goOnBeside(was);
      },
      keep: (group, what) => this.#keep(group, what),
      onInput: () => {
        this.#asked = null;
        // A slow page can hear a key or a click before any timer.
        if (this.#pad !== null) this.#settle(this.#pad);
      },
      keepWords: (text) => {
        const paragraph = this.#at?.head.paragraph;
        this.window?.drafts.push(draftOf(text, this.#edit(), paragraph));
        this.#options.onDrafts();
      },
      says: () => (this.window === null ? new Map() : saysOf(this.window.shown.pkg)),
      onCompose: (isComposing) => this.#compose(isComposing),
      onBlocked: (why) => this.#options.onBlocked?.(why),
      onAct: this.#options.onAct,
      onWait: (by) => {
        this.#wordless += by;
        this.#options.onDrafts();
      },
    });
    this.#hands = hands;
    return () => {
      hands.destroy();
      if (this.#hands === hands) this.#hands = null;
      if (this.#editor === editor) this.#editor = null;
    };
  }
  #flush() {
    this.#editor?.surface?.flushPendingInput();
    this.window?.flush();
  }

  // ── where the person is ─────────────────────────────────────────────────────────────────

  /** By the names everyone knows. */
  #place(): Was {
    const window = this.window!;
    const at = this.#editor?.getSelectionRange() ?? null;
    const point = ({ blockId, offset }: Range["head"]) => ({
      blockId: window.nameOf(blockId),
      offset,
    });
    const range = at && { ...at, anchor: point(at.anchor), head: point(at.head) };
    const { pkg: shown } = window.shown;
    const pad = this.#pad ?? this.#resting();
    return {
      range,
      pkg: window.copy(),
      shown,
      news: this.#count,
      isNew: new Map(),
      pad,
    };
  }
  /** Whether someone else changed one of these paragraphs since. */
  #isNews(was: Was, paragraphs: ReadonlyArray<string>, isLook = false) {
    if (was.isLost) return true;
    const { news, shown, isNew } = was;
    const compare = (name: string) => {
      if ((this.#news.get(name) ?? 0) <= news) return false;
      return !this.#isSameIn(shown, name, isLook);
    };
    return paragraphs.some((name) => {
      if (isLook) return compare(name);
      // Their own letters are no news to the next ones.
      const known = isNew.get(name) ?? compare(name);
      isNew.set(name, known);
      return known;
    });
  }
  /** Whether these cannot go in, as the person did not see what is there now. */
  #isUnseen({ place, isMoved }: Group<Was>, ops: Parameters<typeof writes>[0]) {
    const names = this.#namesOf(ops);
    const isLook = ops.every(({ op }) => LOOKS.test(op));
    return this.#isNews(place, isMoved ? names : [...names, ...placesIn(place)], isLook);
  }
  #namesOf = (ops: Parameters<typeof writes>[0]) =>
    ops.flatMap((op) => ("paragraphId" in op ? [this.window!.nameOf(op.paragraphId)] : []));
  /** Whether a paragraph says what it said then and, with `isLook`, looks like it too. */
  #isSameIn(shown: WordPackage, name: string, isLook: boolean) {
    const [was, is] = [nodeIn(shown, name) ?? undefined, this.window!.shown.node(name)];
    if (was === is) return true;
    return contentIn(was) === contentIn(is) && (!isLook || lookOf(was) === lookOf(is));
  }
  /** Whether all that was selected is as it was, with nothing new in between. */
  #isSame({ range, shown }: Was, isLook = false) {
    if (range === null) return true;
    const [was, is] = [shown, this.window!.shown.pkg].map((pkg) => namesIn(pkg, range));
    return was!.join() === is!.join() && was!.every((name) => this.#isSameIn(shown, name, isLook));
  }
  /**
   * Changes something for this person. What waits, and was still as they saw it, goes along.
   * `after`: where a place in this paragraph is after that.
   */
  #moving<T>(run: () => T, after?: (done: T, paragraph: string) => After | null): T {
    const waits = [...this.#follows].filter((was) => this.#isSame(was, true));
    const done = run();
    const { window } = this;
    if (window === null) return done;
    for (const was of waits) {
      const { range, shown } = was;
      // It can be done by now.
      if (range === null || !this.#follows.has(was)) continue;
      const isWide = JSON.stringify(range.anchor) !== JSON.stringify(range.head);
      const [first] = inOrder(shown, range);
      const move = (point: Range["head"]) => {
        const to = after?.(done, point.blockId) ?? null;
        const isStart = isWide && point === first;
        const offset = placeAfter(shown, window.shown, point, isStart, to, !isWide);
        return offset === null ? null : { ...point, offset };
      };
      const [anchor, head] = [move(range.anchor), move(range.head)];
      const isIt = (now: Range) => {
        if (!was.first) return true;
        const [had, has] = [stretchOf(shown, range), stretchOf(window.shown.pkg, now)];
        // A cursor stays at the letter it stood at, on one side of it or the other.
        if (!isWide)
          return [-1, 1].some(
            (by) => besideSays(shown, had, by) === besideSays(window.shown.pkg, has, by),
          );
        const isTouched = this.#typed?.isKnown === true && isTypedIn(this.#typed.all, had);
        return !isTouched && saysIn(shown, had) === saysIn(window.shown.pkg, has);
      };
      if (anchor === null || head === null || !isIt({ ...range, anchor, head })) {
        // Nobody can tell where it is now, so it is not done.
        if (was.first) Object.assign(was, was.first, { isLost: true });
        continue;
      }
      was.range = { ...range, anchor, head };
      was.shown = window.shown.pkg;
      was.isCarried = true;
    }
    return done;
  }
  /** What waits in these paragraphs goes in now. False when some of it cannot yet. */
  #settled(names: ReadonlyArray<string>): boolean {
    const window = this.window!;
    const waiting = () =>
      window.drafts.filter(({ paragraph, waits }) => waits && names.includes(paragraph));
    // The first time, letters they typed since can become one more.
    for (let i = 0; i < 2 && waiting().length > 0; i += 1) {
      if (waiting().some(({ edit }) => edit === this.#pad?.edit)) this.#end();
      this.#suggest(window);
    }
    return waiting().length === 0;
  }
  #select(range: Range | null) {
    if (range === null) return;
    const point = ({ blockId, offset }: Range["head"]) => ({
      blockId: this.window!.localOf(blockId),
      offset,
    });
    const here = { ...range, anchor: point(range.anchor), head: point(range.head) };
    this.#editor?.exec({ type: "setSelection", range: here } as { readonly type: string });
  }
  /** The paragraph as they saw it when they pressed the first of these keys, to write on in. */
  #padOf(was: Was): DraftPad | null {
    if (was.pad !== null) return was.pad;
    if (was.range === null) return null;
    if (this.#kept?.was !== was) {
      const [first, last] = inOrder(was.shown, was.range);
      const paragraph = this.window!.localOf(first.blockId);
      const isOne = first.blockId === last.blockId;
      const end = isOne ? last.offset : endOf(was.pkg, paragraph);
      const caret = { paragraph, start: first.offset, end: Math.max(first.offset, end) };
      this.#kept = { was, pad: new DraftPad(this.#edit(), was.pkg, null, caret) };
    }
    return this.#kept.pad;
  }
  /** What they selected is not there any more, so what they write next goes beside it. */
  #goOnBeside(was: Was) {
    const pad = this.#padOf(was);
    if (pad === null) return;
    const at = this.#place().range;
    if (at !== null && JSON.stringify(at.anchor) === JSON.stringify(at.head)) {
      const offset = pastStruck(this.window!.shown.pkg, at.head.blockId, at.head.offset);
      const point = { ...at.head, offset };
      this.#isTaken = true;
      if (offset !== at.head.offset) this.#select({ ...at, anchor: point, head: point });
      this.#isTaken = false;
    }
    pad.goOnFrom(this.#selected());
    this.#open(pad);
  }
  /** What was typed where nothing is any more, or before the editor closes. */
  #keep({ place: was, isMoved }: Group<Was>, what: Typed) {
    const pad = isMoved ? null : this.#padOf(was);
    const written = pad?.put(what) ?? null;
    if (pad !== null && written !== null) {
      this.#draft(pad, written);
      return pad.goOnFrom(this.#selected());
    }
    if ("key" in what) return;
    const known = this.#loose?.was === was ? this.#loose : { edit: this.#edit(), text: "" };
    const [{ edit }, text] = [known, known.text + what.text];
    this.#loose = { was, edit, text };
    const window = this.window!;
    window.drafts = [
      ...window.drafts.filter((each) => each.edit !== edit),
      draftOf(text, edit, was.range?.head.blockId),
    ];
    this.#options.onDrafts();
  }

  // ── what is typed beside the paragraph ──────────────────────────────────────────────────

  readonly #direction = new ParagraphDirection();

  /** A click inside a selection does not ask for a turn. Crossing the drag
   * threshold does. Bound the hold even if the window misses pointerup. */
  scientTextDrag(pkg: WordPackage, selection: DragSelection) {
    return {
      begin: () => {
        this.#dragUntil = Date.now() + 10_000;
        this.turn.do({ run: () => {}, isRequest: true });
      },
      end: () => {
        // Count the release as activity too, so an immediate Undo stays with
        // the person who just finished a long drag.
        if (this.#dragUntil && this.turn.isMine) this.turn.touch();
        this.#dragUntil = 0;
      },
      problem: textDrag(this.turn, pkg, selection),
      // Publish the grouped move before the final selection refreshes Undo.
      finish: this.flushPendingJournals,
    };
  }

  // The engine calls these after the turn check and after a successful commit respectively.
  // Replayed keys and committed composition follow the same path as immediate typing.
  scientDirectedTyping(
    ops: Parameters<typeof writes>[0],
    scope: Parameters<EditorCollaborationSession["gateOperations"]>[1],
    pkg: WordPackage,
  ) {
    return withInputRuns(this.#direction.prepare(ops, scope, pkg), scope, pkg);
  }
  scientTyped(ops: Parameters<typeof writes>[0], pkg: WordPackage) {
    this.#direction.committed(ops, pkg);
    rememberInputRuns(ops, pkg);
  }

  /** The editor asks before each edit. */
  gateOperations: EditorCollaborationSession["gateOperations"] = (ops, scope) => {
    const { window } = this;
    const hands = this.#hands;
    if (window === null || this.status() !== "ready") return NO;
    if (hands?.isPeeking) return null;
    // It is done later.
    if (hands?.isTrying) {
      hands.refused();
      return KEPT;
    }
    // Review and headers do not say what they do. Some of that nobody asked for.
    if (ops.length === 0 && this.turn.number === null)
      return hands?.waits(false) === true ? KEPT : NO;
    // It can ask twice about one key. The same key once more is another one.
    const asked = writes(ops);
    if (ops.length > 0 && asked === this.#asked?.what) return this.#asked.answer;
    const isLook = ops.length > 0 && ops.every(({ op }) => LOOKS.test(op));
    if (isLook && !this.#mayLook(ops)) return this.#answer(asked, hands?.waits() === true);
    if (this.#pad === null && ops.some(({ op }) => WRITES.has(op))) this.#pad = this.#resting();
    const isWritten = ops.length > 0 && !isLook;
    const goesOn = isWritten ? (this.#pad?.write(ops, scope) ?? null) : null;
    if (goesOn !== null) this.#draft(this.#pad!, goesOn);
    else {
      // The editor also asks for nothing at all, such as after each key beside a comment.
      if (isWritten) this.#end();
      const since = hands?.since ?? null;
      const isUnseen = since !== null && this.#isUnseen(since, ops);
      if (this.turn.number !== null && !isUnseen && !hands?.isAside) {
        if (!isLook) this.#typed?.all.push(...this.#typing(ops));
        this.#mode = ops.some((op) => "revision" in op && op.revision) ? "suggest" : "direct";
        window.willWrite(ops);
        this.#wrote = caretAfter(ops);
        // For what comes of this. The engine does other things without asking.
        queueMicrotask(() => (this.#mode = "direct"));
        return null;
      }
      if (isLook) {
        this.#options.onBlocked?.({ why: "the document changed", isStale: true });
        return this.#answer(asked, true);
      }
      // Letters are never lost, whatever way they came.
      if (!isUnseen && !hands?.isAside && ops.every(({ op }) => op !== "insertText")) {
        return hands?.refused() === true ? KEPT : NO;
      }
      const [selected, first] = [this.#selected(), caretOf(ops)];
      const isThere =
        first === null || [selected?.paragraph, selected?.until].includes(first.paragraph);
      // What a command or a drag writes can be elsewhere.
      const caret = isThere ? selected : first;
      if (isUnseen) this.#writeSince(since, ops, scope, caret);
      else {
        const pad = new DraftPad(this.#edit(), window.copy(), caret);
        const paragraph = (first ?? caret)?.paragraph;
        if (paragraph !== undefined) window.willWait(pad.edit, paragraph, since?.place.shown);
        this.#draft(pad, pad.write(ops, scope) ?? []);
      }
    }
    return this.#answer(asked, this.#pad?.isIn === true);
  };
  #typing = (ops: Parameters<typeof writes>[0]): Typing[] =>
    ops.flatMap((op): Typing[] => {
      if (op.op !== "insertText" && op.op !== "deleteText") {
        if (this.#typed !== null) this.#typed.isKnown = false;
        return [];
      }
      const isStruck = op.op === "deleteText" && op.revision !== undefined;
      const [isIn, start] = op.op === "insertText" ? [true, op.offset] : [false, op.start];
      const end = op.op === "insertText" ? start + op.text.length : op.end;
      return [{ paragraph: this.window!.nameOf(op.paragraphId), start, end, isIn, isStruck }];
    });
  #answer(what: string, isKept: boolean) {
    const asked = { what, answer: isKept ? KEPT : NO };
    this.#asked = asked;
    queueMicrotask(() => (this.#asked = null));
    return asked.answer;
  }
  /** How something looks is no words, so it is never a draft. It goes behind those that wait. */
  #mayLook(ops: Parameters<typeof writes>[0]) {
    const names = this.#namesOf(ops);
    return (
      this.turn.number !== null &&
      !this.#hands?.isAside &&
      !this.window!.drafts.some(({ paragraph, waits }) => waits && names.includes(paragraph))
    );
  }
  /** Someone else changed the paragraph since: it goes beside it, as they saw it. */
  #writeSince(
    { place: was, isMoved }: Group<Was>,
    ops: Parameters<typeof writes>[0],
    scope: Parameters<DraftPad["write"]>[1],
    page: Caret | null,
  ) {
    const own = page?.until === undefined ? page : caretOf(ops);
    const pad =
      (isMoved ? null : this.#padOf(was)) ??
      new DraftPad(this.#edit(), was.pkg, null, own ?? undefined);
    pad.goOnFrom(page);
    this.#draft(pad, pad.write(ops, scope, page) ?? pad.putLetters(ops) ?? []);
  }
  /**
   * The draft they wrote in last, if it is still there and they did not move the cursor since.
   * Whether it can go into the document is another question.
   */
  #resting(): DraftPad | null {
    const [pad, selected] = [this.#rest, this.#selected()];
    if (pad === null || selected === null || !pad.isAt(selected)) return null;
    // They went to something that is not there any more, and wrote nothing yet.
    if (pad.written.size === 0) return pad;
    return this.window!.drafts.some(({ edit }) => edit === pad.edit) ? pad : null;
  }
  /** They are at a draft that only they see and that goes nowhere, so it needs no turn. */
  #isResting() {
    const edit = this.#resting()?.edit;
    if (edit === undefined) return false;
    return this.window!.drafts.every((each) => each.edit !== edit || !(each.waits || each.over));
  }
  /** They stopped writing in a draft. */
  #end() {
    const pad = this.#pad;
    this.#rest = pad ?? this.#rest;
    if (this.#ending !== null) clearTimeout(this.#ending);
    this.#pad = null;
    // The editor can be in the middle of an edit of its own.
    if (pad !== null) queueMicrotask(() => this.#say());
  }
  /** What waits goes in at the next pause, as a suggestion or as a comment on someone else's. */
  #say() {
    if (this.window?.drafts.some(({ over, waits }) => over || waits) !== true) return;
    this.turn.do({
      patient: true,
      // The drafts say what is left.
      isRequest: true,
      run: () => {
        const { window } = this;
        const done = window?.drafts.filter(({ edit, over }) => over && edit !== this.#pad?.edit);
        for (const draft of done ?? [])
          if (this.#moving(() => window!.comment(draft))) this.#options.onDrafts();
        if (window !== null) this.#suggest(window);
      },
    });
  }
  #suggest(window: WordWindow) {
    const waiting = window.drafts.filter(({ waits }) => waits);
    const date = `${new Date().toISOString().slice(0, 19)}Z`;
    for (const place of new Set(waiting.map(({ paragraph }) => paragraph))) {
      const edits = waiting.flatMap(({ paragraph, edit }) => (paragraph === place ? [edit] : []));
      // They are still writing beside it.
      if (this.#pad !== null && edits.includes(this.#pad.edit)) continue;
      // What they typed there since is about what they saw, so it is a draft too.
      const isAbout = (was: Was) =>
        !edits.includes(was.pad?.edit ?? "") && placesIn(was).includes(place);
      if (this.#hands?.holds(isAbout)) {
        this.turn.setAside();
        if (this.#pad !== null) continue;
      }
      const isHere = this.#rest?.edit === edits.at(-1) && this.#resting() !== null;
      // They have not seen it as a suggestion yet, so nothing they decide now is about that.
      this.#hands?.beforeNews();
      const at = this.#place();
      at.first = { range: at.range, shown: at.shown };
      if (at.pad === null) this.#follows.add(at);
      const made = this.#moving(
        () => window.suggest(edits, { author: this.identity.name, date }),
        (done) => done && { paragraph: place, by: done.by, to: done.after },
      );
      this.#follows.delete(at);
      if (at.isLost) this.#goOnBeside(at);
      // Their cursor stood before all they wrote.
      this.#isTaken = true;
      if (made !== null && isHere) this.#editor?.exec(caretAt(made.end));
      // The page can have it beside other letters than they put it.
      else if (at.isCarried && JSON.stringify(at.range) !== JSON.stringify(this.#place().range))
        this.#select(at.range);
      this.#isTaken = false;
      this.#options.onDrafts();
    }
  }
  /** They go on in a draft that has their letters. */
  #goOn(draft: WordDraft) {
    const window = this.window!;
    const [pkg, paragraph] = [window.copy(draft), window.localOf(draft.paragraph)];
    const wrote = this.#wrote?.paragraph === paragraph ? this.#wrote : null;
    const from = wrote ? { pkg, caret: wrote } : { pkg, paragraph, at: draft.at };
    const pad = new DraftPad(draft.edit, window.copy(), null, from);
    this.#open(pad);
    // The editor is in the middle of that edit, and says after it where the cursor is.
    setTimeout(() => this.#settle(pad), 0);
  }
  /**
   * They go on where their cursor was in what they had, if that is a draft now. `was` is the document
   * then.
   */
  #goOnAt(at: Whereabouts["at"], drafts: ReadonlyArray<WordDraft>, was: WordPackage) {
    if (at === undefined || at.kind === "cells") return;
    const window = this.window!;
    const point = ({ paragraph: blockId, offset }: Place) => ({ blockId, offset });
    const [first, last] = inOrder(was, { anchor: point(at.anchor), head: point(at.head) });
    const draft = drafts.find(({ paragraph }) => paragraph === first.blockId);
    if (draft === undefined) return;
    const [shown, paragraph] = [window.copy(), window.localOf(draft.paragraph)];
    // When the paragraph is gone, it is still in the document they had. All of it is theirs then.
    const isGone = window.shown.node(draft.paragraph) === undefined;
    const pkg = window.copy(draft, isGone ? was : undefined);
    const blank = { ...draft, content: { ...draft.content, children: [] } };
    const opening = isGone ? window.copy(blank, was) : shown;
    const end = first.blockId === last.blockId ? last.offset : endOf(pkg, paragraph);
    const caret = { paragraph, start: first.offset, end: Math.max(first.offset, end) };
    this.#open(new DraftPad(draft.edit, opening, this.#carried(), { pkg, caret, shown }));
  }
  #open(pad: DraftPad) {
    if (this.#ending !== null) clearTimeout(this.#ending);
    this.#pad = pad;
    this.#ending = setTimeout(() => {
      this.#settle(pad);
      this.#end();
    }, PAUSE_MS);
  }
  /** From here on it ends when they go somewhere else. */
  #settle(pad: DraftPad) {
    const selected = this.window === null ? null : this.#carried();
    if (selected !== null) pad.rest(selected);
  }
  #edit = () => `${this.identity.actorId}/${(this.#edits += 1)}`;
  #draft(pad: DraftPad, paragraphs: Parameters<WordWindow["draft"]>[1]) {
    this.#open(pad);
    this.window!.draft(pad, paragraphs);
    this.#options.onDrafts();
  }
  /** What is selected in the page once it has followed the document. */
  #carried(): Caret | null {
    const to = this.window!.cursor.move()?.to;
    if (to === undefined) return this.#selected();
    return caretBetween(to.anchor, to.head);
  }
  /** What is selected in the page. */
  #selected(): Caret | null {
    const at = this.#at;
    if (at === undefined || this.window === null) return null;
    const local = ({ paragraph, offset }: Place) => ({
      nodeId: this.window!.localOf(paragraph),
      offset,
    });
    return caretBetween(local(at.anchor), local(at.head));
  }

  // ── what the server says ────────────────────────────────────────────────────────────────

  /** What the server answered, in its order. */
  receive(entries: ReadonlyArray<Entry>) {
    if (this.#later !== null) return void this.#later.push(() => this.receive(entries));
    this.#log.push(...entries);
    const { window } = this;
    if (window === null) return;
    const [had, at] = [new Set(window.drafts), this.#at];
    const { pkg: before } = window.shown;
    const { actorId } = this.identity;
    // Without their own letters, what those had taken the place of is there again.
    const isNews = (entry: Entry) => (isChange(entry) ? entry.by !== actorId : isRefused(entry));
    if (entries.some(isNews)) this.#hands?.beforeNews();
    window.receive(entries);
    if (this.turn.isHeld) {
      this.#count += 1;
      for (const { was, now } of changedIn(before, window.shown.pkg))
        this.#news.set((now ?? was!).id, this.#count);
    }
    const fresh = window.drafts.filter((draft) => !had.has(draft));
    if (fresh.length > 0) {
      this.#goOnAt(at, fresh, before);
      this.#options.onDrafts();
    }
    this.#tellSelections();
  }
  /** What the server says about the turn, after the answers before it. */
  hearTurn(word: TurnWord) {
    if (this.#later !== null && !("give" in word && this.turn.number !== null)) {
      // The word that is being composed goes first. Whoever waits hears that.
      if ("give" in word) this.#options.say({ busy: true });
      return void this.#later.push(() => this.hearTurn(word));
    }
    this.turn.hear(word, () => this.window?.resend());
  }
  /** The line broke. */
  lost = () => this.turn.lost();
  /** It is there again, and what was missed has come. */
  back() {
    this.#flush();
    this.turn.back((this.window?.pending.length ?? 0) > 0);
  }

  flushPendingJournals = () => this.window?.flush();
  canUndo = () => this.window?.steps.can("undo") ?? false;
  canRedo = () => this.window?.steps.can("redo") ?? false;
  undo = () => this.#step("undo");
  redo = () => this.#step("redo");
  #step(way: "undo" | "redo"): boolean {
    const [{ window, turn }, hands] = [this, this.#hands];
    if (window === null || !window.steps.can(way)) return false;
    if (turn.number !== null)
      return hands === null ? window.step(way) : hands.steps(() => window.step(way));
    if (hands === null) turn.do({ run: () => void this.window?.step(way) });
    else hands.refused();
    return false;
  }

  // ── who is where ───────────────────────────────────────────────────────────────────────

  setLocalSelection(selection: CollaborationLocalSelection | null) {
    // They are still where they began the word, and get back there.
    if (this.#hands?.isAhead) return;
    const place = ({ paragraphId, offset }: CollaborationLocalSelection["anchor"]) => {
      const paragraph = this.window?.nameOfParagraph(paragraphId);
      return paragraph === undefined ? null : { paragraph, offset };
    };
    const anchor = selection && place(selection.anchor);
    const head = selection && place(selection.head);
    const kind = selection?.kind;
    const had = JSON.stringify(this.#at);
    this.#at = anchor && head ? { anchor, head, ...(kind && { kind }) } : undefined;
    const cursor = this.window?.cursor;
    const here = ({ paragraph, offset }: Place) => ({
      nodeId: this.window!.localOf(paragraph),
      offset,
    });
    const now = anchor && head ? { anchor: here(anchor), head: here(head) } : null;
    // The document moved it along with the letters around it, not the person.
    const isCarried = now !== null && cursor?.isCarriedTo(now) === true;
    cursor?.seen(now);
    if (!isCarried && !this.#isAway && !this.#isTaken && JSON.stringify(this.#at) !== had)
      this.#hands?.went();
    const selected = this.#selected();
    if (isCarried && selected !== null)
      for (const pad of [this.#pad, this.#rest]) pad?.follow(selected);
    if (!this.#isAway) this.#look(selected);
    this.#telling ??= setTimeout(() => {
      this.#telling = null;
      // What was typed there goes first.
      this.flushPendingJournals();
      this.tell();
    }, TELL_MS);
  }
  /** Whether they are still where a draft goes on. */
  #look(selected: Caret | null) {
    if (this.#pad !== null && (selected === null || !this.#pad.isAt(selected))) this.#end();
    if (selected === null || this.#rest?.isAt(selected) === false) this.#rest = null;
  }
  remoteSelectionMove = () => this.window?.cursor.move() ?? null;
  tell = () => {
    const { actorId: by, name, color } = this.identity;
    this.#options.tell({ by, name, ...(color && { color }), ...(this.#at && { at: this.#at }) });
  };

  /** Where someone is now; null when they left. */
  hear(by: string, whereabouts: Whereabouts | null) {
    if (by === this.identity.actorId) return;
    const known = this.#others.has(by);
    if (whereabouts === null) this.#others.delete(by);
    else this.#others.set(by, whereabouts);
    if (known !== (whereabouts !== null)) {
      const participants = this.participants();
      for (const listener of this.#participants) listener(participants);
    }
    this.#tellSelections();
  }
  /** Tells once the page is laid out; asking earlier would lay it out one more time. */
  #tellSelections() {
    this.#showing ??= setTimeout(() => {
      this.#showing = null;
      const selections = this.remoteSelections();
      for (const listener of this.#selections) listener(selections);
    }, 30);
  }
  participants = (): ReadonlyArray<CollaborationParticipant> => [
    { ...this.identity, isLocal: true },
    ...[...this.#others.values()].map(({ by, name, color }) => ({
      actorId: by,
      name,
      ...(color && { color }),
      isLocal: false,
    })),
  ];
  subscribeParticipants: EditorCollaborationSession["subscribeParticipants"] = (listener) => {
    this.#participants.add(listener);
    return () => this.#participants.delete(listener);
  };
  remoteSelections = (): ReadonlyArray<CollaborationRemoteSelection> =>
    [...this.#others.values()].flatMap(({ by, name, color, at }) => {
      const address = ({ paragraph, offset }: Place) => this.window?.placeOf(paragraph, offset);
      const anchor = at && address(at.anchor);
      const head = at && address(at.head);
      if (!anchor || !head) return [];
      const kind = at.kind;
      return [{ actorId: by, name, ...(color && { color }), anchor, head, ...(kind && { kind }) }];
    });
  subscribeRemoteSelections: EditorCollaborationSession["subscribeRemoteSelections"] = (
    listener,
  ) => {
    this.#selections.add(listener);
    return () => this.#selections.delete(listener);
  };

  destroy() {
    this.#end();
    this.turn.destroy();
    for (const timer of [this.#telling, this.#showing]) if (timer !== null) clearTimeout(timer);
    this.window?.destroy();
    this.window = null;
    this.#setStatus("destroyed");
    for (const listeners of [this.#status, this.#participants, this.#selections]) listeners.clear();
  }
}
