import {
  createCollaborationDocumentPort,
  type CollaborationDocumentPort,
} from "@docx-editor.dev/core/collaboration/replication";
import {
  addPackageComment,
  ensureHyperlinkRelationship,
  ensureListDefinition,
  extractFragmentPackage,
  type OoxmlPackage,
  planRevisionBatch,
  resolveHeaderFooterPartsBySection,
  resolveNotesPart,
  type TreeTransactionContext,
  TreePackageStore,
  writeOoxmlPackage,
} from "@docx-editor.dev/core/store";

import { differences } from "../word/compare.ts";
import { openWord } from "../word/open.ts";
import { attributeOf } from "../word/props.ts";
import { isText, type WordElement, type WordNode, type WordPackage } from "../word/tree.ts";
import { smallFile } from "../testPeers.ts";
import { type Change, type Entry, isChange } from "./change.ts";
import { WordRoom } from "./room.ts";
import type { Mode } from "./suggestions.ts";
import type { TurnAnswer, TurnWord } from "./turns.ts";
import { type Blocked, type WordLeft, WordWindow } from "./window.ts";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const rootOf = (pkg: WordPackage, name = pkg.mainDocumentPart) =>
  pkg.parts.get(name)!.root as unknown as WordElement;
export const lettersIn = (node: WordNode): string =>
  isText(node) ? node.value : node.children.map(lettersIn).join("");
/** Every element of this name, in all parts or in one node. */
export function elements(from: WordPackage | WordNode, name: string): WordElement[] {
  const all = (node: WordNode): WordElement[] =>
    isText(node) ? [] : [...(node.localName === name ? [node] : []), ...node.children.flatMap(all)];
  if (!("parts" in from)) return all(from);
  return [...from.parts].flatMap(([part]) =>
    part.endsWith(".rels") ? [] : all(rootOf(from, part)),
  );
}
export const valueOf = attributeOf;
/** The document as a file that is written and opened again. */
export const reopened = (pkg: WordPackage) => openWord(writeOoxmlPackage(pkg as OoxmlPackage));

/** What a window needs of a server. */
export interface Served {
  clock: number;
  readonly file: Uint8Array;
  readonly windows: TestWindow[];
  readonly room: {
    readonly log: ReadonlyArray<Entry>;
    name(person: string, isAgent?: boolean): string;
    submit(change: Change, by: string): unknown;
    readonly turns: {
      hear(by: string, answer: TurnAnswer): void;
      leave(by: string): void;
    };
  };
}
/** The server: one room, and a list that is all it keeps. */
export class TestServer implements Served {
  clock = 0;
  room: WordRoom;
  readonly file: Uint8Array;
  readonly windows: TestWindow[] = [];
  constructor(file: Uint8Array) {
    this.file = file;
    this.room = this.#start([]);
  }
  #start = (log: WordRoom["log"]) =>
    new WordRoom(
      openWord(this.file),
      log,
      (by, word) => this.windows.find((each) => each.by === by)?.hear(word),
      () => this.clock,
    );
  get taken() {
    return this.room.log.filter(isChange);
  }
  get pkg() {
    return this.room.tree.pkg;
  }
  /** It stops, and starts again from its list. */
  restart() {
    this.room = this.#start(copy(this.room.log));
    for (const each of this.windows) each.turn = null;
  }
}

const picture = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

type Op = Parameters<Parameters<Parameters<TreePackageStore["transact"]>[1]>[0]["apply"]>[0];
type Scope = Parameters<TreePackageStore["transact"]>[0];
const BODY: Scope = { kind: "body" };
export const REVISION = { author: "Ada", date: "2026-12-24T12:00:00Z" };

/** The same stories as the editor's session, counting inherited headers and footers once. */
export function reviewParts(pkg: WordPackage) {
  const parts = new Set([pkg.parts.get(pkg.mainDocumentPart)!]);
  for (const { headers, footers } of resolveHeaderFooterPartsBySection(pkg))
    for (const part of [...headers.values(), ...footers.values()]) parts.add(part);
  for (const kind of ["footnote", "endnote"] as const) {
    const part = resolveNotesPart(pkg, kind);
    if (part) parts.add(part);
  }
  return [...parts];
}

