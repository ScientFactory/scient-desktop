// oxlint-disable effecttsgo/global-date -- framework-free engine code.
import type { AutomationHandle, AutomationOperation } from "@docx-editor.dev/core/automation";
import { isValidXmlText, type OoxmlPackage, writeOoxmlPackage } from "@docx-editor.dev/core/store";

import { keepInlineObjects, replaceBookmarked } from "./agentReplacement.ts";
import { type AgentReview, keepPending, reviewSuggestion } from "./agentReview.ts";
import { type MergeConflict, type MergeEdit, type OfficeStep, planMerge } from "./merge.ts";
import { type Change, type Entry, isChange, wordVersion } from "./ordered/change.ts";
import type { Said } from "./ordered/line.ts";
import { WordRoom } from "./ordered/room.ts";
import type { TurnWord } from "./ordered/turns.ts";
import { undoApart } from "./ordered/undoApart.ts";
import { ServerWindow } from "./serverWindow.ts";
import { differences } from "./word/compare.ts";
import { openWord } from "./word/open.ts";
import { type Outline, outlineOf } from "./word/outline.ts";
import { attributeOf } from "./word/props.ts";
import { paragraphsIn, paragraphContent, type WordParagraph } from "./word/read.ts";
import { stylesOf } from "./word/styles.ts";
import type { WordPackage } from "./word/tree.ts";
import { EditRefused } from "./refusal.ts";

/** Who did something: `person:…`, `agent:…`, or `outside` when the file changed on disk. */
export type OfficeActor = string;

/** One answer of the document, in its order: a change, one that was refused, or a new window. */
export interface OfficeLogEntry {
  readonly actor: OfficeActor;
  readonly entry: Entry;
}

/** Everything that rebuilds an open document: the file it was opened from, then each answer. */
export interface OfficeRecord {
  readonly opening: Uint8Array;
  readonly log: ReadonlyArray<OfficeLogEntry>;
}

export interface OfficeSaved {
  readonly bytes: Uint8Array;
  /** Log entries the bytes hold. */
  readonly entries: number;
  /** The document they hold. */
  readonly pkg: WordPackage;
  /** Where the bytes, read again, are not the open document. A host must not write such bytes. */
  readonly faults: ReadonlyArray<string>;
}

/**
 * What the windows have to hear, in this order. `answers` have to be on disk before anyone hears
 * them, or anything after them. `seq`: how many there are, with these.
 */
export type OfficeNews =
  | {
      readonly kind: "answers";
      readonly entries: ReadonlyArray<OfficeLogEntry>;
      readonly seq: number;
    }
  | { readonly kind: "word"; readonly window: string; readonly word: TurnWord };

