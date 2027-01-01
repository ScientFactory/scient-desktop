// oxlint-disable effecttsgo/global-timers -- runs in the page, outside any Effect.
import type { EditorModule } from "@docx-editor.dev/core/contracts/modules";

import { type Entry, isChange, wordVersion } from "../ordered/change.ts";
import type { WordDraft } from "../ordered/drafts.ts";
import type { Acted, HandledEditor } from "../ordered/hands.ts";
import { type Said, WordLine } from "../ordered/line.ts";
import { OrderedSession, type Whereabouts } from "../ordered/session.ts";
import { WordTree } from "../ordered/tree.ts";
import type { TurnWord } from "../ordered/turns.ts";
import { type Blocked, carried, isOld, type WordLeft } from "../ordered/window.ts";
import { openWord } from "./open.ts";
import { wordReview } from "./review.ts";

/** What the server says to one editor. */
export type WordEvent =
  | {
      readonly _tag: "opened";
      readonly documentId: string;
      readonly file?: string | undefined;
      readonly author: string;
      readonly window: string;
      readonly entries: ReadonlyArray<string>;
      readonly seq: number;
    }
  | { readonly _tag: "answers"; readonly entries: ReadonlyArray<string>; readonly seq: number }
  | { readonly _tag: "turn"; readonly word: string }
  | { readonly _tag: "presence"; readonly window: string; readonly at: string | null }
  | { readonly _tag: "status"; readonly status: WordStatus };
export interface WordStatus {
  readonly saved: boolean;
  readonly saveProblem?: string | undefined;
  /** The kind of `saveProblem`, and how long the last write took: for usage reports. */
  readonly problem?: string | undefined;
  readonly saveMs?: number | undefined;
  readonly recoveryWarning?: boolean;
  readonly notAdded: number;
}
interface Point {
  readonly paragraph: string;
  readonly offset: number;
}
export interface WordPanel {
  readonly threadId: string;
  readonly visible: boolean;
  readonly waitingDrafts: number;
  readonly pending: boolean;
  readonly selection?: {
    readonly version: string;
    readonly text: string;
    readonly model?: readonly [number, number];
    readonly from: Point;
    readonly to: Point;
  };
}
export interface WordSending {
  readonly panel?: WordPanel | null;
  readonly documentId: string;
  readonly said?: ReadonlyArray<string>;
  readonly at?: string;
  /** Without waiting for a pause. */
  readonly save?: true;
}

/** What one window keeps for the time after it, should it close before all of it is in. */
export interface WordKept {
  readonly documentId: string;
  readonly left: WordLeft;
}
/** Where windows leave that. */
export interface WordShelf {
  /** This window is open, and nobody else takes what it keeps until it is let go. */
  hold(window: string): () => void;
  /** False when there is no room. What was there for this window before is there still. */
  keep(window: string, kept: WordKept | null): boolean;
  /** What closed windows left. It stays there until `keep` takes it away. */
  left(): Promise<ReadonlyArray<LeftWord>>;
}
interface LeftWord extends HeldWord {
  readonly kept: WordKept;
}
/** The place of another window, which nobody else takes until it is let go. */
interface HeldWord {
  readonly window: string;
  readonly letGo: () => void;
  /** An older Scient kept this there, and no editor has read it yet. Then it stays. */
  readonly old?: WordKept;
}

export interface OpenedWord {
  readonly documentId: string;
  readonly file: Uint8Array;
  readonly author: string;
  readonly session: OrderedSession;
  /** What the editor needs to work on this document. */
  readonly modules: ReadonlyArray<EditorModule>;
}
/** What there is to show. */
export interface WordView {
  /** The content applied in this window, independently of its delivery cursor. */
  readonly version: string | null;
  readonly opened: OpenedWord | null;
  readonly status: WordStatus | null;
  readonly drafts: ReadonlyArray<WordDraft>;
  /** Something is on its way that the server has not taken yet, or waits for the turn. */
  readonly isWaiting: boolean;
  /** Whether what is not in the document yet would still be there after a crash. */
  readonly isKept: boolean;
  /** The last thing they did was not done, and nothing on the page shows that. */
  readonly refused: "stale" | "other" | null;
  /** An older Scient kept an edit that cannot be shown here. It stays in storage. */
  readonly hasUnread: boolean;
  readonly problem: string | null;
  /** The kind of `problem`, where that is known. */
  readonly problemCode?: string | undefined;
}

