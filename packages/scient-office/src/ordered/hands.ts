// oxlint-disable effecttsgo/global-timers -- runs in the page, outside any Effect.
import type { WordNode } from "../word/tree.ts";
import { contentIn, type EditKey, type Typed } from "./drafts.ts";
import type { Blocked, Range } from "./window.ts";
import type { Turn } from "./turn.ts";

type Run = (...args: ReadonlyArray<never>) => unknown;
/**
 * A command the person gave and what came of it, for usage reports. By the engine's own names:
 * nothing of what the command was given to write is in it.
 */
export interface Acted {
  readonly type: string;
  /** Which look, for a command that sets one. */
  readonly mark?: string;
  readonly isDone: boolean;
  /** Why not, as the engine's code. */
  readonly code?: string;
}
interface Command {
  readonly mark?: string;
  readonly direction?: "ltr" | "rtl";
  readonly type: string;
  readonly keys?: ReadonlyArray<string>;
  readonly id?: number | string;
  readonly unsupported?: "skip" | "fail";
  /** What the person wrote, for a comment. */
  readonly text?: string;
}
/** One card beside the text, as far as this reads it. */
interface Card {
  readonly id: string;
  readonly addresses?: ReadonlyArray<{ readonly id: string; readonly author: string }>;
  readonly comment?: { readonly blocks: ReadonlyArray<unknown> };
  readonly replyIds?: ReadonlyArray<string>;
}
/** The suggestions and comments on the screen at one moment. */
interface Seen {
  /** What each card says, by its key, and what the answers to it say. */
  readonly cards: ReadonlyMap<string, readonly [string, string]>;
  /** The numbers of the suggestions that each card is about. */
  readonly numbers: ReadonlyMap<string, ReadonlyArray<string>>;
  /** All suggestions, each one once. */
  readonly keys: ReadonlyArray<string>;
  /** What each piece says, with the whole that is decided with it. */
  readonly pieces: ReadonlyMap<string, string>;
}
/** The part of the engine's editor that this needs. */
export interface HandledEditor {
  exec(command: { readonly type: string }, options?: never): unknown;
  getSelectionRange(): Range | null;
  /** Whether what they do is a suggestion. */
  getEditingMode?(): string;
  getReviewItems?(query?: {
    readonly placement?: boolean;
    readonly pairReplacements?: boolean;
  }): ReadonlyArray<{
    readonly key: string;
    readonly kind: string;
    readonly item: unknown;
  }>;
  readonly surface?: { flushPendingInput(): void } | null;
  /** The place in the document that is drawn there. */
  positionAtPoint?(
    x: number,
    y: number,
  ): { readonly paragraphId: string; readonly offset: number } | null;
  /** Where the cursor is drawn. */
  getCaretRect?(): { readonly x: number; readonly y: number } | null;
}

/** What can change the document, besides keys. */
const ACTS = [
  "exec",
  "executeImageCommand",
  "acceptReviewItem",
  "rejectReviewItem",
  "addComment",
  "replyToReviewItem",
  "setCommentResolved",
  "setCommentText",
  "deleteReviewItem",
] as const;
/**
 * What only asks whether something could be done. `snapshot` is none of it: the page reads that
 * while it is drawn, so nothing may be put in for it. If the editor still does, that needs the turn.
 */
const PEEKS = ["can", "canExecuteImageCommand"] as const;
/** Yes or no to suggestions. */
const DECIDES =
  /^(?:(?:accept|reject)(?:Revision|AllRevisions|ReviewItem)|resolveAllReviewChanges)$/u;
const DECIDES_ALL = /^(?:(accept|reject)AllRevisions|resolveAllReviewChanges)$/u;
/** Yes or no to one, by its number. */
const DECIDES_NUMBER = /^(?:accept|reject)Revision$/u;
/** What goes to one card, by its key. */
const HAS_KEY = /^(?:(?:accept|reject|delete)ReviewItem|setCommentText)$/u;
/** These only say what is selected, so nothing has to go before them. */
const SELECTS = /^(?:setSelection|selectAll)$/u;
/** The engine is not done with these when it returns, and does not ask before them. */
const SLOW = /chart|image|picture|drawing/iu;
/** These go to one thing they name, whatever is selected. */
const NAMES_IT = /ReviewItem$|^setComment|^(?:reply|resolve)Comment$/u;
/** The words among what a command is given. */
const wordsFor = (name: string, args: ReadonlyArray<unknown>): string => {
  const [first, second] = args;
  if (name === "exec") return (first as Command).text ?? "";
  if (name === "addComment") return String(first);
  return name === "replyToReviewItem" || name === "setCommentText" ? String(second) : "";
};

const HEARS = ["keydown", "beforeinput", "paste", "cut", "drop"] as const;
const COMPOSES = ["compositionstart", "compositionupdate", "compositionend"] as const;
const POINTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "change"] as const;
/** Where one writes. */
const FIELD = "[contenteditable]:not([contenteditable=false])";
const EDITS = new Set(["Enter", "Backspace", "Delete", "Tab"]);
const HOLDING = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
/** With these the browser does something itself, and says so with an event of its own. */
const BROWSERS = new Set(["c", "x", "v", "f", "p", "s", "r"]);
/** The browser makes these of the key, if nobody stops it. */
const makesInput = ({ key }: KeyboardEvent) =>
  key.length === 1 || key === "Enter" || key === "Backspace" || key === "Delete";
const inputFor = (key: EditKey, type: string) =>
  key === "Enter"
    ? type === "insertParagraph" || type === "insertLineBreak"
    : type === (key === "Backspace" ? "deleteContentBackward" : "deleteContentForward");