/** The editor plans per story, then applies every plan in one package transaction. A bare
 * acceptAllRevisions or rejectAllRevisions store operation only decides its own part. */
export function reviewBatch(
  pkg: WordPackage,
  action: "accept" | "reject",
  keys?: ReadonlyArray<string>,
) {
  const plans = reviewParts(pkg).flatMap((part) => {
    const { ops } = planRevisionBatch(part, action, keys, undefined, {
      countRemaining: false,
      explicit: keys !== undefined,
    });
    return ops.length === 0 ? [] : [{ part, ops }];
  });
  if (plans.length === 0) return null;
  return (context: TreeTransactionContext) => {
    for (const { part, ops } of plans)
      for (const op of ops)
        if (part.name === pkg.mainDocumentPart) context.apply(op);
        else context.applyTo(part.name, op);
  };
}

/** An engine with a window on it, and the way to the server and back. */
export class TestWindow {
  readonly by: string;
  readonly store: TreePackageStore;
  readonly port: CollaborationDocumentPort;
  readonly window: WordWindow;
  /** Why changes of this window did not go in. */
  readonly why: string[] = [];
  /** What the person was told. */
  readonly told: Blocked[] = [];
  readonly #server: Served;
  #seen: number;
  #mode: Mode = "direct";
  #isBusy = false;
  turn: number | null = null;
  readonly #out: Change[] = [];

  constructor(
    server: Served,
    person: string,
    left: ReadonlyArray<WordLeft> = [],
    by = server.room.name(person, person === "agent"),
  ) {
    this.by = by;
    this.#server = server;
    const opening = openWord(server.file);
    this.store = new TreePackageStore(opening, opening.parts.get(opening.mainDocumentPart)!);
    this.port = createCollaborationDocumentPort(this.store, { documentId: "d" });
    this.window = new WordWindow({
      by: this.by,
      opening,
      log: copy(server.room.log),
      left: copy(left),
      port: this.port,
      send: (change) => this.#out.push(copy(change)),
      turn: () => this.turn,
      mode: () => this.#mode,
      isBusy: () => this.#isBusy,
      onBlocked: (why) => this.told.push(why),
    });
    this.#seen = server.room.log.length;
    server.windows.push(this);
    if (this.window.pending.length > 0) this.take();
  }
  hear(word: TurnWord) {
    if ("turn" in word) {
      this.pull();
      this.turn = word.turn;
      this.window.resend();
    } else if ("give" in word) {
      // Nobody here pauses: whoever wants it gets it.
      const { turn } = this;
      this.push();
      this.turn = null;
      this.#server.room.turns.hear(this.by, { gave: turn! });
    }
  }
  /** Gets the turn, with all that came before. */
  take() {
    if (this.turn === null) this.#server.room.turns.hear(this.by, { ask: { patient: false } });
    this.pull();
  }
  /** Its line breaks, with all that is on it, for longer than the server waits. */
  cut() {
    this.window.flush();
    this.#out.length = 0;
    this.turn = null;
    this.#server.room.turns.leave(this.by);
    this.#server.clock += 5000;
  }
  get pkg() {
    return this.store.currentPackage();
  }
  get texts() {
    return this.port.paragraphs().map(({ text }) => text);
  }
  get drafts() {
    return this.window.drafts.map(({ text }) => text);
  }
  readonly place = (at: number) => this.port.paragraphs()[at]!.nodeId;