/** A change to the document; places count the letters of a paragraph's text. */
export type OfficeChange =
  | OfficeStep
  | {
      readonly op: "table";
      readonly paragraph: string;
      readonly at: "before" | "after";
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | {
      readonly op: "replyComment";
      readonly paragraph: string;
      readonly commentId: string;
      readonly text: string;
    }
  | {
      readonly op: "resolveComment";
      readonly paragraph: string;
      readonly commentId: string;
      readonly resolved: boolean;
    }
  | {
      readonly op: "format";
      readonly paragraph: string;
      readonly start: number;
      readonly end: number;
      readonly bold?: boolean | undefined;
      readonly italic?: boolean | undefined;
      readonly underline?: boolean | undefined;
    }
  | {
      readonly op: "comment";
      readonly paragraph: string;
      readonly start: number;
      readonly end: number;
      readonly comment: string;
    };

/**
 * Refuses a command whose parts are about the same words, before any of it is done. What such a
 * command means depends on which part comes first, and nobody said that.
 */
export function refuseOverlaps(
  changes: ReadonlyArray<{
    readonly op: string;
    readonly paragraph: string;
    readonly start?: number;
    readonly end?: number;
  }>,
) {
  changes.forEach((a, i) => {
    for (const b of changes.slice(i + 1)) {
      if (a.paragraph !== b.paragraph) continue;
      const two = `Two edits of this command are about`;
      if (a.op === "delete" || b.op === "delete") {
        if (a.op === "insert" || b.op === "insert") continue;
        throw new EditRefused(
          "overlap",
          `${two} paragraph ${a.paragraph}, and one of them deletes it.`,
        );
      }
      if (a.op === "style" && b.op === "style")
        throw new EditRefused("overlap", `${two} the style of paragraph ${a.paragraph}.`);
      if (a.op !== "replace" && b.op !== "replace") continue;
      if (a.start === undefined || b.start === undefined) continue;
      if (Math.max(a.start, b.start) < Math.min(a.end!, b.end!) || a.start === b.start)
        throw new EditRefused(
          "overlap",
          `${two} the same words of paragraph ${a.paragraph}. Put them in one edit, or quote less.`,
        );
    }
  });
}

export interface OfficeMerged {
  readonly applied: number;
  /** What both had done already. */
  readonly agreed: number;
  readonly conflicts: ReadonlyArray<MergeConflict>;
}

/** An agent hears after this long that it does not get its turn. */
export const COMMAND_MS = 60_000;

export const readWord = (bytes: Uint8Array): WordParagraph[] => paragraphsIn(openWord(bytes));

/** Scope to the named paragraph so a thread cannot accidentally move to another one. */
function threadHandle(
  view: ServerWindow,
  paragraph: AutomationHandle,
  id: string,
): AutomationHandle {
  const [list] = view.run([{ op: "getComments", scope: { paragraph } }]) as [
    { handles: AutomationHandle[] },
  ];
  const ids = view.run(
    list.handles.map((comment) => ({ op: "getCommentId" as const, comment })),
  ) as { text: string }[];
  const matches = list.handles.filter((_, index) => ids[index]?.text === id);
  if (matches.length !== 1)
    throw new EditRefused(
      "not-there",
      "Cannot identify the comment thread. Read the paragraph again.",
    );
  return matches[0]!;
}

/** The name of the style with this ID or name. */
function styleName(pkg: WordPackage, style: string): string {
  const { names } = stylesOf(pkg);
  const name = names.get(style) ?? [...names.values()].find((each) => each === style);
  if (name === undefined) throw new EditRefused("style", `This document has no style "${style}".`);
  return name;
}

export type { WordParagraph };

interface EditOptions {
  readonly author: string;
  readonly suggest?: boolean;
  /** For a selected range, only this paragraph's text may change, to exactly this value. */
  readonly expectedText?: { readonly paragraph: string; readonly text: string };
}

/** What can be done to the document during a turn. */
export interface OfficeEditor {
  read(): WordParagraph[];
  review(edit: AgentReview): string | null;
  /**
   * Makes every change or none, as one step that can be undone alone, by the name that comes back.
   * Null when nothing is different by it.
   */
  edit(changes: ReadonlyArray<OfficeChange>, options: EditOptions): string | null;
}

interface Job {
  readonly actor: OfficeActor;
  readonly since: number;
  /** Whoever asked for it no longer wants it. */
  readonly signal: AbortSignal | undefined;
  readonly run: (editor: OfficeEditor) => void;
  readonly fail: (cause: Error) => void;
}
/** One of the server's own windows, and what waits for its turn. */
interface Hand {
  readonly by: string;
  turn: number | null;
  readonly jobs: Job[];
  view: ServerWindow | null;
  was: ReturnType<ServerWindow["window"]["was"]> | undefined;
}

/**
 * One open Word file. One person or agent changes it at a time, each on the very document they
 * see, and this is what decides the order.
 */
export class OfficeDocument {
  readonly opening: Uint8Array;
  readonly #opened: WordPackage;
  readonly #room: WordRoom;
  readonly #log: OfficeLogEntry[] = [];
  /** The actor of each window. */
  readonly #actors = new Map<string, OfficeActor>();
  readonly #agents = new Set<string>();
  /** Agents share a Word display name. Only the thread that proposed an insertion can revise it. */
  readonly #insertions = new Map<string, OfficeActor>();
  readonly #hands = new Map<"agent" | "outside", Hand>();
  readonly #listeners = new Set<(news: OfficeNews) => void>();
  readonly #now: () => number;
  /** The document before an agent's edit, for as long as nothing else changed. */
  readonly #before = new Map<string, WordPackage>();

  constructor(
    bytes: Uint8Array,
    log: ReadonlyArray<OfficeLogEntry> = [],
    now: () => number = () => Date.now(),
  ) {
    this.opening = bytes;
    this.#now = now;
    this.#opened = openWord(bytes);
    this.#room = new WordRoom(this.#opened, [], (window, word) => this.#say(window, word), now);
    this.replay(log);
  }

  /** Takes in more of what was answered before. Returns how many changes could not go in. */
  replay(log: ReadonlyArray<OfficeLogEntry>): number {
    const lost = this.#room.replay(log.map(({ entry }) => entry));
    const taken = new Set(this.#room.log);
    for (const each of log) if (taken.has(each.entry)) this.#keep(each);
    return lost;
  }
  #keep(each: OfficeLogEntry) {
    this.#log.push(each);
    if (isChange(each.entry)) {
      if (!this.#agents.has(each.entry.by)) this.#before.clear();
      else if (!each.entry.back) {
        for (const effect of each.entry.effects)
          if (
            effect.kind === "putNode" &&
            "qname" in effect.descriptor &&
            effect.descriptor.qname.localName === "ins"
          )
            this.#insertions.set(effect.descriptor.logicalId, each.actor);
      }
    }
    if (!("opened" in each.entry)) return;
    this.#actors.set(each.entry.opened, each.actor);
    if (each.entry.agent) this.#agents.add(each.entry.opened);
  }

  /** The file it was opened from, and all that was answered since. */
  get record(): OfficeRecord {
    return { opening: this.opening, log: this.#log };
  }
  version(documentId: string) {
    return wordVersion(documentId, this.#room.lastChange);
  }
  get entries(): number {
    return this.#log.length;
  }
  /** Whether the document is the same as after this many entries. */
  isSameSince = (entries: number): boolean =>
    !this.#log.slice(entries).some(({ entry }) => isChange(entry));
  /** Whether these bytes, read, are this document. */
  holds = (bytes: Uint8Array): boolean => differences(this.pkg, openWord(bytes)).length === 0;
  get pkg(): WordPackage {
    return this.#room.tree.pkg;
  }
  read = (): WordParagraph[] => paragraphsIn(this.pkg);
  /** Everything two versions of a document can differ in. */
  outline = (): Outline => outlineOf(this.pkg);

  onNews(listener: (news: OfficeNews) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #tell(news: OfficeNews) {
    for (const listener of this.#listeners) listener(news);
  }
  #answered(actor: OfficeActor) {
    const entries = this.#room.log.slice(this.#log.length).map((entry) => ({ actor, entry }));
    if (entries.length === 0) return;
    entries.forEach((each) => this.#keep(each));
    this.#tell({ kind: "answers", entries, seq: this.#log.length });
  }
  #say(window: string, word: TurnWord) {
    const own = [...this.#hands.values()].find(({ by }) => by === window);
    if (own === undefined) this.#tell({ kind: "word", window, word });
    else if ("turn" in word) own.turn = word.turn;
  }

  // ── the windows ────────────────────────────────────────────────────────────────────────

  /** The name of a window that opens the document, the same one when it comes back. */
  open(person: string, actor: OfficeActor): string {
    for (const [window, by] of this.#actors) if (by === actor) return window;
    const window = this.#room.name(person);
    this.#answered(actor);
    return window;
  }
  /** What a window says. Its changes are answered in the news, whatever they are. */
  hear(window: string, said: Said) {
    if ("turn" in said) this.#room.turns.hear(window, said.turn);
    else {
      this.#room.submit(said.change, window);
      this.#answered(this.#actors.get(window) ?? window);
    }
    this.#work();
  }
  /** Its line broke, or it closed. */
  leave(window: string) {
    this.#room.turns.leave(window);
    this.#work();
  }
  /** When `tick` has something to do at the latest, unless something else comes first. */
  get until(): number {
    const [first] = this.#hands.get("agent")?.jobs ?? [];
    const late = first === undefined ? Number.POSITIVE_INFINITY : first.since + COMMAND_MS;
    return Math.min(this.#room.turns.until ?? Number.POSITIVE_INFINITY, late);
  }
  /** Has to run at `until`: someone who has the turn may be gone. */
  tick() {
    this.#room.turns.tick();
    const late = this.#now() - COMMAND_MS;
    const { jobs = [] } = this.#hands.get("agent") ?? {};
    while (jobs[0] !== undefined && jobs[0].since <= late)
      jobs
        .shift()!
        .fail(
          new EditRefused(
            "busy",
            "Someone has been writing in this document all the time. Nothing was changed.",
          ),
        );
    this.#work();
  }

  // ── the server's own turns ─────────────────────────────────────────────────────────────

  /**
   * Does something in a turn of its own, once whoever is writing pauses. What it is about is
   * looked up only then, in the document as it is by then.
   */
  command<A>(
    actor: OfficeActor,
    work: (editor: OfficeEditor) => A,
    signal?: AbortSignal,
  ): Promise<A> {
    return this.#queue(actor, (_, editor) => work(editor), signal);
  }
  #queue<A>(
    actor: OfficeActor,
    work: (hand: Hand, editor: OfficeEditor) => A,
    signal?: AbortSignal,
  ): Promise<A> {
    const kind = actor === "outside" ? "outside" : "agent";
    let hand = this.#hands.get(kind);
    if (hand === undefined) {
      const by = this.#room.name(kind, kind === "agent");
      hand = { by, turn: null, jobs: [], view: null, was: undefined };
      this.#hands.set(kind, hand);
      this.#answered(actor);
    }
    const own = hand;
    return new Promise((resolve, reject) => {
      const run = (editor: OfficeEditor) => resolve(work(own, editor));
      own.jobs.push({ actor, since: this.#now(), signal, run, fail: reject });
      this.#work();
    });
  }
  #work() {
    for (const hand of this.#hands.values()) {
      if (hand.turn === null && hand.jobs.length > 0)
        this.#room.turns.hear(hand.by, { ask: { patient: true } });
      while (hand.turn !== null) {
        const job = hand.jobs.shift();
        if (job !== undefined && job.signal?.aborted !== true) this.#run(hand, job);
        const { turn } = hand;
        hand.turn = null;
        this.#room.turns.hear(hand.by, { gave: turn });
        if (hand.jobs.length > 0) this.#room.turns.hear(hand.by, { ask: { patient: true } });
      }
    }
  }
  #run(hand: Hand, { actor, run, fail }: Job) {
    const editor: OfficeEditor = {
      read: this.read,
      review: (edit) =>
        this.#inWindow(hand, actor, (view) => reviewSuggestion(view, edit))?.id ?? null,
      edit: (changes, options) => this.#edit(hand, actor, changes, options),
    };
    try {
      run(editor);
    } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
    // The file is not changed outside often enough to keep a window for that.
    if (actor === "outside") this.#close(hand);
  }
  #close(hand: Hand) {
    hand.view?.destroy();
    hand.was = hand.view?.window.was() ?? hand.was;
    hand.view = null;
  }
  /** All of one edit goes in, or nothing of it. */
  #inWindow(
    hand: Hand,
    actor: OfficeActor,
    work: (view: ServerWindow) => ReadonlyArray<Change>,
  ): Change | null {
    const { log } = this.#room;
    const { by, was } = hand;
    const turn = hand.turn!;
    const before = this.pkg;
    try {
      if (hand.view === null)
        hand.view = new ServerWindow({
          by,
          file: this.opening,
          opening: this.#opened,
          log: [...log],
          turn,
          was,
        });
      else hand.view.receive(log, turn);
      const [change, more] = work(hand.view);
      if (more !== undefined)
        throw new EditRefused("would-damage", "The edit was refused, because it is not whole.");
      if (change === undefined) return null;
      const no = this.#room.submit(change, by);
      this.#answered(actor);
      if (no !== null)
        throw new EditRefused("would-damage", `The edit was refused, because ${no.why}.`);
      this.#before.set(change.id, before);
      return change;
    } catch (cause) {
      // Nobody has seen any of it, and the next window starts from the document.
      this.#close(hand);
      throw cause;
    }
  }

  #edit(
    hand: Hand,
    actor: OfficeActor,
    changes: ReadonlyArray<OfficeChange>,
    options: EditOptions,
  ): string | null {
    refuseOverlaps(changes);
    for (const change of changes) {
      if (change.op === "table") {
        if (
          !change.rows[0]?.length ||
          change.rows.some((row) => row.length !== change.rows[0]!.length)
        )
          throw new EditRefused("table", "Provide a rectangular table with at least one cell.");
        if (change.rows.some((row) => row.some((text) => !isValidXmlText(text))))
          throw new EditRefused(
            "characters",
            "A table cell has a character that a Word file cannot hold.",
          );
      }
      for (const text of "text" in change ? [change.text].flat() : [])
        if (!isValidXmlText(text))
          throw new EditRefused(
            "characters",
            "The new text has a character that a Word file cannot hold.",
          );
    }
    const { pkg } = this;
    const now = this.read();
    for (const { paragraph } of changes)
      if (now.filter(({ id }) => id === paragraph).length !== 1)
        throw new EditRefused(
          "not-there",
          `Paragraph ${paragraph} cannot be edited here. Read it again.`,
        );
    const styles = new Map(
      changes.flatMap((change) =>
        "style" in change && change.style !== undefined
          ? [[change.style, styleName(pkg, change.style)] as const]
          : [],
      ),
    );
    const paragraphs = new Map(now.map((paragraph) => [paragraph.id, paragraph]));
    // Places first and right to left, so no change moves the place of one still to come.
    const placed = changes.filter((change) => "start" in change);
    // What comes after a paragraph goes in from the last to the first, and before it is deleted.
    const beside = (at: "before" | "after") =>
      changes.filter((c) => (c.op === "insert" || c.op === "table") && c.at === at);
    const whole = [
      ...changes.filter((c) => c.op === "replyComment" || c.op === "resolveComment"),
      ...changes.filter((c) => c.op === "style"),
      ...beside("before"),
      ...beside("after").toReversed(),
    ];
    // Run each change against the same unpublished window, one operation at a time.
    const applyChange = (
      change: Exclude<OfficeChange, { readonly op: "insert" | "replyComment" | "resolveComment" }>,
      handles: ReadonlyMap<string, AutomationHandle>,
      view: ServerWindow,
      trackedBy?: string,
    ): void => {
      const paragraph = handles.get(change.paragraph);
      const read = paragraphs.get(change.paragraph);
      if (paragraph === undefined || read === undefined)
        throw new EditRefused(
          "not-there",
          `Paragraph ${change.paragraph} cannot be edited here. Read it again.`,
        );
      const { offsets, within } = read;
      // What a citation shows can only go, or be marked, with the whole citation.
      const outside = (at: number) => {
        if (within.has(at))
          throw new EditRefused(
            "citation-or-field",
            `"${read.text.slice(at, at + 20)}" in paragraph ${read.id} belongs to a citation or field, which can only be changed as a whole.`,
          );
        return at;
      };
      /** Beside the letter before it, ahead of anything deleted that follows. */
      const behind = (at: number) =>
        outside(at) === 0 ? 0 : (within.get(at - 1) ?? offsets[at - 1]! + 1);
      const span = (start: number, end: number) => ({
        start: { paragraph, offset: offsets[outside(start)]! },
        end: { paragraph, offset: end === start ? offsets[end]! : behind(end) },
      });
      switch (change.op) {
        case "table":
          view.run([
            {
              op: "insertTable",
              span: { paragraph },
              location: change.at === "after" ? "After" : "Before",
              columnCount: change.rows[0]!.length,
              rowCount: change.rows.length,
              values: change.rows,
            },
          ]);
          return;
        case "replace": {
          if (change.start === change.end) {
            if (change.text !== "")
              view.run([
                {
                  op: "insertText",
                  at: { paragraph, offset: behind(change.start) },
                  text: change.text,
                },
              ]);
            return;
          }
          const range = span(change.start, change.end);
          if (
            actor !== "outside" &&
            replaceBookmarked(
              view,
              read.nodeId,
              range,
              read.text.slice(change.start, change.end),
              change.text,
              trackedBy,
            )
          )
            return;
          view.run([{ op: "replaceSpan", span: range, text: change.text }]);
          return;
        }
        case "delete":
          view.run([{ op: "deleteParagraph", paragraph }]);
          return;
        case "style":
          view.run([
            {
              op: "setStyle",
              span: { paragraph },
              name: styles.get(change.style)!,
            },
          ]);
          return;
        case "format":
          view.run([
            {
              op: "setFont",
              span: span(change.start, change.end),
              font: {
                ...(change.bold === undefined ? {} : { bold: change.bold }),
                ...(change.italic === undefined ? {} : { italic: change.italic }),
                ...(change.underline === undefined
                  ? {}
                  : { underline: change.underline ? "Single" : "None" }),
              },
            } as AutomationOperation,
          ]);
          return;
        case "comment":
          view.run([
            {
              op: "insertComment",
              span: span(change.start, change.end),
              text: change.comment,
              author: options.author,
            } as AutomationOperation,
          ]);
          return;
      }
    };
    const usual = options.suggest ? options.author : undefined;
    const byOf = (change: OfficeChange) =>
      ("suggestedBy" in change ? change.suggestedBy : undefined) ?? usual;
    const mode = changes.some((change) => byOf(change) !== undefined) ? "suggest" : "direct";
    const own = new Set<string>();
    if (options.suggest) {
      for (const [node, by] of this.#insertions) {
        if (by !== actor) continue;
        const mark = this.#room.tree.node(node);
        if (attributeOf(mark, "author") !== options.author) continue;
        const id = attributeOf(mark, "id");
        if (id !== undefined) own.add(id);
      }
    }
    // Keep an agent's correction inside its existing insertion. A second tracked
    // replacement could move its last word outside the bookmark. Check the actor
    // as well as the visible author, even if both agents call themselves Scient.
    const trackingFor = (change: OfficeChange) => {
      const by = byOf(change);
      if (
        by === undefined ||
        actor === "outside" ||
        change.op !== "replace" ||
        change.start === change.end ||
        !change.text
      )
        return by;
      const pending = paragraphs
        .get(change.paragraph)
        ?.insertions.find(({ start, end }) => start <= change.start && change.end <= end);
      if (!pending) return by;
      if (
        this.#insertions.get(pending.nodeId) !== actor ||
        attributeOf(this.#room.tree.node(pending.nodeId), "author") !== by
      )
        throw new EditRefused(
          "pending-suggestion",
          "This is part of someone else's suggestion. Accept or reject that first, or comment on it.",
        );
      return undefined;
    };
    const made = this.#inWindow(hand, actor, (view) => {
      let handles = this.#handles(view, new Set(changes.map((change) => change.paragraph)));
      let author: string | undefined | null = null;
      const suggestAs = (by: string | undefined) => {
        if (author === by) return;
        author = by;
        view.run([
          {
            op: "setChangeTrackingMode",
            ...(by === undefined ? { mode: "Off" } : { mode: "TrackMineOnly", author: by }),
          },
        ]);
      };
      const result = view.edit(mode, () => {
        const split = new Set<string>();
        for (const change of [...placed.toSorted((a, b) => b.start - a.start), ...whole]) {
          const by = trackingFor(change);
          suggestAs(by);
          if (change.op === "insert") {
            if (change.at === "before" && change.text.length) split.add(change.paragraph);
            this.#insert(view, change, handles, styles);
          } else if (change.op === "replyComment" || change.op === "resolveComment") {
            const comment = threadHandle(view, handles.get(change.paragraph)!, change.commentId);
            view.run([
              change.op === "replyComment"
                ? { op: "replyToComment", comment, text: change.text, author: options.author }
                : { op: "setCommentResolved", comment, resolved: change.resolved },
            ]);
          } else applyChange(change, handles, view, by);
        }
        const deleted = changes.filter((c) => c.op === "delete");
        if (split.size) {
          const before = [...split];
          const moved = view.run(
            before.map((id) => ({ op: "getParagraphId" as const, paragraph: handles.get(id)! })),
          ) as { text: string }[];
          view.window.keepParagraphAnchors(before.map((id, i) => [id, moved[i]!.text]));
          // Applying the reordered package invalidates the old automation handles.
          if (deleted.length)
            handles = this.#handles(view, new Set(deleted.map((c) => c.paragraph)));
        }
        for (const change of deleted) {
          suggestAs(byOf(change));
          applyChange(change, handles, view);
        }
      });
      if (actor !== "outside") {
        keepPending(pkg, view.pkg, own);
        const replaced = new Set(placed.filter((c) => c.op === "replace").map((c) => c.paragraph));
        for (const id of replaced)
          keepInlineObjects(this.#room.tree.node(paragraphs.get(id)!.nodeId), view.window.shown);
      }
      // Verify the proposed result before the room, journal or any collaborator sees it.
      const expected = options.expectedText;
      if (expected) {
        const after = paragraphsIn(view.pkg);
        if (
          now.length !== after.length ||
          now.some(
            ({ id, text }, i) =>
              id !== after[i]!.id ||
              after[i]!.text !== (id === expected.paragraph ? expected.text : text),
          )
        )
          throw new EditRefused(
            "selection",
            "Could not replace just the selected text. Nothing was changed.",
          );
      }
      return result;
    });
    return made?.id ?? null;
  }
  /** The engine's names for the paragraphs an edit is about. */
  #handles(view: ServerWindow, ids: ReadonlySet<string>) {
    const [document] = view.run([{ op: "getDocument" }]) as [{ handle: AutomationHandle }];
    const [body] = view.run([{ op: "getBody", document: document.handle }]) as [
      { handle: AutomationHandle },
    ];
    const [list] = view.run([{ op: "getParagraphs", body: body.handle }]) as [
      { handles: ReadonlyArray<AutomationHandle> },
    ];
    const own = view.run(
      list.handles.map((paragraph) => ({ op: "getParagraphId" as const, paragraph })),
    ) as Array<{ text: string }>;
    const found = new Map<string, AutomationHandle>();
    own.forEach(({ text }, i) => ids.has(text) && found.set(text, list.handles[i]!));
    return found;
  }

  /**
   * A split can give the original words a new Word ID. The automation handle
   * follows the words, so we need no full document read between insertions.
   */
  #insert(
    view: ServerWindow,
    { paragraph, at, text, style }: OfficeStep & { op: "insert" },
    handles: ReadonlyMap<string, AutomationHandle>,
    styles: ReadonlyMap<string, string>,
  ) {
    const anchor = { paragraph: handles.get(paragraph)! };
    const name = style === undefined ? undefined : styles.get(style)!;
    const added: AutomationHandle[] = [];
    for (const each of at === "after" ? text.toReversed() : text) {
      const [placed] = view.run([{ op: "insertParagraph", anchor, where: at, text: each }]) as [
        { handle: AutomationHandle },
      ];
      if (name !== undefined) added.push(placed.handle);
    }
    if (name !== undefined)
      for (const each of added) view.run([{ op: "setStyle", span: { paragraph: each }, name }]);
  }

  /**
   * Takes back the last step, or a named edit that can safely be separated from later work.
   * Returns the changed paragraphs or what `done` makes of them, null when refused.
   */
  undo<A = WordParagraph[]>(
    actor: OfficeActor,
    signal?: AbortSignal,
    edit?: string,
    done: (before: WordPackage, changed: WordParagraph[]) => A = (_, changed) => changed as A,
  ): Promise<A | null> {
    const work = (hand: Hand) => {
      const { edits, back } = this.#lastEdits();
      const last = edits.at(-1);
      const id = edit ?? last?.id;
      if (id === undefined || back.has(id)) return null;
      const apart = id !== last?.id;
      let to: WordPackage | null;
      if (apart) {
        const at = this.#log.findIndex(
          ({ entry, actor: by }) =>
            by === actor &&
            isChange(entry) &&
            entry.id === id &&
            !entry.back &&
            this.#agents.has(entry.by),
        );
        if (at < 0) return null;
        to = undoApart(this.#opened, this.#room.log, at);
      } else {
        if (last.actor !== actor) return null;
        to = this.#before.get(id) ?? this.#documentBefore(id);
      }
      if (to === null) return null;
      const before = this.pkg;
      const texts = new Map(this.read().map((p) => [p.id, paragraphContent(p)]));
      const taken = this.#inWindow(hand, actor, (view) => {
        const changes = view.backTo(to);
        return apart ? changes.map((change) => ({ ...change, undoOf: id })) : changes;
      });
      if (taken === null) return null;
      return done(
        before,
        this.read().filter((p) => texts.get(p.id) !== paragraphContent(p)),
      );
    };
    return this.#queue(actor, work, signal);
  }
  /** What came of it when this agent took back its edit with this name; null when it never did. */
  takenBack(actor: OfficeActor, edit: string) {
    const back = this.#lastEdits().back.get(edit);
    if (back?.actor !== actor) return null;
    const [before, after] = [this.#documentBefore(back.id), this.#documentBefore(back.id, 1)];
    const texts = new Map(paragraphsIn(before).map((p) => [p.id, paragraphContent(p)]));
    const changed = paragraphsIn(after).filter((p) => texts.get(p.id) !== paragraphContent(p));
    const entries = this.#log.findIndex(({ entry }) => isChange(entry) && entry.id === back.id) + 1;
    return { before, after, changed, entries };
  }
  /** The edits of agents after the last one by anyone else, and those that were taken back. */
  #lastEdits() {
    let edits: Array<{ readonly actor: OfficeActor; readonly id: string }> = [];
    const back = new Map<string, { readonly actor: OfficeActor; readonly id: string }>();
    for (const { actor, entry } of this.#log)
      if (!isChange(entry)) continue;
      else if (!this.#agents.has(entry.by)) edits = [];
      else if (entry.back) {
        const id = entry.undoOf ?? edits.pop()?.id;
        if (id !== undefined) back.set(id, { actor, id: entry.id });
        // Older whole-document snapshots include the step we just took back.
        if (entry.undoOf !== undefined) edits = [];
      } else edits.push({ actor, id: entry.id });
    return { edits, back };
  }
  /** After a restart nothing but the list knows. `more`: with so many entries from that one on. */
  #documentBefore(id: string, more = 0): WordPackage {
    const log = this.#room.log.slice(
      0,
      this.#room.log.findIndex((entry) => isChange(entry) && entry.id === id) + more,
    );
    return new WordRoom(this.#opened, log).tree.pkg;
  }

  /** The file, read again and compared with the document it is meant to hold. */
  save(): OfficeSaved {
    const { pkg } = this;
    const bytes = writeOoxmlPackage(pkg as OoxmlPackage);
    return { bytes, pkg, entries: this.#log.length, faults: differences(pkg, openWord(bytes)) };
  }

  /**
   * Merges a version of the file someone changed elsewhere. `base` is the version they started
   * from. Mine stays where both changed the same place, and all of theirs that does not go in is
   * reported. `done` hears of it at once, before anything else is done to the document.
   */
  merge(base: Uint8Array, theirs: Uint8Array, done?: (merged: OfficeMerged) => void) {
    return this.command("outside", (editor) => {
      const merged = this.#merge(editor, base, theirs);
      done?.(merged);
      return merged;
    });
  }
  #merge(editor: OfficeEditor, base: Uint8Array, theirs: Uint8Array): OfficeMerged {
    const [was, is] = [base, theirs].map((bytes) => outlineOf(openWord(bytes))) as [
      Outline,
      Outline,
    ];
    const plan = planMerge(was, this.outline(), is);
    const conflicts: MergeConflict[] = [...plan.conflicts];
    const refused = (edit: MergeEdit, why: string) =>
      conflicts.push({
        kind: "refused",
        story: edit.story,
        paraId: edit.paraId,
        base: `${edit.step.op}: ${why}`,
        mine: edit.mine,
        theirs: edit.theirs,
      });
    const { names, usual } = stylesOf(this.pkg);
    const known = new Set(names.values());
    const groups = plan.groups.flatMap((edits) => {
      const steps: OfficeStep[] = [];
      for (const edit of edits) {
        const { step } = edit;
        if ((step.op !== "insert" && step.op !== "style") || known.has(step.style ?? usual))
          steps.push(step);
        else {
          if (step.style !== usual) refused(edit, `no style "${step.style}" here`);
          // Their new words come in even where this document does not have their style.
          if (step.op === "insert") steps.push({ ...step, style: undefined });
        }
      }
      return steps.length === 0 ? [] : [{ edits, steps }];
    });
    const all = groups.flatMap(({ steps }) => steps);
    const options = { author: "Scient" };
    if (all.length === 0) return { applied: 0, agreed: plan.agreed, conflicts };
    try {
      editor.edit(all, options);
      return { applied: all.length, agreed: plan.agreed, conflicts };
    } catch {
      // One of them cannot go in. The others can, each with what belongs to it.
    }
    const done: OfficeStep[] = [];
    for (const { edits, steps } of groups) {
      const moved = steps.map((step) => {
        if (step.op !== "replace") return step;
        const shift = done.reduce(
          (sum, other) =>
            other.op === "replace" && other.paragraph === step.paragraph && other.start < step.start
              ? sum + other.text.length - (other.end - other.start)
              : sum,
          0,
        );
        return { ...step, start: step.start + shift, end: step.end + shift };
      });
      try {
        editor.edit(moved, options);
        done.push(...steps);
      } catch (cause) {
        for (const edit of edits)
          refused(edit, cause instanceof Error ? cause.message : String(cause));
      }
    }
    return { applied: done.length, agreed: plan.agreed, conflicts };
  }

  destroy() {
    this.#listeners.clear();
    for (const hand of this.#hands.values()) {
      for (const { fail } of hand.jobs.splice(0))
        fail(new EditRefused("stale", "The file was replaced by another version. Read it again."));
      this.#close(hand);
    }
  }
}