const isCommand = ({ ctrlKey, metaKey }: KeyboardEvent) => ctrlKey || metaKey;
const MOVES = /^(?:Arrow|Page|Home$|End$|Escape$)/u;
/** The document gets no words from it, but can change. */
const isWordless = (event: KeyboardEvent) => {
  const { key, altKey } = event;
  if (HOLDING.has(key) || MOVES.test(key)) return false;
  if (isCommand(event)) return !BROWSERS.has(key.toLowerCase());
  return key === "Tab" || (altKey && !makesInput(event));
};

/** The browser is still composing a word with this. */
const isComposed = (event: Event) =>
  event instanceof KeyboardEvent
    ? event.isComposing || event.keyCode === 229
    : event instanceof InputEvent && (event.isComposing || /Composition/u.test(event.inputType));

/** A place on the screen. */
type Point = readonly [number, number];
type Again = (isBeside: boolean, at?: Point) => Event | null;
/** Keys that waited together. */
export interface Group<Place> {
  /** Where the person was when the first of them had to wait. */
  readonly place: Place;
  /** They went somewhere else in between. */
  isMoved: boolean;
  /** Where they went waits with the keys. */
  willMove?: boolean;
  /** The first of them went in. */
  isDone?: boolean;
  /** Its place goes along with what this person changes, until this is called. */
  stop?: () => void;
}
/** Something without letters of its own that waits for the turn. */
interface Wait<Place> {
  /** Where it goes. Null when it names that itself. */
  readonly from: Place | null;
  readonly run: () => unknown;
  readonly words?: string;
  /** Whether what it is about is gone. */
  readonly isGone?: () => boolean;
  readonly done?: (is: unknown) => void;
}
/** What was under the mouse, and how far from where the cursor would be there. */
interface Aim<Place> {
  readonly place: Place;
  readonly by: Point;
  readonly stop: () => void;
}
interface Held<Place> {
  readonly again: Again;
  /** What the browser made of a key. It does so only when the editor leaves the key alone. */
  readonly makes: Again[];
  readonly field: Element;
  readonly at?: Point;
  aim?: Aim<Place> | null;
  /** Whether it changes the text. */
  readonly isEdit: boolean;
  readonly key?: EditKey;
  text: string;
}

/** The same event once more, with what was on the clipboard then. */
function copyOf(event: Event): Again {
  const base = { bubbles: true, cancelable: true, composed: true };
  if (event instanceof KeyboardEvent) {
    const { key, code, ctrlKey, metaKey, shiftKey, altKey } = event;
    const keys = { key, code, ctrlKey, metaKey, shiftKey, altKey };
    return () => new KeyboardEvent("keydown", { ...base, ...keys });
  }
  if (event instanceof CompositionEvent) {
    const { data } = event;
    return () => new InputEvent("beforeinput", { ...base, data, inputType: "insertText" });
  }
  const from =
    event instanceof ClipboardEvent
      ? event.clipboardData
      : event instanceof InputEvent || event instanceof DragEvent
        ? event.dataTransfer
        : null;
  const texts = [...(from?.types ?? [])]
    .filter((type) => type !== "Files")
    .map((type) => [type, from!.getData(type)] as const);
  const files = [...(from?.files ?? [])];
  const plain = texts.filter(([type]) => type === "text/plain");
  /** Beside the paragraph only words can go. */
  const transfer = (isBeside: boolean) => {
    const data = new DataTransfer();
    for (const [type, text] of isBeside ? plain : texts) data.setData(type, text);
    if (!isBeside) for (const file of files) data.items.add(file);
    return data;
  };
  if (event instanceof MouseEvent) {
    const { type, clientX, clientY, button, buttons, detail, shiftKey, ctrlKey, metaKey } = event;
    const where = { ...base, view: event.view, button, buttons, detail };
    const mouse = ([x, y]: Point = [clientX, clientY]) => ({
      ...where,
      clientX: x,
      clientY: y,
      shiftKey,
      ctrlKey,
      metaKey,
    });
    if (event instanceof DragEvent)
      return (isBeside, at) =>
        isBeside && plain.length === 0
          ? null
          : new DragEvent(type, { ...mouse(at), dataTransfer: transfer(isBeside) });
    if (!(event instanceof PointerEvent) || type === "click")
      return (_, at) => new MouseEvent(type, mouse(at));
    const { pointerId, pointerType, isPrimary } = event;
    return (_, at) => new PointerEvent(type, { ...mouse(at), pointerId, pointerType, isPrimary });
  }
  if (event instanceof InputEvent) {
    const { data, inputType } = event;
    const targetRanges = event.getTargetRanges();
    return (isBeside) =>
      new InputEvent("beforeinput", {
        ...base,
        data,
        inputType,
        dataTransfer: from === null ? null : transfer(isBeside),
        targetRanges: targetRanges.filter(
          ({ startContainer, endContainer }) =>
            startContainer.isConnected && endContainer.isConnected,
        ),
      });
  }
  if (event instanceof ClipboardEvent)
    return (isBeside) =>
      isBeside && plain.length === 0
        ? null
        : new ClipboardEvent(event.type, { ...base, clipboardData: transfer(isBeside) });
  return () => new Event(event.type, base);
}
const wordsOf = (event: Event): string => {
  const from =
    event instanceof ClipboardEvent
      ? event.clipboardData
      : event instanceof DragEvent
        ? event.dataTransfer
        : null;
  if (from !== null) return event.type === "cut" ? "" : from.getData("text/plain");
  return event instanceof InputEvent || event instanceof CompositionEvent ? (event.data ?? "") : "";
};