  push() {
    this.window.flush();
    for (const change of this.#out.splice(0)) this.#server.room.submit(change, this.by);
  }
  sync() {
    this.push();
    this.pull();
  }
  pull() {
    const news = this.#server.room.log.slice(this.#seen);
    this.#seen = this.#server.room.log.length;
    for (const entry of news)
      if ("refused" in entry && this.window.pending.some(({ id }) => id === entry.refused))
        this.why.push(entry.why);
    if (news.length > 0) this.window.receive(copy(news));
  }
  #isWithout = false;
  /** What the person does in here reaches the document before the turn does. */
  without(run: () => void) {
    this.#isWithout = true;
    run();
    this.#isWithout = false;
  }
  step(way: "undo" | "redo") {
    this.take();
    return this.window.step(way);
  }
  /** Something the person does. It takes the turn first. */
  act(run: () => boolean, mode: Mode = "direct") {
    if (!this.#isWithout) this.take();
    this.#mode = mode;
    const ok = run();
    this.window.flush();
    this.#mode = "direct";
    return ok;
  }

  op(ops: Op | ReadonlyArray<Op>, scope = BODY, group?: symbol): boolean {
    const all = Array.isArray(ops) ? (ops as ReadonlyArray<Op>) : [ops as Op];
    const options = { actorId: this.by, ...(group && { historyGroup: group }) };
    const only = all.length === 1 ? all[0] : undefined;
    if (
      scope.kind === "body" &&
      (only?.op === "acceptAllRevisions" || only?.op === "rejectAllRevisions") &&
      only.siteNodeIds === undefined &&
      only.scopeRootId === undefined
    ) {
      return this.act(() => {
        const batch = reviewBatch(this.pkg, only.op === "acceptAllRevisions" ? "accept" : "reject");
        return batch !== null && this.store.transact(scope, batch, options).ok;
      }, "decide");
    }
    const mode = all.some(({ op }) => /^(?:accept|reject)/u.test(op))
      ? "decide"
      : all.some((op) => "revision" in op && op.revision)
        ? "suggest"
        : "direct";
    return this.act(
      () =>
        this.store.transact(
          scope,
          (context) => {
            this.window.willWrite(all);
            for (const op of all) context.apply(op);
          },
          options,
        ).ok,
      mode,
    );
  }
  life = (op: Parameters<TreePackageStore["applyLifecycleOp"]>[0]): boolean =>
    this.act(() => this.store.applyLifecycleOp(op, { actorId: this.by }).ok);
  type = (at: number, text: string, offset = 0) =>
    this.op({ op: "insertText", paragraphId: this.place(at), text, offset });
  erase = (at: number, start: number, end: number) =>
    this.op({ op: "deleteText", paragraphId: this.place(at), start, end });
  replace = (at: number, start: number, end: number, text: string) =>
    this.op([
      { op: "deleteText", paragraphId: this.place(at), start, end },
      { op: "insertText", paragraphId: this.place(at), text, offset: start },
    ]);
  /** The same with tracking on. */
  propose(at: number, start: number, end: number, text: string, author = REVISION.author) {
    const more = { paragraphId: this.place(at), revision: { ...REVISION, author } };
    return this.op([
      ...(end > start ? [{ op: "deleteText", start, end, ...more } as const] : []),
      { op: "insertText", text, offset: end, ...more },
    ]);
  }
  split = (at: number, offset: number) =>
    this.op({ op: "splitParagraph", paragraphId: this.place(at), offset });
  join = (at: number) =>
    this.op({ op: "joinParagraphs", firstId: this.place(at), secondId: this.place(at + 1) });
  /** The engine reads a picture first, so this takes a while. */
  async picture(at: number) {
    this.take();
    this.#isBusy = true;
    const { ok } = await this.store.insertImage({ kind: "body" }, {
      paragraphId: this.place(at),
      offset: 0,
      bytes: picture,
      mime: "image/png",
      widthPoints: 20,
      heightPoints: 20,
      decodePort: { decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }) },
      expectedPackageRevision: this.store.packageRevision,
      actorId: this.by,
    } as never);
    this.#isBusy = false;
    this.window.flush();
    return ok;
  }
  table = (at: number) =>
    this.op({
      op: "insertTable",
      beforeParagraphId: this.place(at),
      rows: 2,
      cols: 2,
      columnWidthTwips: 2000,
    });
  footnote = (at: number, offset: number) =>
    this.life({ op: "insertNote", noteKind: "footnote", paragraphId: this.place(at), offset });
  /** Writes in the note with this place among the marks in the text. */
  noteText(mark: number, text: string) {
    const id = valueOf(elements(this.pkg, "footnoteReference")[mark]!, "id");
    const note = elements(this.pkg, "footnote").find(
      (each) => valueOf(each, "id") === id && each.children.length > 0,
    )!;
    const paragraphId = elements(note, "p")[0]!.id;
    return this.op({ op: "insertText", paragraphId, text, offset: 0 }, {
      kind: "notesPart",
      noteKind: "footnote",
    } as Scope);
  }
  comment(at: number, text: string, replyToCommentId?: string) {
    const anchor = { paragraphId: this.place(at), start: 0, end: 1 };
    const reply = replyToCommentId === undefined ? {} : { replyToCommentId };
    const comment = { anchor, author: this.by, date: REVISION.date, text, actorId: this.by };
    return this.act(() => addPackageComment(this.store, { ...comment, ...reply }, BODY).ok);
  }
  header = (variant: "default" | "first") =>
    this.life({ op: "createHeaderFooter", sectionIndex: 0, kind: "header", variant });
  unheader = () =>
    this.life({
      op: "deleteHeaderFooter",
      sectionIndex: 0,
      kind: "header",
      variant: "default",
    });
  headerText(text: string) {
    const rId = valueOf(elements(this.pkg, "headerReference")[0]!, "id")!;
    const paragraphId = elements(elements(this.pkg, "hdr")[0]!, "p")[0]!.id;
    return this.op({ op: "insertText", paragraphId, text, offset: 0 }, {
      kind: "headerFooter",
      rId,
    } as Scope);
  }
  list(at: number, kind: "bullet" | "ordered") {
    const paragraphId = this.place(at);
    return this.act(
      () =>
        this.store.transact(
          BODY,
          (context) => {
            let numId: string | undefined;
            context.applyPackage((pkg) => {
              const made = ensureListDefinition(pkg, kind);
              numId = made?.numId;
              return made?.pkg ?? pkg;
            });
            context.apply({
              op: "setListNumbering",
              paragraphId,
              numId: numId!,
              level: 0,
            });
          },
          { actorId: this.by },
        ).ok,
    );
  }
  link(at: number, url: string) {
    const paragraphId = this.place(at);
    return this.act(
      () =>
        this.store.transact(
          BODY,
          (context) => {
            let relationshipId: string | undefined;
            context.applyPackage((pkg) => {
              const made = ensureHyperlinkRelationship(pkg, url) as {
                pkg: OoxmlPackage;
                relationshipId?: string;
                id?: string;
              } | null;
              relationshipId = made?.relationshipId ?? made?.id;
              return made?.pkg ?? pkg;
            });
            context.apply({
              op: "insertHyperlink",
              paragraphId,
              start: 0,
              end: 2,
              relationshipId: relationshipId!,
            });
          },
          { actorId: this.by },
        ).ok,
    );
  }
  /** Takes the start of a paragraph and puts it into another, as a drag does. */
  drag(from: number, end: number, to: number, at = 0) {
    const [source, target] = [this.place(from), this.place(to)];
    const got = extractFragmentPackage(this.pkg, {
      partName: this.pkg.mainDocumentPart,
      paragraphIds: [source],
      startOffset: 0,
      endOffset: end,
      coveredParagraphIds: [],
      fullyCoveredBlockIds: [],
      lastMarkCovered: false,
    });
    if (!got.ok) return false;
    this.take();
    const historyGroup = Symbol("drag");
    const options = { actorId: this.by, historyGroup };
    const cut = { op: "deleteText", paragraphId: source, start: 0, end } as const;
    if (!this.store.transact(BODY, (context) => void context.apply(cut), options).ok) return false;
    const { ok } = this.store.applyFragmentPaste(BODY, {
      paragraphId: target,
      offset: at,
      fragmentBytes: got.bytes,
      lastMarkCovered: false,
      actorId: this.by,
      historyGroup,
    });
    this.window.flush();
    return ok;
  }
}

/** Two people with the same small document, and everything sent both ways. */
export function pair(lines: ReadonlyArray<string> = ["10 mg", "B"]) {
  const server = new TestServer(smallFile(lines));
  const [a, b] = [new TestWindow(server, "ada"), new TestWindow(server, "ben")];
  const go = () => {
    const waits = () => server.windows.some(({ window }) => window.pending.length > 0);
    for (let i = 0; i < 4 || (waits() && i < 20); i += 1) {
      for (const each of server.windows) each.push();
      for (const each of server.windows) each.pull();
    }
    server.clock += 5000;
  };
  /** What makes the server's copy and either window's differ; nothing should. */
  const apart = () =>
    [a, b].flatMap(({ pkg }) => [...differences(server.pkg, pkg), ...differences(pkg, server.pkg)]);
  return { server, a, b, go, apart };
}