export interface WordClientOptions {
  readonly color: string;
  readonly shelf: WordShelf;
  /** False when it did not arrive. */
  readonly send: (sending: WordSending) => Promise<boolean>;
  /** Connects again, with `had`. */
  readonly again: () => void;
  /** An edit was not made. What they wrote with it is a draft. */
  readonly onBlocked?: (why: Blocked) => void;
  /** They gave a command. */
  readonly onAct?: (acted: Acted) => void;
  /** Something they did is in the document that shows. */
  readonly onEdit?: () => void;
}

const bytesOf = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const parse = (entries: ReadonlyArray<string>) => entries.map((each) => JSON.parse(each) as Entry);
const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
/** With the comment that was being written, which no document has. */
const withUnsent = ({ unsent }: OrderedSession, left: WordLeft): WordLeft =>
  unsent === null ? left : { ...left, drafts: [...left.drafts, unsent] };
const AGAIN_MS = 1000;
/** Text that stays out of the document for longer than this should be in storage. */
const UNKEPT_MS = 1000;

/**
 * One open editor and its line to the server: what comes goes into the document that is shown,
 * and what the person does goes out in its order. It outlives a broken line, a server that starts
 * again, and a file that is replaced.
 */
export class WordClient {
  readonly #options: WordClientOptions;
  readonly #listeners = new Set<() => void>();
  readonly #others = new Map<string, Whereabouts>();
  #view: WordView = {
    version: null,
    opened: null,
    status: null,
    drafts: [],
    isWaiting: false,
    isKept: true,
    refused: null,
    hasUnread: false,
    problem: null,
  };
  #line = new WordLine();
  #documentId: string | null = null;
  #window = "";
  /** Windows whose work this one took over, until it keeps that itself. */
  #taken: ReadonlyArray<HeldWord> = [];
  #found: ReturnType<WordShelf["left"]> | null = null;
  /** The editor has what they left. */
  #isReady = false;
  #said: string[] = [];
  #at: string | null = null;
  #panel: WordPanel | null | undefined;
  #panelChanged = false;
  /** Send the latest view on the editor's ordered connection, including after reconnect. */
  setPanel(panel: WordPanel | null) {
    if (this.#isClosed) return;
    this.#panel = panel;
    this.#panelChanged = true;
    this.#send();
  }

  #isSaving = false;
  /** The sending that is under way. */
  #sending: Promise<boolean> | null = null;
  #letGo = () => {};
  #again: ReturnType<typeof setTimeout> | null = null;
  /** Runs, or has run out, while storage does not have what is not in the document yet. */
  #unkept: ReturnType<typeof setTimeout> | null = null;
  #isClosed = false;

  constructor(options: WordClientOptions) {
    this.#options = options;
  }

  view = (): WordView => this.#view;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  #show(more: Partial<WordView> = {}) {
    const opened = more.opened ?? this.#view.opened;
    const { window, hasUndone = false } = opened?.session ?? {};
    const next: WordView = {
      ...this.#view,
      version: window && opened ? wordVersion(opened.documentId, window.lastChange) : null,
      ...(window && { drafts: window.drafts, isWaiting: hasUndone || window.pending.length > 0 }),
      ...more,
    };
    const keys = Object.keys(next) as Array<keyof WordView>;
    if (keys.every((key) => next[key] === this.#view[key])) return;
    this.#view = next;
    for (const listener of this.#listeners) listener();
  }

  /** What this editor has already. A new connection asks for the rest. */
  get had() {
    return this.#documentId === null ? {} : { documentId: this.#documentId, have: this.#line.have };
  }

  hear(event: WordEvent) {
    if (this.#isClosed) return;
    try {
      this.#hear(event);
    } catch (fault) {
      this.#options.onBlocked?.({ fault });
      this.#connectAgain();
    }
  }
  #hear(event: WordEvent) {
    switch (event._tag) {
      case "opened":
        return this.#opened(event);
      case "answers":
        return this.#hearAnswers(event);
      case "turn":
        return this.#view.opened?.session.hearTurn(JSON.parse(event.word) as TurnWord);
      case "presence": {
        const { window, at } = event;
        const whereabouts = at === null ? null : (JSON.parse(at) as Whereabouts);
        if (whereabouts === null) this.#others.delete(window);
        else this.#others.set(window, whereabouts);
        return this.#view.opened?.session.hear(window, whereabouts);
      }
      case "status":
        // There may be room again.
        if (this.#unkept !== null) this.#keep();
        return this.#show({ status: event.status });
    }
  }
  #hearAnswers({
    entries,
    seq,
  }: {
    readonly entries: ReadonlyArray<string>;
    readonly seq: number;
  }) {
    // What it did not get comes again.
    if (!this.#line.hear({ entries: parse(entries), seq })) this.#connectAgain();
    this.#keep();
    this.#show();
  }
  #opened(event: Extract<WordEvent, { readonly _tag: "opened" }>) {
    this.lost();
    // What was on its way may be in the document now and not in the file. The next status tells.
    const { isWaiting, status } = this.#view;
    if (isWaiting && status !== null) this.#show({ status: { ...status, saved: false } });
    const { documentId, window, author } = event;
    if (event.file !== undefined) {
      this.#panel = undefined;
      this.#panelChanged = false;
      const file = bytesOf(event.file);
      let opening: ReturnType<typeof openWord>;
      try {
        opening = openWord(file);
      } catch (cause) {
        return this.#show({ problem: describe(cause), problemCode: "unreadable" });
      }
      const old = this.#view.opened;
      const before = { window: this.#window, letGo: this.#letGo };
      const line = new WordLine();
      this.#line = line;
      this.#documentId = documentId;
      this.#window = window;
      this.#letGo = this.#options.shelf.hold(window);
      line.hear({ entries: parse(event.entries), seq: event.seq });
      const now = () => {
        const tree = new WordTree(opening);
        for (const entry of line.early) if (isChange(entry)) tree.apply(entry);
        return tree.pkg;
      };
      let isRefused = false;
      let isLost = false;
      /** What was written in another document than this one, beside what this one says by now. */
      const elsewhere = (left: WordLeft): WordLeft => {
        const { drafts, isRefused: isIt } = carried(left, now());
        isRefused ||= isIt;
        isLost ||= left.isLost === true;
        return { waiting: [], drafts };
      };
      const start = (left: ReadonlyArray<WordLeft>, taken: ReadonlyArray<HeldWord>) => {
        if (this.#isClosed) for (const { letGo } of taken) letGo();
        if (this.#line !== line || this.#isClosed) return;
        this.#taken = taken;
        this.#isReady = false;
        const session = line.start((log) => this.#session(event, opening, log, left));
        const modules = [wordReview, { id: "scient-sharing", collaboration: { session } }];
        for (const [other, whereabouts] of this.#others) session.hear(other, whereabouts);
        session.subscribeStatus((status, _, detail) => {
          if (status === "error") this.#show({ problem: detail ?? "" });
          // The editor has the document, with what was left in it.
          if (status === "ready") queueMicrotask(() => this.#ready());
        });
        isLost ||= left.some((each) => each.isLost);
        const refused = isRefused ? "stale" : isLost ? "other" : this.#view.refused;
        const now = { documentId, file, author, session, modules };
        this.#show({ opened: now, problem: null, refused });
      };
      if (old !== null) {
        const left = elsewhere(withUnsent(old.session, old.session.left()));
        old.session.destroy();
        start([left], [...this.#taken, before]);
      } else {
        before.letGo();
        this.#found ??= this.#options.shelf.left();
        void this.#found.then((all) =>
          start(
            all.map(({ kept }) =>
              kept.documentId === documentId ? kept.left : elsewhere(kept.left),
            ),
            all.map(({ window, letGo, kept }) => ({
              window,
              letGo,
              ...(isOld(kept.left) && { old: kept }),
            })),
          ),
        );
      }
    }
    this.#hearAnswers(event);
    this.#panelChanged = this.#panel !== undefined;
    this.#line.open((said) => this.#put(said));
    if (this.#view.opened !== null) this.#show({ problem: null });
    this.#view.opened?.session.tell();
    if (this.#panelChanged) this.#send();
  }
  #session(
    { documentId, window, author }: Extract<WordEvent, { readonly _tag: "opened" }>,
    opening: ReturnType<typeof openWord>,
    log: ReadonlyArray<Entry>,
    left: ReadonlyArray<WordLeft>,
  ) {
    const line = this.#line;
    const changed = () => {
      this.#keep();
      this.#show();
    };
    return new OrderedSession({
      documentId,
      identity: { actorId: window, name: author, color: this.#options.color },
      opening,
      log,
      left,
      send: (change) => {
        this.#show({ refused: null });
        changed();
        line.send(change);
        this.#options.onEdit?.();
      },
      say: line.say,
      tell: (at) => {
        this.#at = JSON.stringify(at);
        this.#send();
      },
      onDrafts: changed,
      onBlocked: (why) => {
        changed();
        if (why.isKept !== true) this.#show({ refused: why.isStale ? "stale" : "other" });
        this.#options.onBlocked?.(why);
      },
      onAct: this.#options.onAct,
    });
  }
  #ready() {
    this.#isReady = true;
    const { session } = this.#view.opened!;
    this.#taken = this.#taken.map(({ old, ...held }) =>
      old === undefined || (old.documentId === this.#documentId && !session.unread.has(old.left))
        ? held
        : { ...held, old },
    );
    const hasUnread = this.#taken.some(({ old }) => old !== undefined);
    this.#keep();
    this.#show(hasUnread ? { hasUnread } : {});
  }
  /** They saw that it was not done. */
  dismiss = () => this.#show({ refused: null });
  dismissUnread = () => this.#show({ hasUnread: false });
  /** What this window would leave if it closed now. */
  #keep() {
    const session = this.#view.opened?.session;
    const left = session?.kept();
    if (session !== undefined && left !== undefined) this.#shelve(withUnsent(session, left));
  }
  #shelve(left: WordLeft) {
    const isEmpty = left.waiting.length + left.drafts.length === 0 && left.isLost !== true;
    const kept = isEmpty ? null : { documentId: this.#documentId!, left };
    const isKept = this.#options.shelf.keep(this.#window, kept);
    if (!isKept) this.#unkept ??= setTimeout(() => this.#show({ isKept }), UNKEPT_MS);
    else {
      this.#stopUnkept();
      this.#show({ isKept });
    }
    // Until then, what they left is the only copy there is.
    if (!isKept || !this.#isReady) return;
    for (const { window, letGo, old } of this.#taken) {
      // Its drafts are here now.
      const rest = old && { ...old, left: { ...old.left, drafts: [] } };
      this.#options.shelf.keep(window, rest ?? null);
      letGo();
    }
    this.#taken = [];
  }

  #stopUnkept() {
    if (this.#unkept !== null) clearTimeout(this.#unkept);
    this.#unkept = null;
  }

  // ── what goes out ────────────────────────────────────────────────────────────────────────

  #put(said: Said) {
    this.#said.push(JSON.stringify(said));
    this.#send();
  }
  /** One sending at a time, so everything arrives in its order. */
  #send() {
    if (this.#sending !== null || this.#documentId === null) return;
    if (this.#said.length === 0 && this.#at === null && !this.#isSaving && !this.#panelChanged)
      return;
    const panel = this.#panelChanged ? this.#panel : undefined;
    this.#panelChanged = false;
    const [said, at, save] = [this.#said.splice(0), this.#at, this.#isSaving];
    this.#at = null;
    this.#isSaving = false;
    const sending = this.#options.send({
      documentId: this.#documentId,
      ...(said.length > 0 && { said }),
      ...(at !== null && { at }),
      ...(panel !== undefined && { panel }),
      ...(save && { save }),
    });
    this.#sending = sending;
    void sending.then((arrived) => {
      if (this.#sending !== sending) return;
      this.#sending = null;
      if (arrived) this.#send();
      else this.#connectAgain();
    });
  }
  /** Writes the file now, with what the person did up to here. */
  save() {
    this.#view.opened?.session.flushPendingJournals();
    this.#isSaving = true;
    this.#send();
  }
  #connectAgain() {
    this.lost();
    if (this.#isClosed) return;
    this.#again ??= setTimeout(() => {
      this.#again = null;
      this.#options.again();
    }, AGAIN_MS);
  }

  /** The line broke. What nobody answered is sent once it is there again. */
  lost() {
    this.#line.close();
    this.#said = [];
    this.#sending = null;
    for (const window of this.#others.keys()) this.#view.opened?.session.hear(window, null);
    this.#others.clear();
  }
  /** It could not connect. It goes on trying. */
  fail(problem: string, problemCode?: string) {
    this.lost();
    this.#show({ problem, problemCode });
  }
  close() {
    const { opened } = this.#view;
    if (this.#isClosed) return;
    this.#isClosed = true;
    // Letters that wait for the turn are drafts in this, and so is what was taken over.
    this.#isReady = true;
    if (opened !== null) this.#shelve(withUnsent(opened.session, opened.session.left()));
    // The server takes the last letters for a moment after the window is gone.
    const [documentId, said, before] = [this.#documentId, this.#said.splice(0), this.#sending];
    if (documentId !== null && said.length > 0)
      void Promise.resolve(before).then(() => this.#options.send({ documentId, said }));
    this.lost();
    for (const { letGo } of [{ letGo: this.#letGo }, ...this.#taken]) letGo();
    if (this.#again !== null) clearTimeout(this.#again);
    this.#stopUnkept();
    opened?.session.destroy();
    this.#listeners.clear();
  }

  // ── the editor ───────────────────────────────────────────────────────────────────────────

  /** The editor, and the element that holds all of it. Returns how to let go of it. */
  watch = (editor: HandledEditor, root: Element): (() => void) =>
    this.#view.opened?.session.watch(editor, root) ?? (() => {});
}
