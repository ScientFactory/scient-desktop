// oxlint-disable effecttsgo/global-timers -- stands in for the page, outside any Effect.
import { reviewItemKey, revisionItemsOf } from "@docx-editor.dev/core/store";
import type { StoryScope } from "@docx-editor.dev/core/store";
import { vi } from "vite-plus/test";

import { openWord } from "../word/open.ts";
import { nodeIn } from "../word/tree.ts";
import type { Change } from "./change.ts";
import type { HandledEditor } from "./hands.ts";
import { OrderedSession } from "./session.ts";
import {
  elements,
  lettersIn,
  reopened,
  REVISION,
  reviewBatch,
  reviewParts,
  TestServer,
  TestWindow,
  valueOf,
} from "./testRoom.ts";
import { smallFile } from "../testPeers.ts";
import { PAUSE_MS } from "./turn.ts";
import type { TurnAnswer, TurnWord } from "./turns.ts";
import type { Blocked, WordLeft, Range } from "./window.ts";

const BODY: StoryScope = { kind: "body" };
type Ops = Parameters<OrderedSession["gateOperations"]>[0];

/** An event as the page has it, without a page. */
class PageEvent {
  readonly type: string;
  target: unknown = null;
  defaultPrevented = false;
  isStopped = false;
  readonly data: string | null = null;
  readonly inputType: string | null = null;
  constructor(type: string, init: object = {}) {
    this.type = type;
    Object.assign(this, init);
  }
  preventDefault = () => void (this.defaultPrevented = true);
  stopImmediatePropagation = () => void (this.isStopped = true);
  getTargetRanges = () => [];
}
class Keyboard extends PageEvent {}
class Input extends PageEvent {}
class Composition extends PageEvent {}
class Field {
  isConnected = true;
  readonly #hear: (event: PageEvent) => void;
  constructor(hear: (event: PageEvent) => void) {
    this.#hear = hear;
  }
  closest = () => this;
  dispatchEvent(event: PageEvent) {
    event.target = this;
    this.#hear(event);
    return !event.defaultPrevented;
  }
}
/** Only for tests that press keys. */
export function withPage() {
  class None {
    readonly type = "none";
  }
  for (const name of ["ClipboardEvent", "DragEvent", "MouseEvent"]) vi.stubGlobal(name, None);
  vi.stubGlobal("DataTransfer", None);
  vi.stubGlobal("PointerEvent", None);
  vi.stubGlobal("Element", Field);
  vi.stubGlobal("KeyboardEvent", Keyboard);
  vi.stubGlobal("InputEvent", Input);
  vi.stubGlobal("CompositionEvent", Composition);
}

/** What a paragraph says, with what is suggested: `[gone]{new}`. */
export function marked(from: TestServer["pkg"]): string[] {
  const say = (node: ReturnType<typeof elements>[number]): string =>
    node.localName === "del"
      ? `[${lettersIn(node)}]`
      : node.localName === "ins"
        ? `{${lettersIn(node)}}`
        : node.localName === "r" || node.localName === "t"
          ? lettersIn(node)
          : node.children.map((each) => ("children" in each ? say(each) : "")).join("");
  return elements(from.parts.get(from.mainDocumentPart)!.root as never, "p").map(say);
}

interface Span {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
}
/** The pieces of a stretch, each with how it looks. */
function runsIn(pkg: TestServer["pkg"], { paragraphId, start, end }: Span) {
  let at = 0;
  return elements(nodeIn(pkg, paragraphId)! as never, "r").flatMap((run) => {
    const from = Math.max(at, start);
    const to = Math.min((at += lettersIn(run).length), end);
    const own = ["b", "i", "u"].filter((name) => has(run, name));
    return from < to ? [{ paragraphId, start: from, end: to, looks: own }] : [];
  });
}
const has = (run: ReturnType<typeof elements>[number], name: string) => {
  const pr = run.children.find((each) => "localName" in each && each.localName === "rPr");
  const look = pr && "children" in pr ? pr.children : [];
  const own = look.find((each) => "localName" in each && each.localName === name);
  return own !== undefined && !/^(?:0|none)$/u.test(valueOf(own as never, "val") ?? "");
};
/** What each paragraph says, with the letters that have a look: `<b>so</b>`. */
export function looks(from: TestServer["pkg"], names = ["b", "i", "u"]): string[] {
  const say = (run: ReturnType<typeof elements>[number]) =>
    names.reduce(
      (text, name) => (has(run, name) && text !== "" ? `<${name}>${text}</${name}>` : text),
      lettersIn(run),
    );
  return elements(from.parts.get(from.mainDocumentPart)!.root as never, "p").map((each) =>
    elements(each, "r")
      .map(say)
      .join("")
      .replaceAll(/<\/([biu])><\1>/gu, ""),
  );
}