type Items = ReturnType<NonNullable<HandledEditor["getReviewItems"]>>;
/** What a card says about a suggestion. */
const LOOKS = [
  "addresses",
  "text",
  "replacedText",
  "revisionKind",
  "formattingKind",
  "formattingChanges",
  "formattingLanguages",
  "structuralChanges",
  "markDirection",
];
/** What a command is given when it is done. Null when that is not what the person saw. */
type Pinned = () => {
  readonly args: ReadonlyArray<unknown>;
  readonly seen: ReadonlyMap<string, string> | null;
} | null;

/** Where the person was when something had to wait. `Place` belongs to the session. */
interface Options<Place> {
  readonly editor: HandledEditor;
  /** All of this editor. Scient's chat box is on the same page. */
  readonly root: Element;
  readonly turn: Turn;
  /** Whether the editor is there. */
  readonly isOpen: () => boolean;
  readonly onDirection: () => void;
  /** What they type goes beside the paragraph right now, whoever has the turn. */
  readonly isBeside: () => boolean;
  /** Everything done so far goes out as one edit. */
  readonly flush: () => void;
  readonly place: () => Place;
  /** What the editor says is there, as a place. */
  readonly placeOf: (at: { readonly paragraphId: string; readonly offset: number }) => Place;
  /** Whether there still is such a place. */
  readonly isThere: (place: Place) => boolean;
  /** Whether nobody else changed what was selected there or, with `isLook`, how it looks. */
  readonly isStill: (place: Place, isLook?: boolean) => boolean;
  /** Whether they did, and it is as it was again. */
  readonly isBack: (place: Place) => boolean;
  /** Whether all that was selected there is as it was, but for what `own` did. */
  readonly isSame: (place: Place, isLook?: boolean) => boolean;
  /** Until the returned function is called, the place goes along with what `own` does. */
  readonly follow: (place: Place, isTarget?: boolean) => () => void;
  /**
   * Does something of this person. Where they write stays where it was. `isTyped`: it is only what
   * they typed somewhere else before.
   */
  readonly own: <T>(run: () => T, isTyped?: boolean) => T;
  /** What they wrote there and that waits goes in first. False when it waits on. */
  readonly settle: (place: Place) => boolean;
  /** Whether the place went along with that, and is still right. The page can say another. */
  readonly isCarried: (place: Place) => boolean;
  readonly select: (place: Place) => void;
  /** Keeps what was typed in a paragraph that has gone meanwhile, or before the editor closes. */
  readonly keep: (group: Group<Place>, what: Typed) => void;
  /** Keeps the words of a command that was not done. */
  readonly keepWords: (text: string) => void;
  /** What each suggestion says now, by its number and author. */
  readonly says: () => ReadonlyMap<string, string>;
  /** What comes now is another key than the one before, or a click. */
  readonly onInput: () => void;
  readonly onCompose: (isComposing: boolean) => void;
  readonly onBlocked: (why: Blocked) => void;
  readonly onAct?: ((acted: Acted) => void) | undefined;
  /** So many things more wait that have no words. */
  readonly onWait: (by: 1 | -1) => void;
}

/**
 * What the person does in one editor. While the window has the turn it only listens. Otherwise it
 * holds the keys and commands that change something, and does them in the same order once the turn
 * is there; or else beside the paragraph, for the letters.
 */
export class Hands<Place> {
  readonly #options: Options<Place>;
  readonly #stop: Array<() => void> = [];
  /** It does something again itself. */
  #isPlaying = false;
  #slow = 0;
  /** It is only asked whether something could be done. */
  isPeeking = false;
  /** A command that says yes or no to suggestions. */
  isDeciding = false;
  /** Letters are put beside the paragraph now. */
  isAside = false;
  /** A command is tried, to see whether it changes something. */
  isTrying = false;
  #isRefused = false;
  /** What the person did last, for when the editor finds out on its own that it may not. */
  #now: Held<Place> | null = null;
  /** Does what the person does now once more, if it has no words of its own. */
  #again: (() => unknown) | null = null;
  /** The key that waits and that the browser still makes something of. */
  #key: Held<Place> | null = null;
  #from: Group<Place> | null = null;
  /** All that wait, that one last. */
  #groups: Array<Group<Place>> = [];
  /** So many keys wait. */
  #count = 0;
  /** The person went somewhere else since the last of them. */
  #isWent = false;
  /** The keys that were done last, while others still wait. The cursor is there. */
  #live: Group<Place> | null = null;
  /** The keys that are done now, after they waited. */
  since: Group<Place> | null = null;
  #isComposing = false;
  /** They compose without the turn, and began here. The editor hears nothing. */
  #foreign: { readonly place: Place } | null = null;
  /** The same until the page is drawn anew. One key can end a word and begin the next. */
  #left: { readonly place: Place } | null = null;
  /** What is on the screen, and what will be before the newest is painted. */
  readonly #painted: Seen[] = [];
  /** Suggestions this person decided. That they are gone is no news. */
  readonly #decided = new Set<string>();
  /** What was there when the person said yes or no, while that is done. */
  seen: ReadonlyMap<string, string> | null = null;
  #isBlocked = false;
  /** How many commands are being done inside one another. */
  #depth = 0;
  /** The command that is done now has words, which are kept if it is refused. */
  hasWords = false;