/**
 * A window as the page has it: a session with an editor in it that is not drawn, and a line that
 * takes what is sent only when the test says so.
 */
export class TestPage {
  readonly by: string;
  readonly session: OrderedSession;
  readonly engine: TestWindow;
  readonly server: TestServer;
  readonly sent: Change[] = [];
  readonly said: TurnAnswer[] = [];
  readonly told: Blocked[] = [];
  /** While the line is cut nothing goes either way. */
  isCut = false;
  /** Words about the turn that come later. */
  held: TurnWord[] | null = null;
  caret = { at: 0, offset: 0 };
  #seen: number;
  #detach: () => void;
  readonly #listeners = new Map<string, Set<(event: PageEvent) => void>>();
  readonly #field = new Field((event) => this.#dispatch(event));
  readonly editor: HandledEditor & {
    acceptReviewItem(key: string): { ok: boolean };
    rejectReviewItem(key: string): { ok: boolean };
    can(command: { readonly type: string }): boolean;
    snapshot(): void;
  };

  constructor(server: TestServer, person: string, left: ReadonlyArray<WordLeft> = []) {
    this.server = server;
    this.engine = new TestWindow(server, person);
    this.engine.window.destroy();
    this.by = this.engine.by;
    this.#seen = server.room.log.length;
    this.session = new OrderedSession({
      documentId: "d",
      identity: { actorId: this.by, name: person },
      opening: openWord(server.file),
      log: JSON.parse(JSON.stringify(server.room.log)),
      left,
      send: (change) => this.isCut || this.sent.push(change),
      say: (answer) => {
        if (this.isCut) return;
        this.said.push(answer);
        this.go();
        server.room.turns.hear(this.by, answer);
      },
      tell: () => {},
      onDrafts: () => {},
      onBlocked: (why) => this.told.push(why),
    });
    this.engine.hear = (word) => {
      if (this.isCut) return;
      if (this.held !== null) return void this.held.push(word);
      this.go();
      this.session.hearTurn(word);
    };
    this.#detach = this.session.attach(this.engine.port);
    this.editor = this.#editor();
    const page = {
      dispatchEvent: ({ type }: Event) => {
        if (type === "selectionchange") this.#selected?.();
        this.#selected = null;
      },
      defaultView: {
        addEventListener: (type: string, listener: (event: PageEvent) => void) => {
          if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
          this.#listeners.get(type)!.add(listener);
        },
        removeEventListener: (type: string, listener: (event: PageEvent) => void) =>
          this.#listeners.get(type)?.delete(listener),
        requestAnimationFrame: (run: () => void) => setTimeout(run, 16),
      },
    };
    this.session.watch(this.editor, {
      ownerDocument: page,
      contains: (each: unknown) => each === this.#field,
      querySelector: () => this.#field,
    } as unknown as Element);
  }

  /** What was sent goes to the server, and what it says comes back. */
  go() {
    this.deliver();
    this.pull();
  }
  deliver() {
    for (const change of this.sent.splice(0))
      this.server.room.submit(JSON.parse(JSON.stringify(change)) as Change, this.by);
  }
  pull() {
    const news = this.server.room.log.slice(this.#seen);
    this.#seen += news.length;
    if (news.length > 0) this.#carry(() => this.session.receive(JSON.parse(JSON.stringify(news))));
  }
  /** The editor asks where its cursor is after the session changed the text itself. */
  #follow() {
    const { from, to } = this.session.remoteSelectionMove() ?? {};
    const { at, offset } = this.caret;
    if (!from || !to || from === to || from.head.nodeId !== this.engine.place(at)) return;
    const now = this.engine.port.paragraphs().findIndex(({ nodeId }) => nodeId === to.head.nodeId);
    if (from.head.offset !== offset || now < 0) return;
    if (this.#over !== null) {
      const { kind } = this.#over;
      const other = this.engine.port
        .paragraphs()
        .findIndex(({ nodeId }) => nodeId === to.anchor.nodeId);
      if (other < 0) return;
      const over = { at: other, offset: to.anchor.offset };
      return void this.selectOver(over, { at: now, offset: to.head.offset }, kind);
    }
    if (this.#from === null || to.anchor.offset === to.head.offset) this.click(now, to.head.offset);
    else this.select(now, to.anchor.offset, to.head.offset);
  }
  /** The editor moves the cursor along with what changes before it, and says so. */
  #carry<T>(run: () => T): T {
    const { port } = this.engine;
    const { at, offset } = this.caret;
    const was = port.paragraphs()[at];
    const done = run();
    const now = port.paragraphs().findIndex(({ nodeId }) => nodeId === was?.nodeId);
    if (was === undefined || now < 0 || !this.#isPlaced || this.#over !== null) return done;
    const [old, text] = [was.text, port.paragraphs()[now]!.text];
    if (now === at && old === text) return done;
    // It asks the session first, which knows nothing of what the editor changed itself.
    const { from: had, to } = this.session.remoteSelectionMove() ?? {};
    const isIt = to !== had && had?.head.nodeId === was.nodeId && had.head.offset === offset;
    if (to && isIt && to.head.nodeId === was.nodeId) {
      if (this.#from === null) this.click(now, to.head.offset);
      else this.select(now, to.anchor.offset, to.head.offset);
      return done;
    }
    const moved = (place: number) => {
      let [head, tail] = [0, 0];
      while (head < Math.min(place, text.length) && old[head] === text[head]) head += 1;
      const most = Math.min(old.length - place, text.length - head);
      while (tail < most && old.at(-1 - tail) === text.at(-1 - tail)) tail += 1;
      return head === place ? head : tail === old.length - place ? text.length - tail : head;
    };
    const from = this.#from;
    if (from === null) this.click(now, moved(offset));
    else this.select(now, moved(from), moved(offset));
    return done;
  }
  #isPlaced = false;
  /** Where what is selected begins. It ends at the caret. */
  #from: number | null = null;
  take = () => this.session.turn.do({ run: () => {} });
  detach = () => this.#detach();
  attach = () => void (this.#detach = this.session.attach(this.engine.port));
  /** The connection breaks, and what is on it is lost. */
  cut() {
    this.isCut = true;
    this.sent.length = 0;
    this.session.lost();
    this.server.room.turns.leave(this.by);
  }
  back() {
    this.isCut = false;
    this.pull();
    this.session.back();
  }
  /** It closes. Returns what the next one of the same person finds. */
  close(): WordLeft {
    const left = JSON.parse(JSON.stringify(this.session.left())) as WordLeft;
    this.isCut = true;
    this.session.destroy();
    this.server.room.turns.leave(this.by);
    return left;
  }

  get texts() {
    return this.engine.texts;
  }
  get drafts() {
    return (this.session.window?.drafts ?? []).map(({ text }) => text);
  }
  get marked() {
    return marked(this.engine.pkg);
  }

  #does(...ops: Ops): boolean {
    if (this.session.gateOperations(ops, BODY) !== null) return false;
    const { store } = this.engine;
    return store.transact(BODY, (context) => ops.forEach((op) => void context.apply(op as never)), {
      actorId: this.by,
    }).ok;
  }
  /** Something that goes in only with the turn. */
  type(text: string, at = 0, offset = 0) {
    const paragraphId = this.engine.place(at);
    const isIn = this.#does({ op: "insertText", paragraphId, offset, text });
    this.session.flushPendingJournals();
    return isIn;
  }
  /**
   * Selects something there, from `start`, which can be behind `end`. It stays so while nothing of
   * what is typed over it goes in.
   */
  select(at: number, start: number, end: number) {
    this.caret = { at, offset: end };
    this.#from = start;
    this.#over = null;
    this.#isPlaced = true;
    const { nodeId, paragraphId } = this.engine.port.paragraphs()[at]!;
    const point = (offset: number) => ({ paragraphId: paragraphId ?? nodeId, offset });
    this.session.setLocalSelection({ anchor: point(start), head: point(end) });
  }
  /** Selects from one paragraph into another, or whole cells. */
  selectOver(
    from: { readonly at: number; readonly offset: number },
    to: { readonly at: number; readonly offset: number },
    kind?: "cells",
  ) {
    this.caret = { ...to };
    this.#from = null;
    this.#over = { ...from, ...(kind && { kind }) };
    this.#isPlaced = true;
    const point = ({ at, offset }: { at: number; offset: number }) => {
      const { nodeId, paragraphId } = this.engine.port.paragraphs()[at]!;
      return { paragraphId: paragraphId ?? nodeId, offset };
    };
    const kinds = kind === undefined ? {} : { kind };
    this.session.setLocalSelection({ anchor: point(from), head: point(to), ...kinds });
  }
  #over: { readonly at: number; readonly offset: number; readonly kind?: "cells" } | null = null;
  /** What the editor asks for when someone types over that. */
  #writeOver(text: string) {
    const over = this.#over!;
    const [first, last] = [over, this.caret].toSorted((a, b) => a.at - b.at || a.offset - b.offset);
    const all = this.engine.port.paragraphs();
    const [firstId, secondId] = [all[first!.at]!.nodeId, all[last!.at]!.nodeId];
    const { length } = all[first!.at]!.text;
    const offset = over.kind === undefined ? first!.offset : 0;
    const [by, paragraphId] = [text.length, firstId];
    const ops: Array<Ops[number]> = [
      { op: "insertText", paragraphId, offset, text },
      { op: "deleteText", paragraphId, start: offset + by, end: length + by },
    ];
    if (over.kind === undefined)
      ops.push(
        { op: "deleteText", paragraphId: secondId, start: 0, end: last!.offset },
        { op: "joinParagraphs", firstId, secondId },
      );
    if (this.#does(...ops)) {
      this.#over = null;
      this.click(first!.at, offset + by);
      this.session.flushPendingJournals();
      return;
    }
    this.session.gateOperations(ops, BODY);
    // The cells stay selected as text.
    this.selectOver(over, this.caret);
  }
  /** Puts something in the place of what is selected, in the order the editor does it. */
  replace(at: number, start: number, end: number, text: string) {
    const paragraphId = this.engine.place(at);
    const isIn = this.#does(
      { op: "insertText", paragraphId, offset: start, text, bias: "right" },
      { op: "deleteText", paragraphId, start: start + text.length, end: end + text.length },
    );
    this.session.flushPendingJournals();
    return isIn;
  }
  /** Puts the cursor there. */
  click(at: number, offset: number) {
    this.caret = { at, offset };
    this.#over = null;
    this.#from = null;
    this.#isPlaced = true;
    const { nodeId, paragraphId } = this.engine.port.paragraphs()[at]!;
    const point = { paragraphId: paragraphId ?? nodeId, offset };
    this.session.setLocalSelection({ anchor: point, head: point });
  }
  /** Clicks there with the mouse, which the page hears first. */
  clickWithMouse(at: number, offset: number) {
    this.#field.dispatchEvent(new PageEvent("mousedown"));
    this.click(at, offset);
  }
  #select({ anchor, head }: Range) {
    const all = this.engine.port.paragraphs();
    const point = ({ blockId, offset }: Range["head"]) => {
      const at = all.findIndex(({ nodeId }) => nodeId === blockId);
      return { at, offset: Math.min(offset, all[at]?.text.length ?? 0) };
    };
    const [from, to] = [point(anchor), point(head)];
    if (from.at < 0 || to.at < 0) return;
    if (from.at !== to.at) this.selectOver(from, to);
    else if (from.offset !== to.offset) this.select(from.at, from.offset, to.offset);
    else this.click(to.at, to.offset);
  }
  /**
   * Turns a look on or off for all that is selected, as the editor does it: off if all of it has
   * that. Returns what the editor says of it. Its notices are in `notices`.
   */
  #look(localName: string) {
    this.#follow();
    const all = this.engine.port.paragraphs();
    const from = this.#over ?? { at: this.caret.at, offset: this.#from ?? this.caret.offset };
    const [first, last] = [from, this.caret].toSorted((a, b) => a.at - b.at || a.offset - b.offset);
    const spans = all.slice(first!.at, last!.at + 1).map(({ nodeId, text }, i, { length }) => ({
      paragraphId: nodeId,
      start: i === 0 ? first!.offset : 0,
      end: i === length - 1 ? last!.offset : text.length,
    }));
    const how = this.isSuggesting && {
      revision: { ...REVISION, author: this.session.identity.name },
    };
    const pieces = spans.flatMap((span) => runsIn(this.engine.pkg, span));
    const isOn = pieces.every(({ looks: own }) => own.includes(localName));
    // It says all of how each piece looks.
    const ops = pieces.map(({ looks: own, ...span }) => {
      const names = [...own.filter((name) => name !== localName), ...(isOn ? [] : [localName])];
      const properties = names.map((name) => ({ localName: name }));
      return { op: "setRunProperties", ...span, properties, ...how };
    });
    if (ops.length === 0) return { ok: true };
    return this.#ask(ops as never);
  }
  /** A command. The editor asks a second time about one when it may not, and says so. */
  #ask(ops: Ops): { readonly ok: boolean } {
    const isIn = this.#does(...ops);
    if (isIn) this.#carry(() => this.session.flushPendingJournals());
    else {
      const answer = this.session.gateOperations(ops, BODY);
      if (answer !== null && !/card/u.test(answer)) this.notices.push(answer);
    }
    return { ok: isIn };
  }
  /** What the editor said when it was not to do something. */
  readonly notices: string[] = [];
  /** A button above the page: `b`, `i` or `u`, or `center`. */
  button = (command: "b" | "i" | "u" | "center") => this.editor.exec({ type: `look ${command}` });
  /** A word from an input method. The browser writes it in the page before the editor knows. */
  compose = (type: `composition${"start" | "update" | "end"}`, data = "") => {
    const event = new Composition(type, { data });
    if (type === "compositionstart") this.#began = { ...this.caret, from: this.#from };
    this.#field.dispatchEvent(event);
    if (type !== "compositionupdate" || !event.isStopped) return;
    this.shown = data;
    // It takes the cursor along.
    const { at, offset, from } = this.#began;
    const { length } = this.engine.port.paragraphs()[at]!.text;
    this.click(at, Math.min(length, Math.min(offset, from ?? offset) + data.length));
  };
  #began: { at: number; offset: number; from: number | null } = { at: 0, offset: 0, from: null };
  /** What of such a word is in the page and not in the document. */
  shown = "";
  /** They compose a word that is there already. The browser selects it, and tells the editor later. */
  composeAgain(at: number, start: number, end: number) {
    this.#selected = () => this.select(at, start, end);
    const data = this.engine.port.paragraphs()[at]!.text.slice(start, end);
    this.compose("compositionstart", data);
    this.#began = { at, offset: end, from: start };
  }
  #selected: (() => void) | null = null;
  /** A key in another field of the same page. Returns whether that field got it. */
  pressElsewhere(key: string) {
    let had = false;
    const other = new Field((event) => {
      for (const listener of this.#listeners.get(event.type) ?? [])
        if (!event.isStopped) listener(event);
      had = !event.isStopped && !event.defaultPrevented;
    });
    other.dispatchEvent(new Keyboard("keydown", { key }));
    return had;
  }
  /** A letter that the editor has not put in yet. It does so with the next, or if asked something. */
  typeSoon(text: string) {
    this.#soon = text;
  }
  #soon = "";
  /** What the page shows has to be read anew. The editor puts such a letter in for that. */
  isChanged = false;
  #putIn() {
    this.#follow();
    const [text, { at, offset }] = [this.#soon, this.caret];
    this.#soon = "";
    if (text === "") return;
    const isIn = this.#does({
      op: "insertText",
      paragraphId: this.engine.place(at),
      offset,
      text,
    });
    if (isIn) this.click(at, offset + text.length);
  }
  /** Whether keys are suggestions. */
  isSuggesting = false;
  /** A key as the browser sends it. */
  press(key: string, how: { readonly ctrlKey?: true; readonly shiftKey?: true } = {}) {
    const isOn = this.#field.dispatchEvent(new Keyboard("keydown", { key, ...how }));
    if (how.ctrlKey || key === "Home") return void vi.advanceTimersByTime(0);
    const way = { Backspace: "Backward", Delete: "Forward" }[key];
    const inputType = way === undefined ? "insertText" : `deleteContent${way}`;
    const data = way === undefined ? key : null;
    if (isOn) this.#field.dispatchEvent(new Input("beforeinput", { data, inputType }));
    vi.advanceTimersByTime(0);
  }
  #dispatch(event: PageEvent) {
    for (const listener of this.#listeners.get(event.type) ?? [])
      if (!event.isStopped) listener(event);
    if (event.isStopped) return;
    const { key, ctrlKey } = event as PageEvent & { readonly key?: string; ctrlKey?: boolean };
    if (event.type === "keydown" && ctrlKey) {
      event.preventDefault();
      if (key === "z") this.session.undo();
      else this.#look(key!);
    }
    if (event.type === "keydown" && key === "Home") {
      this.#follow();
      this.select(this.caret.at, this.caret.offset, 0);
    }
    // It draws the page anew, and puts in what was composed if it heard of that.
    if (event.type === "input" || event.type === "compositionend") this.shown = "";
    const isWord = event.type === "compositionend" && event.data !== "";
    if (event.type !== "beforeinput" && !isWord) return;
    if (this.#over !== null) return void (event.data && this.#writeOver(event.data));
    this.#follow();
    const { at } = this.caret;
    const { nodeId: paragraphId, text } = this.engine.port.paragraphs()[at]!;
    // The page's cursor is never behind the text.
    const offset = Math.min(this.caret.offset, text.length);
    // One can select from either end.
    const from = this.#from ?? offset;
    const [start, end] = [Math.min(from, offset), Math.max(from, offset)];
    const [data, by] = [event.data ?? "", event.data?.length ?? 0];
    const how = this.isSuggesting && {
      revision: { ...REVISION, author: this.session.identity.name },
    };
    const ops: Array<Ops[number]> = [];
    if (data !== "") ops.push({ op: "insertText", paragraphId, offset: start, text: data, ...how });
    // What is selected goes after the letters came in front of it. Without that, the key deletes.
    const isKey = data === "" && start === end;
    const isAhead = isKey && event.inputType === "deleteContentForward";
    const first = isKey && !isAhead ? Math.max(0, offset - 1) : start;
    const last = isAhead ? Math.min(text.length, offset + 1) : end;
    if (first < last)
      ops.push({ op: "deleteText", paragraphId, start: first + by, end: last + by, ...how });
    if (ops.length === 0) return;
    if (this.#does(...ops)) {
      // The cursor goes past a letter that Delete only strikes.
      const { length } = this.engine.port.paragraphs()[at]!.text;
      this.click(at, isAhead ? last + length - text.length : first + by);
      this.#carry(() => this.session.flushPendingJournals());
    }
    // The editor asks a second time about one key when it may not.
    else this.session.gateOperations(ops, BODY);
  }

  #editor(): TestPage["editor"] {
    const items = () => reviewParts(this.engine.pkg).flatMap((part) => revisionItemsOf(part));
    const decide = (action: "accept" | "reject", keys: ReadonlyArray<string> | undefined) => {
      const batch = reviewBatch(this.engine.pkg, action, keys);
      if (batch === null) return { ok: false, code: "notFound" };
      if (this.session.gateOperations([], BODY) !== null) return { ok: false, code: "locked" };
      const { store } = this.engine;
      return this.#carry(() => store.transact(BODY, batch, { actorId: this.by }));
    };
    // A decision by number defaults to the body, even when another story reuses that number.
    const byId = (id: unknown) => {
      const { pkg } = this.engine;
      return revisionItemsOf(pkg.parts.get(pkg.mainDocumentPart)!).flatMap((item) =>
        item.addresses.some((each) => String(each.id) === String(id)) ? [reviewItemKey(item)] : [],
      );
    };
    return {
      getEditingMode: () => (this.isSuggesting ? "suggesting" : "editing"),
      exec: (command: Readonly<Record<string, unknown>> & { readonly type: string }) => {
        const action = command.type.startsWith("reject") ? "reject" : "accept";
        if (/AllRevisions$/u.test(command.type)) return decide(action, undefined);
        if (/Revision$/u.test(command.type)) return decide(action, byId(command.id));
        if (command.type === "resolveAllReviewChanges")
          return decide(command.action as "accept", command.keys as string[] | undefined);
        if (command.type === "setSelection") this.#select(command["range"] as Range);
        const paragraphId = this.engine.place(this.caret.at);
        const middle = [{ localName: "jc", attributes: { val: "center" } }];
        if (command.type === "look center")
          return this.#ask([
            { op: "setParagraphProperties", paragraphId, properties: middle },
          ] as never);
        if (command.type.startsWith("look ")) return this.#look(command.type.slice(5));
        if (command.type !== "addComment") return { ok: true };
        return this.session.gateOperations([], BODY) === null
          ? { ok: true }
          : { ok: false, code: "locked" };
      },
      acceptReviewItem: (key: string) => decide("accept", [key]),
      rejectReviewItem: (key: string) => decide("reject", [key]),
      getReviewItems: () =>
        items().map((item) => ({ key: reviewItemKey(item), kind: "revision", item })),
      getSelectionRange: (): Range => {
        const head = { blockId: this.engine.place(this.caret.at), offset: this.caret.offset };
        if (this.#over !== null) {
          const { at, offset } = this.#over;
          return { anchor: { blockId: this.engine.place(at), offset }, head };
        }
        return { anchor: { ...head, offset: this.#from ?? head.offset }, head };
      },
      can: () => {
        this.#putIn();
        return true;
      },
      snapshot: () => {
        if (this.isChanged) this.#putIn();
        this.isChanged = false;
      },
      surface: {
        flushPendingInput: () => {
          this.#putIn();
          this.session.flushPendingJournals();
        },
      },
    };
  }
}