  constructor(options: Options<Place>) {
    this.#options = options;
    const editor = options.editor as unknown as Record<string, Run | undefined>;
    const replace = (name: string, make: (raw: Run) => Run) => {
      const raw = editor[name];
      if (typeof raw !== "function") return;
      editor[name] = make(raw.bind(editor) as Run);
      this.#stop.push(() => (editor[name] = raw));
    };
    for (const name of ACTS)
      replace(
        name,
        (raw) =>
          (...args) =>
            this.#act(name, raw, args as ReadonlyArray<unknown>),
      );
    for (const name of PEEKS)
      replace(name, (raw) => (...args) => {
        if (this.isPeeking) return raw(...args);
        // The editor puts in the last letters before it answers. Those are no question.
        options.editor.surface?.flushPendingInput();
        this.isPeeking = true;
        try {
          return raw(...args);
        } finally {
          this.isPeeking = false;
        }
      });
    const view = options.root.ownerDocument.defaultView!;
    const listen = (kinds: ReadonlyArray<string>, hear: (event: never) => void) => {
      for (const kind of kinds) {
        const listener = (event: Event) => {
          if (!this.#isPlaying && options.isOpen()) hear(event as never);
        };
        view.addEventListener(kind, listener, true);
        this.#stop.push(() => view.removeEventListener(kind, listener, true));
      }
    };
    // The engine's Ctrl+Shift shortcut bypasses exec and can be a no-op
    // on an empty LTR paragraph. Route it through the same command as Align.
    // Wait for release so Ctrl+Shift+Arrow remains a selection gesture.
    let direction: "rtl" | "ltr" | undefined;
    listen(["keydown"], (event: KeyboardEvent) => {
      if (event.key === "Control") return;
      direction = undefined;
      if (
        event.key !== "Shift" ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.defaultPrevented ||
        isComposed(event) ||
        !this.#fieldOf(event)
      )
        return;
      if (event.location === 1 || event.location === 2)
        direction = event.location === 2 ? "rtl" : "ltr";
    });
    listen(["keyup"], (event: KeyboardEvent) => {
      if (!direction || (event.key !== "Shift" && event.key !== "Control")) return;
      const command = { type: "setParagraphDirection", direction };
      direction = undefined;
      if (event.defaultPrevented || isComposed(event) || !this.#fieldOf(event)) return;
      event.preventDefault();
      options.editor.exec(command);
    });
    listen(["blur", "compositionstart", "pointerdown"], () => {
      direction = undefined;
    });
    listen(HEARS, (event: Event) => this.#hear(event));
    listen(["keyup", "blur", "compositionstart", "pointerdown"], () => {
      this.#key = null;
    });
    listen(COMPOSES, (event: CompositionEvent) => this.#compose(event));
    listen(POINTS, (event: Event) => this.#point(event));
  }
  destroy() {
    for (const stop of this.#stop.splice(0)) stop();
  }
  /** Whether keys wait that can be for this place: typed there, or after they went somewhere. */
  holds(isIt: (place: Place) => boolean): boolean {
    return this.#groups.some(({ willMove, place }) => willMove === true || isIt(place));
  }
  /** The person put the cursor somewhere, or selected something. */
  went() {
    if (this.#from !== null && !this.#isPlaying) this.#isWent = true;
  }
  /** Where the keys belong that come now. */
  #group(place?: Place): Group<Place> {
    const had = this.#from;
    if (had !== null && !this.#isWent) return had;
    this.#isWent = false;
    const group: Group<Place> = { place: place ?? this.#options.place(), isMoved: false };
    this.#groups.push(group);
    // From now on the cursor of the page is no longer that of the keys before.
    if (had !== null)
      for (const each of [had, group]) each.stop ??= this.#options.follow(each.place, true);
    return (this.#from = group);
  }
  /** Puts the cursor where these keys go, unless it is there. */
  #enter(group: Group<Place>, here: Group<Place>) {
    if ((this.#live ?? here) !== group) {
      // What they typed somewhere else is a step of its own.
      this.#options.flush();
      this.#playing(() => this.#options.select(group.place));
    }
    // It goes along with the cursor from here on.
    group.stop?.();
    this.#live = group;
  }
  /** One of the keys that wait is done by `run`, or none of them can be. */
  #done(group: Group<Place>, run: () => void) {
    if (this.#isWent) this.#group();
    const here = this.#from ?? group;
    const isLast = (this.#count -= 1) === 0;
    if (isLast) this.#from = null;
    try {
      const go = () => {
        this.#enter(group, here);
        run();
      };
      if (group === here) go();
      else this.#options.own(go, true);
    } finally {
      if (isLast) {
        this.#enter(here, here);
        for (const { stop } of this.#groups.splice(0)) stop?.();
        this.#live = null;
      }
    }
  }
  /** The page has letters that the document has not, and the browser moves the cursor in them. */
  get isAhead() {
    return this.#foreign !== null || this.#left !== null;
  }
  /** The engine still works on something. */
  get isSlow() {
    return this.#slow > 0;
  }

  // ── commands ───────────────────────────────────────────────────────────────────────────

  /** Says what came of a command, once that is known. One that another one is made of says nothing. */
  #tell(name: string, args: ReadonlyArray<unknown>, result: unknown) {
    const { onAct } = this.#options;
    if (onAct === undefined || this.#depth > 0) return;
    const command = args[0] as Command | null;
    const type = name === "executeImageCommand" ? command!.type : name;
    const mark = command?.mark;
    const say = (is: unknown) => {
      const { ok, code } = (is ?? {}) as { readonly ok?: boolean; readonly code?: string };
      onAct({
        type,
        isDone: ok === true,
        ...(typeof mark === "string" && { mark }),
        ...(typeof code === "string" && { code }),
      });
    };
    if (result instanceof Promise) void result.then(say, () => say(undefined));
    else say(result);
  }
  #act(name: (typeof ACTS)[number], raw: Run, args: ReadonlyArray<unknown>): unknown {
    const { turn, isOpen, place } = this.#options;
    const type = name === "exec" ? (args[0] as Command).type : name;
    const run = (all: ReadonlyArray<unknown>) => {
      this.#depth += 1;
      let result: unknown;
      try {
        result = raw(...(all as ReadonlyArray<never>));
      } finally {
        this.#depth -= 1;
      }
      // Selecting the current direction can succeed without emitting a style operation.
      if (
        (type === "setParagraphDirection" ||
          (type === "setParagraphFormat" && (all[0] as Command).direction !== undefined)) &&
        (result as { ok?: boolean } | undefined)?.ok
      )
        this.#options.onDirection();
      return result;
    };
    if (SELECTS.test(type)) return run(args);
    if (this.#isPlaying || !isOpen()) {
      const is = run(args);
      this.#tell(type, args, is);
      return is;
    }
    const words = wordsFor(name, args);
    /** Does it, with what the person meant. Null when that is not there any more. */
    const make = (pinned: Pinned) => {
      const now = pinned();
      if (now === null) return null;
      this.#isBlocked = false;
      this.hasWords = words !== "";
      this.seen = now.seen;
      const had = DECIDES.test(type) ? [...this.#see().cards.keys()] : [];
      try {
        const result = this.#run(type, now.args, () => run(now.args));
        // The engine counted its writes before the final flush. A rejected
        // batch was rolled back, whether it ran immediately or after a wait.
        return type === "replaceAllMatches" && this.#isBlocked ? { ok: false } : result;
      } finally {
        this.seen = null;
        const left = had.length === 0 ? null : this.#see().cards;
        for (const key of had) if (!left!.has(key)) this.#decided.add(key);
        this.hasWords = false;
        if (this.#isBlocked && words !== "") this.#options.keepWords(words);
      }
    };
    if (turn.number !== null) {
      const pinned = this.#pinned(type, args, false);
      turn.touch();
      // What they wrote there before it can still wait.
      this.#remember(() => make(pinned));
      const is = make(pinned) ?? { ok: false };
      this.#again = null;
      this.#tell(type, args, is);
      return is;
    }
    const isSlow = SLOW.test(type);
    if (!isSlow && !turn.isHeld) {
      const done = this.#try(() => run(args));
      if (done !== null) {
        this.#tell(type, args, done.is);
        return done.is;
      }
    }
    const pinned = this.#pinned(type, args, true);
    const from = NAMES_IT.test(type) || DECIDES.test(type) ? null : place();
    const cards = from === null ? [...this.#see().cards.keys()] : [];
    /** Someone else decided or deleted a card that was there. */
    const isGone = () => {
      const now = cards.length === 0 ? null : this.#see().cards;
      return now !== null && cards.some((key) => !now.has(key));
    };
    const what = {
      from,
      words,
      isGone,
      run: () => make(pinned),
      done: (is: unknown) => this.#tell(type, args, is),
    };
    const later = () => {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      const done = (is: unknown) => {
        what.done(is);
        resolve(is);
      };
      this.#wait({ ...what, done });
      return promise;
    };
    if (name === "executeImageCommand") return later();
    // The Find panel needs the actual number of replacements once the turn
    // arrives. Keep the synchronous acknowledgement the editor expects.
    if (type === "replaceAllMatches")
      return {
        ok: true,
        afterTurn: later(),
      };
    this.#wait(what);
    return { ok: true };
  }
  /**
   * Does it once, when the turn is there: after what they wrote before it, and only where the
   * document still is what they saw. Otherwise they are told.
   */
  #wait({ from, run, words = "", isGone = () => false, done = () => {} }: Wait<Place>) {
    const { editor, turn, place, isThere, isStill, isSame, select } = this.#options;
    const { follow, own, settle, isCarried, keepWords, onBlocked, onWait } = this.#options;
    const mode = editor.getEditingMode?.();
    const stop = from === null ? () => {} : follow(from);
    if (words === "") onWait(1);
    const block = (why: string, isStale = false, kind?: Blocked["kind"]) => {
      const isKept = words !== "";
      if (isKept) keepWords(words);
      onBlocked({ why, isStale, isKept, ...(kind !== undefined && { kind }) });
      return { ok: false };
    };
    const later = (isLate: boolean) => {
      if (from !== null) {
        const isIn = settle(from);
        // It can be the same look once more, which would take that away.
        const isLook = words === "";
        if (!(isLate ? isSame(from, isLook) : isThere(from) && isStill(from, isLook)))
          return block("the document changed", true);
        if (!isIn) return block("what they wrote there still waits", false, "waiting");
        if (isLook && editor.getEditingMode?.() !== mode)
          return block("they edit in another way now");
      }
      const act = () => {
        // They may write somewhere else by now, or behind what went in, and go on there.
        const now = from !== null && (isLate || isCarried(from)) ? place() : null;
        if (now !== null) select(from!);
        const is = run();
        if (now !== null) select(now);
        // Nobody else hears what the editor says to this.
        const { ok, reason } = (is ?? {}) as { readonly ok?: boolean; readonly reason?: string };
        if (ok !== false || this.#isBlocked) return is;
        return block(reason ?? "it cannot be done", isGone());
      };
      return this.#playing(() => own(act));
    };
    const end = (how: () => unknown) => {
      try {
        done(how());
      } finally {
        stop();
        if (words === "") onWait(-1);
      }
    };
    turn.do({
      run: (isLate) => end(() => later(isLate)),
      drop: () => end(() => block("the editor closed", false, "waiting")),
    });
  }
  /** Runs one command as an edit of its own. */
  #run(type: string, [key]: ReadonlyArray<unknown>, run: () => unknown): unknown {
    const { flush } = this.#options;
    flush();
    const was = this.isDeciding;
    // Taking a suggestion off the page says no to it.
    this.isDeciding =
      DECIDES.test(type) || (type === "deleteReviewItem" && /^revision/u.test(String(key)));
    try {
      const done = run();
      if (done instanceof Promise) {
        this.#slow += 1;
        const end = () => {
          this.#slow -= 1;
          flush();
        };
        void done.then(end, end);
      }
      flush();
      return done;
    } finally {
      this.isDeciding = was;
    }
  }
  /** Null when it would change the document, which it may not now. */
  #try(run: () => unknown): { readonly is: unknown } | null {
    // What was typed before it is not part of it.
    this.#options.flush();
    this.isTrying = true;
    this.#isRefused = false;
    try {
      const is = run();
      this.#options.flush();
      return this.#isRefused ? null : { is };
    } finally {
      this.isTrying = false;
    }
  }
  /** An edit that was made is taken back, or never went in. */
  blocked = () => void (this.#isBlocked = true);
  /**
   * What goes to a suggestion or comment is about what was on the screen. One that says something
   * else by now is left as it is, and the person is told.
   */
  #pinned(type: string, args: ReadonlyArray<unknown>, isHeld: boolean): Pinned {
    const command = args[0] as Command;
    const isAll = DECIDES_ALL.exec(type);
    const isOne = HAS_KEY.test(type) || DECIDES_NUMBER.test(type);
    const seen = this.#painted[0] ?? (isHeld && (isAll || isOne) ? this.#see() : null);
    if (seen === null || !(isAll || isOne)) return () => ({ args, seen: null });
    // What was decided once can be back, and then someone else can decide it.
    const there = this.#painted.length === 0 ? seen : this.#see();
    for (const key of there.cards.keys()) this.#decided.delete(key);
    return () => {
      const now = this.#see();
      const had = new Set([...now.numbers.values()].flat());
      /** Of an own comment only the words themselves count, not the answers to it. */
      const says = ({ cards }: Seen, key: string) =>
        type === "setCommentText" ? cards.get(key)?.[0] : cards.get(key)?.join("\n");
      const isSame = (key: string) =>
        says(seen, key) !== undefined && says(seen, key) === says(now, key);
      const isThere = (key: string) =>
        now.cards.has(key) || (seen.numbers.get(key) ?? []).some((number) => had.has(number));
      const isOther = (key: string) => !isSame(key) && isThere(key);
      const tell = (isKept = false) =>
        this.#options.onBlocked({ why: "it is not what they saw", isStale: true, isKept });
      if (isAll === null) {
        const numbered = [seen, now].flatMap(({ numbers }) =>
          [...numbers].flatMap(([key, all]) =>
            all.some((each) => each.startsWith(`${command.id} `)) ? [key] : [],
          ),
        );
        const keys = DECIDES_NUMBER.test(type) ? numbered : [String(args[0])];
        if (!keys.some(isOther)) return { args, seen: seen.pieces };
        const words = wordsFor(type, args);
        if (words !== "") this.#options.keepWords(words);
        tell(words !== "");
        return null;
      }
      const all = command.keys ?? seen.keys;
      // One that is gone was decided by someone else, unless by this person just before.
      const isGone = (key: string) =>
        seen.cards.has(key) && !isThere(key) && !this.#decided.has(key);
      const isChanged = all.some((key) => isOther(key) || isGone(key));
      if (isChanged) tell();
      const keys = all.filter(isSame);
      if (keys.length === 0 || (isChanged && command.unsupported === "fail")) return null;
      const action = isAll[1] !== undefined && { action: isAll[1] };
      const pinned = { ...command, type: "resolveAllReviewChanges", ...action, keys };
      return { args: [pinned, ...args.slice(1)], seen: seen.pieces };
    };
  }
  #see(): Seen {
    const { editor, says } = this.#options;
    const pieces = says();
    // Typed over text is one card, but each half can be decided by a key of its own.
    const [pairs, halves] = [true, false].map(
      (pairReplacements) => editor.getReviewItems?.({ placement: false, pairReplacements }) ?? [],
    ) as [Items, Items];
    const written = new Map<string, string>();
    for (const { item } of halves) {
      const { id, comment } = item as Card;
      if (comment)
        written.set(id, comment.blocks.map((each) => contentIn(each as WordNode)).join("\n"));
    }
    const cards = new Map<string, readonly [string, string]>();
    const numbers = new Map<string, ReadonlyArray<string>>();
    for (const { key, item } of [...pairs, ...halves]) {
      const { id, comment, addresses = [], replyIds = [] } = item as Card;
      const all = addresses.map((each) => `${each.id} ${each.author}`);
      if (all.length > 0) numbers.set(key, all);
      const look = LOOKS.map((name) => (item as Readonly<Record<string, unknown>>)[name]);
      cards.set(
        key,
        comment
          ? [written.get(id) ?? "", replyIds.map((each) => written.get(each)).join("\n")]
          : [JSON.stringify([look, all.map((each) => pieces.get(each))]), ""],
      );
    }
    const keys = halves.flatMap(({ key, kind }) => (kind === "revision" ? [key] : []));
    return { cards, numbers, keys, pieces };
  }
  /** Something from elsewhere goes into the document now, and is painted after that. */
  beforeNews() {
    this.#painted.push(this.#see());
    const view = this.#options.root.ownerDocument.defaultView!;
    view.requestAnimationFrame(() => view.requestAnimationFrame(() => void this.#painted.shift()));
  }

  /** Undo or redo. What comes back is painted after that, and what goes is no news to them. */
  steps<T>(run: () => T): T {
    this.beforeNews();
    const had = this.#painted.at(-1)!.cards;
    const done = run();
    const now = this.#see().cards;
    for (const key of had.keys()) if (!now.has(key)) this.#decided.add(key);
    for (const key of now.keys()) this.#decided.delete(key);
    return done;
  }

  // ── keys, the clipboard and the mouse ──────────────────────────────────────────────────

  /** Where the person writes, or null when that is not in the document. */
  #fieldOf = ({ target }: Event) =>
    target instanceof Element && this.#options.root.contains(target) ? target.closest(FIELD) : null;
  #hear(event: Event) {
    const { turn, isBeside, onInput } = this.#options;
    const field = this.#fieldOf(event);
    if (field === null) return;
    // Over text in several paragraphs the browser can leave a word off without saying so.
    if (this.#isComposing && !isComposed(event)) this.#end(field);
    const key = event instanceof KeyboardEvent ? event : null;
    if (key !== null) {
      this.#key = null;
      onInput();
    }
    // The turn can arrive between keydown and its native input. If the editor
    // consumed the replayed key, the browser must not do the same edit again.
    const waiting = this.#key;
    if (event instanceof InputEvent && waiting?.key !== undefined) {
      this.#key = null;
      if (waiting.field === field && !isComposed(event) && inputFor(waiting.key, event.inputType)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        waiting.makes.push(copyOf(event));
        return;
      }
    }
    const isEdit = key === null || (key.key.length === 1 ? !isCommand(key) : EDITS.has(key.key));
    if (turn.number !== null || isBeside()) {
      if (isEdit) turn.touch();
      if (key === null || !isWordless(key)) return;
      const held = { again: copyOf(event), makes: [], field, isEdit, text: "" };
      return this.#remember(() => this.#play(held, false));
    }
    const isForeign = this.#foreign !== null;
    if (isForeign || (key !== null && (key.isComposing || HOLDING.has(key.key))))
      return void (isForeign && event.stopImmediatePropagation());
    const own = key !== null && !isCommand(key) && !key.altKey ? key.key : "";
    const held: Held<Place> = {
      again: copyOf(event),
      makes: [],
      field,
      isEdit,
      text: wordsOf(event),
      ...(event instanceof DragEvent && { at: [event.clientX, event.clientY] as const }),
      ...((own === "Backspace" || own === "Delete" || own === "Enter") && { key: own }),
    };
    if (key !== null && isCommand(key) && BROWSERS.has(key.key.toLowerCase())) return;
    if (!isEdit && !turn.isHeld) {
      if (key !== null && isWordless(key)) this.#remember(() => this.#play(held, false));
      return this.#note(held);
    }
    event.stopImmediatePropagation();
    if (event instanceof DragEvent && turn.isHeld) this.went();
    if (key === null) {
      event.preventDefault();
      if (event.type === "beforeinput" && this.#key !== null) {
        this.#key.makes.push(held.again);
        this.#key.text += held.text;
        return;
      }
    } else if (!makesInput(key) || isCommand(key)) key.preventDefault();
    else this.#keep(held);
    this.#hold(held);
  }
  /** Enter and deletion can get their matching input in another task before keyup. */
  #keep(held: Held<Place>) {
    this.#key = held;
    if (held.key !== undefined) return;
    setTimeout(() => {
      if (this.#key === held) this.#key = null;
    }, 0);
  }
  /** Maybe the editor finds that it may not do this now. */
  #remember(again: () => unknown) {
    this.#again = again;
    setTimeout(() => {
      if (this.#again === again) this.#again = null;
    }, 0);
  }
  /** Maybe the editor finds that it may not do what comes of this. */
  #note(held: Held<Place>) {
    this.#now = held;
    setTimeout(() => {
      if (this.#now === held) this.#now = null;
    }, 0);
  }
  /**
   * The editor asked for something and may not do it. `isTheirs`: the person did something. Returns
   * whether it is done later.
   */
  refused(isTheirs = true): boolean {
    this.#isRefused = true;
    if (this.isTrying) return true;
    const held = this.#now;
    this.#now = null;
    if (held !== null) this.#hold(held);
    // Such as a drag, which cannot be done again for them. The turn is there for the next one.
    else if (isTheirs && !this.#isPlaying) this.#options.turn.do({ run: () => {} });
    return held !== null;
  }
  /**
   * The same for what has no words, such as a new look. That is never put beside the paragraph, but
   * waits like a command.
   */
  waits(isTheirs = true): boolean {
    const again = this.#again;
    if (this.isTrying || again === null) return this.refused(isTheirs);
    [this.#again, this.#now] = [null, null];
    const { turn, place, flush } = this.#options;
    const from = place();
    const run = () => {
      this.#isBlocked = false;
      const is = again();
      flush();
      return is;
    };
    // The editor is in the middle of asking.
    if (turn.number === null) this.#wait({ from, run });
    else queueMicrotask(() => this.#wait({ from, run }));
    return true;
  }
  #point(event: Event) {
    const { turn, onInput } = this.#options;
    const field = this.#fieldOf(event);
    if (field === null) return;
    onInput();
    if (turn.number !== null) return;
    // What waits goes in where it was typed, whether or not this moves the cursor.
    if (turn.isHeld && !event.type.endsWith("up")) this.went();
    const where = event instanceof MouseEvent && ([event.clientX, event.clientY] as const);
    const held: Held<Place> = {
      again: copyOf(event),
      makes: [],
      field,
      isEdit: false,
      text: "",
      ...(where && { at: where }),
    };
    // What happens at the end of a drag needs all of the drag.
    if (!event.type.endsWith("up")) this.#note(held);
  }
  #compose(event: CompositionEvent) {
    const { root, turn, isBeside, place, onCompose } = this.#options;
    const field = this.#fieldOf(event);
    if (field === null) return;
    const isEnd = event.type === "compositionend";
    if (event.type === "compositionstart" && this.#foreign === null) {
      const isForeign = this.#left !== null || turn.number === null;
      // It can be a word that is there already. The browser selected that just now.
      if (isForeign && this.#left === null && event.data !== "")
        root.ownerDocument.dispatchEvent(new Event("selectionchange"));
      this.#foreign = isForeign ? (this.#left ?? { place: place() }) : null;
      this.#isComposing = true;
      onCompose(true);
      if (isForeign && !isBeside()) turn.do({ run: () => {} });
    }
    const foreign = this.#foreign;
    if (foreign !== null) {
      event.stopImmediatePropagation();
      if (isEnd && event.data !== "") {
        const held = { again: copyOf(event), makes: [], field, isEdit: true, text: event.data };
        if (isBeside()) {
          this.#restore(field, foreign.place);
          this.#playing(() => this.#play(held, false));
        } else {
          // The browser took the cursor along with the letters it shows.
          this.#group(foreign.place);
          this.#hold(held);
        }
      }
    } else turn.touch();
    if (isEnd) this.#leave(field);
  }
  /** They are not composing any more. */
  #leave(field: Element) {
    this.#left = this.#foreign;
    this.#foreign = null;
    this.#isComposing = false;
    // The engine writes the composed word right after this.
    setTimeout(() => {
      if (!this.#isComposing) this.#draw(field);
    }, 0);
  }
  #draw(field: Element) {
    const left = this.#left;
    this.#left = null;
    if (left !== null) this.#restore(field, left.place);
    this.#options.onCompose(false);
  }
  /** The browser left the word off. */
  #end(field: Element) {
    if (this.#foreign === null) {
      const end = new CompositionEvent("compositionend", { bubbles: true, data: "" });
      this.#playing(() => field.dispatchEvent(end));
    }
    const place = this.#foreign?.place;
    this.#leave(field);
    if (place !== undefined) this.#restore(field, place);
  }
  /** The browser wrote in the page itself. The editor draws it anew when it hears only that. */
  #restore(field: Element, place: Place) {
    const { root, isOpen, select } = this.#options;
    if (!isOpen()) return;
    const to = field.isConnected ? field : root.querySelector(FIELD);
    to?.dispatchEvent(new InputEvent("input", { bubbles: true }));
    this.#playing(() => select(place));
  }
  #hold(held: Held<Place>) {
    const { turn, isThere, isStill, isBack, select, keep } = this.#options;
    const group = this.#group();
    this.#count += 1;
    if (held.at !== undefined) held.aim = this.#aimed(held.at);
    group.willMove ||= !held.isEdit;
    // The browser can still say which letters a key makes.
    const what = (): Typed | null =>
      held.text !== "" ? { text: held.text } : held.key === undefined ? null : { key: held.key };
    const play = (isBeside: boolean) => {
      const own = what();
      if (own !== null && !group.isMoved && !isThere(group.place)) return keep(group, own);
      // The document took the cursor away from there, and not back.
      if (!group.isMoved && !group.isDone && isBack(group.place))
        this.#playing(() => select(group.place));
      group.isDone = true;
      this.isAside = isBeside;
      this.since = group;
      try {
        // Beside the paragraph only words can go.
        const isPlain = isBeside || !isStill(group.place);
        this.#again = what() === null ? () => this.#play(held, false) : null;
        this.#playing(() => this.#play(held, isPlain));
      } finally {
        this.#again = null;
        this.isAside = false;
        this.since = null;
        group.isMoved ||= !held.isEdit;
      }
    };
    const drop = () => {
      if ((this.#count -= 1) === 0) {
        this.#from = null;
        for (const { stop } of this.#groups.splice(0)) stop?.();
      }
      const own = what();
      if (own !== null) keep(group, own);
      group.isMoved ||= !held.isEdit;
    };
    const run = (isBeside: boolean) => this.#done(group, () => play(isBeside));
    turn.do({ run: () => run(false), beside: () => run(true), drop });
  }
  /** What one points at, which can be somewhere else on the screen once this is done. */
  #aimed([x, y]: Point): Aim<Place> | null {
    const { editor, place, placeOf, follow, select } = this.#options;
    const under = editor.positionAtPoint?.(x, y) ?? null;
    if (under === null) return null;
    const [now, to] = [place(), placeOf(under)];
    const drawn = this.#playing(() => {
      select(to);
      const rect = editor.getCaretRect?.() ?? null;
      select(now);
      return rect;
    });
    return drawn && { place: to, by: [x - drawn.x, y - drawn.y], stop: follow(to, true) };
  }
  /** Where that is on the screen now. Null when it is not what it was. */
  #found({ place: to, by, stop }: Aim<Place>): Point | null {
    const { editor, place, isStill, select } = this.#options;
    stop();
    if (!isStill(to)) return null;
    const now = place();
    select(to);
    const drawn = editor.getCaretRect?.() ?? null;
    select(now);
    return drawn && [drawn.x + by[0], drawn.y + by[1]];
  }
  #play({ again, makes, field, at: heard, aim, text }: Held<Place>, isBeside: boolean) {
    const { editor, root, flush, onInput } = this.#options;
    onInput();
    // The editor takes letters together that come fast; whatever else comes needs them there.
    if (heard !== undefined) flush();
    const at = aim ? this.#found(aim) : heard;
    if (at === null) {
      if (text !== "") this.#options.keepWords(text);
      const why = "it is not there any more";
      return this.#options.onBlocked({ why, isStale: true, isKept: text !== "" });
    }
    const under = at === undefined ? null : root.ownerDocument.elementFromPoint(...at);
    const to = under ?? (field.isConnected ? field : root.querySelector(FIELD));
    const event = again(isBeside, at);
    if (to === null || event === null) return;
    const goesOn = to.dispatchEvent(event);
    if (this.#key?.makes === makes && (goesOn || this.#key.key === undefined)) this.#key = null;
    for (const [i, make] of goesOn ? makes.entries() : []) {
      if (i > 0) onInput();
      to.dispatchEvent(make(isBeside)!);
    }
    editor.surface?.flushPendingInput();
  }
  #playing<T>(run: () => T): T {
    const was = this.#isPlaying;
    this.#isPlaying = true;
    try {
      return run();
    } finally {
      this.#isPlaying = was;
    }
  }
}