/** The ways a person can say yes or no to what they see. */
export const DECISIONS: Readonly<
  Record<string, (page: TestPage, way: "accept" | "reject", keys: ReadonlyArray<string>) => unknown>
> = {
  "on its card": ({ editor }, way, [key]) => editor[`${way}ReviewItem`](key!),
  "by its number": ({ editor, engine }, way) =>
    editor.exec({
      type: `${way}Revision`,
      id: valueOf([...elements(engine.pkg, "del"), ...elements(engine.pkg, "ins")][0]!, "id"),
    } as { type: string }),
  "with keys": ({ editor }, action, keys) =>
    editor.exec({ type: "resolveAllReviewChanges", action, keys } as { type: string }),
  "to all": ({ editor }, way) => editor.exec({ type: `${way}AllRevisions` }),
};
/** What someone reads who opens the saved file. */
export const inFile = ({ pkg }: TestServer) => marked(reopened(pkg));

// Keep each deterministic simulation within the normal test deadline on shared CI runners.
// A failing range can be replayed with FIRST and SEEDS.
export function seedRanges(count: number, batchSize: number) {
  const start = Number(process.env["FIRST"] ?? 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error("FIRST and SEEDS must be integers with SEEDS > 0");
  }
  return Array.from({ length: Math.ceil(count / batchSize) }, (_, index) => {
    const first = start + index * batchSize;
    const end = Math.min(first + batchSize, start + count);
    return { first, end };
  });
}

/** Ada beside the server, and Ben in a page. */
export function desk(lines: ReadonlyArray<string> | Uint8Array) {
  const server = new TestServer(lines instanceof Uint8Array ? lines.slice() : smallFile(lines));
  const ada = new TestWindow(server, "ada");
  const ben = new TestPage(server, "ben");
  const wait = (ms: number) => {
    vi.advanceTimersByTime(ms);
    server.clock += ms;
    server.room.turns.tick();
  };
  /** Ada does something. She gives the turn away as soon as someone wants it. */
  const does = (act: () => unknown) => {
    vi.advanceTimersByTime(PAUSE_MS);
    ada.take();
    act();
    ada.push();
  };
  /** Ada goes on writing: whoever wants the turn waits, until she pauses. */
  const writes = () => {
    const { hear } = Object.getPrototypeOf(ada) as TestWindow;
    does(() => {});
    let isWanted = false;
    ada.hear = (word) => {
      if ("give" in word) isWanted = true;
      else hear.call(ada, word);
    };
    return () => {
      ada.hear = hear;
      if (isWanted) ada.hear({ give: { patient: false, waited: 0 } });
    };
  };
  return { server, ada, ben, wait, does, writes };
}

/** The same, while Ada writes. When she `gives` the turn, Ben has it at once. When she
 * `ends`, what he did then has also gone in. */
export function writing(lines: ReadonlyArray<string>) {
  const all = desk(lines);
  const pauses = all.writes();
  let isWriting = true;
  const rest = async (ms = PAUSE_MS + 10) => {
    if (isWriting) all.server.room.turns.hear(all.ada.by, { busy: true });
    all.wait(ms);
    await vi.advanceTimersByTimeAsync(0);
    all.ben.go();
    await vi.advanceTimersByTimeAsync(0);
  };
  const gives = () => {
    isWriting = false;
    pauses();
    for (let i = 0; i < 3; i += 1) all.ben.go();
  };
  const ends = async () => {
    gives();
    for (let i = 0; i < 3; i += 1) await rest();
  };
  return { ...all, rest, ends, gives };
}
