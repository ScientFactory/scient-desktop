import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import {
  boxCells,
  type CellBox,
  type CellPoint,
  type Refusal,
  type SaveProblem,
  type SheetCommand,
  type SheetNote,
  type SheetResult,
  standing,
  unsavedAfter,
} from "@scientfactory/scient-sheets";
import * as Schema from "effect/Schema";
import type { SheetMethods } from "~/components/files/office/sheet-protocol";
import type { createWorkerClient } from "~/components/files/office/worker-rpc";

import { randomUUID } from "~/lib/utils";
import { officeRevision, saveOfficeFile } from "../office/saveOfficeFile";
import { type DraftState, type OutsideChanges, type SheetDraft, sheetDrafts } from "./sheetDrafts";
import { savedNotes } from "./savedNotes";
import type { KeptEdits } from "./sheetEditProtocol";
import type { SheetGridHandle } from "./sheetGrid";

type Engine = ReturnType<typeof createWorkerClient<SheetMethods>>;
type OpenInput = SheetMethods["open"]["input"];
type OpenOutput = SheetMethods["open"]["output"];

export interface SheetFile {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

/** What to do with kept edits when the file changed since. */
export type Resolve = "ask" | "keep" | "discard";

export type SheetMessage =
  /** The check before saving found this, so the file was left alone. */
  | { readonly kind: "stopped"; readonly problem: SaveProblem; readonly more: number }
  | { readonly kind: "failed"; readonly text: string }
  /** The server kept what it found, for the person to look at. */
  | { readonly kind: "recovery"; readonly text: string }
  /** No answer came, so the file may or may not hold the edits. Saving again settles it. */
  | { readonly kind: "unconfirmed"; readonly text: string }
  /** Cells changed in the file too. Those entered here are what is shown. */
  | ({ readonly kind: "clashes"; readonly refused?: Refusal | undefined } & OutsideChanges)
  /** These edits have no sure place in the changed file, so none was brought there. */
  | {
      readonly kind: "unplaced";
      readonly cells: readonly string[];
      /** What changed in the file and is in the way, as far as it comes down to single cells. */
      readonly changed: readonly string[];
      readonly refused?: Refusal | undefined;
    }
  | {
      readonly kind: "refused";
      readonly cell: string;
      readonly reason: string;
      readonly more: number;
      readonly titles?: readonly string[];
    }
  /** `also` is what there was to say besides. It comes up once this is dismissed. */
  | { readonly kind: "unkept"; readonly also?: SheetMessage | undefined }
  /** The draft store did not answer on opening. It may hold edits of this file. */
  | { readonly kind: "unread" }
  /** Saved, but nothing on this computer could be told so. */
  | { readonly kind: "leftover" };

export interface SheetState {
  /** `reading`: Scient cannot edit this workbook. `elsewhere`: another window is editing it. */
  readonly mode: "opening" | "editing" | "reading" | "elsewhere";
  /** Whether typing may change the workbook now. While kept edits wait for a decision, it may not. */
  readonly editable: boolean;
  /** The grid of the sheet on show. */
  readonly grid: SheetGridHandle | undefined;
  readonly dirty: boolean;
  /** Whether a cell holds typing that is not entered yet. */
  readonly typing: boolean;
  readonly saving: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The file changed outside this window, and there are edits it does not have. */
  readonly changed: boolean;
  readonly message: SheetMessage | undefined;
  /** Whether there are edits that only this window has. */
  readonly unkept: boolean;
  readonly notes: { readonly sheet: number; readonly list: readonly SheetNote[] } | undefined;
  /** Whether the column of the selected cell is kept as text. */
  readonly marked: boolean;
  /** Counts the changes to the workbook. */
  readonly version: number;
}

const opening: SheetState = {
  mode: "opening",
  editable: false,
  grid: undefined,
  dirty: false,
  typing: false,
  saving: false,
  canUndo: false,
  canRedo: false,
  changed: false,
  message: undefined,
  unkept: false,
  notes: undefined,
  marked: false,
  version: 0,
};

const isOfficeSaveError = Schema.is(OfficeSaveError);
const digitsOfYear = new Intl.DateTimeFormat("en-US", { year: "numeric", calendar: "gregory" });

interface Unstored {
  readonly owner: string;
  /** The session whose draft the store may still have. This one is newer. */
  readonly over: unknown;
  /** Drafts it took the place of, by their `by`. The store may have the last that it could take. */
  readonly before: readonly string[];
  readonly draft: SheetDraft;
}
/**
 * What the draft store should hold for a file but could not take, for when the file is opened again in this window.
 * One without unsaved edits stands for a draft that should be gone.
 */
const unstored = new Map<string, Unstored>();
/** What documents of each file still have to do after they were closed. */
const closing = new Map<string, Promise<void>>();

/**
 * One project workbook open for editing: its edits, the copy of them kept on this computer, and saving. The workbook
 * itself is in the worker; this outlives a worker that has to be started again.
 */
export class SheetDocument {
  private state = opening;
  private readonly listeners = new Set<() => void>();
  private readonly key: string;

  private engine: Engine | undefined;
  private base: ArrayBuffer;
  private draft: DraftState;
  private commands: SheetCommand[] = [];
  /** Whether the draft store holds this session, so that an edit only has to be added. */
  private kept = false;
  private keeping: Promise<void> = Promise.resolve();
  private loading: Promise<void> | undefined;
  private closed = false;
  private unlock: (() => void) | undefined;
  /** Bytes sent without a known answer. The same ones go again before anything newer. */
  private attempt:
    | {
        readonly bytes: Uint8Array;
        readonly revision: string;
        readonly mutationId: string;
        readonly count: number;
        /** Whether the server already answered this once without knowing. */
        readonly again?: boolean;
      }
    | undefined;

  private navigate: ((sheet: number, box: CellBox) => void) | undefined;

  private readonly original: ArrayBuffer;
  private readonly file: SheetFile;
  private readonly resolve: Resolve;

  private readonly store: typeof saveOfficeFile;

  constructor(original: ArrayBuffer, file: SheetFile, resolve: Resolve, store = saveOfficeFile) {
    this.store = store;
    this.original = original;
    this.file = file;
    this.resolve = resolve;
    this.base = original;
    this.key = JSON.stringify([file.environmentId, file.cwd, file.relativePath]);
    this.draft = {
      by: randomUUID(),
      revision: "",
      saved: 0,
      locale: window.desktopBridge?.getSystemLocale() ?? navigator.language,
      year: Number(digitsOfYear.format()),
    };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = () => this.state;

  private update(change: Partial<Omit<SheetState, "editable">>) {
    const next = { ...this.state, ...change };
    this.state = { ...next, editable: next.mode === "editing" && !this.undecided };
    for (const listener of this.listeners) listener();
  }

  private shown = false;
  readonly attach = (grid: SheetGridHandle) => {
    // Opened by Keep or Discard, whose button is gone. The keys, Save's among them, belong to the cells again.
    if (!this.shown && this.resolve !== "ask") {
      const now = grid.root.ownerDocument.activeElement;
      if (!now?.matches("input, textarea, [contenteditable]"))
        grid.root.focus({ preventScroll: true });
    }
    this.shown = true;
    this.update({ grid });
    return () => {
      if (this.state.grid === grid) this.update({ grid: undefined });
    };
  };
  /** `navigate` shows another sheet, with these cells selected. */
  onNavigate(navigate: (sheet: number, box: CellBox) => void) {
    this.navigate = navigate;
  }

  /** The draft of an earlier version of the file, untouched until someone says what to do with it. */
  private undecided: KeptEdits | undefined;
  /** Whether the grid must stay as it is, sizes included, because nothing done to it could be kept. */
  get waits(): boolean {
    return this.undecided !== undefined;
  }

  /** Tells the drafts of this session from those of any other. */
  private readonly owner = randomUUID();

  /** Opens the workbook in a new worker, with the edits it should have. */
  async open(engine: Engine, input: OpenInput, signal: AbortSignal): Promise<OpenOutput> {
    this.closed = false;
    this.engine = engine;
    // The view this one replaces may still be putting its edits away.
    await closing.get(this.key);
    signal.throwIfAborted();
    const free = await this.lock(signal);
    signal.throwIfAborted();
    if (!free) {
      this.update({ mode: "elsewhere" });
      return engine.call("open", input, { transfer: [input.bytes], signal });
    }
    // Another session had the file in the meantime, so what is known here of its draft is out of date.
    if (this.loading && !(await sheetDrafts.owned(this.key, this.owner).catch(() => true)))
      this.loading = undefined;
    await (this.loading ??= this.load());
    signal.throwIfAborted();
    const { locale, year } = this.draft;
    const edit = { original: this.base.slice(0), locale, year };
    const value = await engine.call(
      "open",
      { ...input, edit },
      { transfer: [input.bytes, edit.original], signal },
    );
    if (!value?.editable) {
      this.update({ mode: "reading" });
      return value;
    }
    if (this.undecided && this.resolve === "keep") {
      const kept = this.undecided;
      const { carried, layout, ...can } = await engine.call("carry", kept, { signal });
      const [refused] = carried.refused;
      if (!carried.ok) {
        const { cells, changed } = carried;
        const message = { kind: "unplaced", cells, changed, refused } as const;
        this.update({ mode: "editing", message });
        return value;
      }
      const { clashes, titles } = carried;
      const before = this.draft.outside;
      const cells = [...new Set([...(before?.cells ?? []), ...clashes])];
      const outside = {
        cells,
        titles: [...new Set([...(before?.titles ?? []), ...titles])].filter(
          (one) => !cells.includes(one),
        ),
      };
      const told = outside.cells.length > 0 || outside.titles.length > 0;
      this.undecided = undefined;
      this.outdated = true;
      this.commands = [...carried.commands];
      const lasting = told && this.commands.length > 0;
      this.draft = {
        ...this.draft,
        outside: lasting ? { ...outside, edits: this.commands.length } : undefined,
      };
      if (this.commands.length > 0) await this.keepAll();
      else await this.drop();
      this.update({
        ...can,
        mode: "editing",
        changed: false,
        dirty: this.unsaved,
        message: this.afterStorage(
          told && (outside.cells.length > 0 || !refused)
            ? { kind: "clashes", ...outside, refused }
            : refused && {
                kind: "refused",
                ...refused,
                more: carried.refused.length - 1,
                titles: outside.titles,
              },
        ),
      });
      return { ...value, layout: { ...layout, info: value.layout.info } };
    }
    if (this.commands.length === 0) {
      this.update({ mode: "editing", dirty: false, canUndo: false, canRedo: false });
      return value;
    }
    const again = await engine.call("replay", { commands: this.commands }, { signal });
    if (again.ran.length !== this.commands.length) {
      this.commands = [...again.ran];
      // The save that was sent holds other edits than the first of these.
      this.before = [...this.before, this.draft.by];
      this.draft = { ...this.draft, by: randomUUID(), sent: undefined };
      await this.keepAll();
    }
    const [refused] = again.refused;
    this.update({
      mode: "editing",
      canUndo: again.canUndo,
      canRedo: again.canRedo,
      dirty: this.unsaved,
      message: this.afterStorage(
        refused
          ? { kind: "refused", ...refused, more: again.refused.length - 1 }
          : (this.state.message ?? this.told),
      ),
    });
    return { ...value, layout: { ...again.layout, info: value.layout.info } };
  }

  /** That edits are not kept comes first, whatever else there is to say. */
  private afterStorage(message: SheetMessage | undefined): SheetMessage | undefined {
    const now = this.state.message;
    if (now?.kind !== "unkept" || message === now) return message;
    return { ...now, also: message };
  }

  /** What else changed in the file, while an edit brought there is in force. One undone for good tells nothing. */
  private get told(): SheetMessage | undefined {
    const { outside } = this.draft;
    if (!outside) return undefined;
    const { cells, titles, edits } = outside;
    const brought = new Set(this.commands.slice(0, edits));
    const inForce = standing(this.commands).some((command) => brought.has(command));
    return inForce ? { kind: "clashes", cells, titles } : undefined;
  }

  private async load() {
    const revision = await officeRevision(new Uint8Array(this.original));
    const { locale, year } = this.draft;
    const fresh = { by: randomUUID(), revision, saved: 0, locale, year };
    const stored = await sheetDrafts.claim(this.key, this.owner).catch(() => undefined);
    // A window that had the file since then left what it did there, and that goes first.
    const left = unstored.get(this.key);
    const live = !stored?.draft || stored.last === left?.over ? left?.draft : undefined;
    const found = live ?? (stored?.draft && savedNotes.applied(this.key, stored.draft));
    this.over = stored ? this.owner : left?.over;
    this.before = (live && left?.before) ?? [];
    this.filled = !stored || stored.draft !== undefined;
    if (!this.filled) savedNotes.clear(this.key);
    const { owner, over, before } = this;
    if (live) unstored.set(this.key, { owner, over, before, draft: live });
    this.draft = fresh;
    this.base = this.original;
    this.commands = [];
    this.kept = false;
    this.outdated = false;
    this.attempt = undefined;
    this.undecided = undefined;
    this.update({ changed: false, unkept: false });
    if (!found) {
      if (!stored) this.update({ message: { kind: "unread" } });
      return;
    }
    const { sent } = found.state;
    // A save that arrived, though its answer did not.
    const state =
      sent?.revision === revision
        ? {
            ...found.state,
            revision,
            saved: sent.count,
            sent: undefined,
            changed: undefined,
            outside: undefined,
          }
        : found.state;
    const changed = state.changed === true || state.revision !== revision;
    const unsaved = changed
      ? unsavedAfter(found.commands, state.saved)
      : found.commands.length > state.saved;
    if (!unsaved || this.resolve === "discard") {
      this.before = [...before, found.state.by];
      await this.drop();
      if (this.leftover) this.update({ message: { kind: "leftover" } });
      return;
    }
    if (!changed) {
      this.base = found.base;
      this.commands = [...found.commands];
      this.kept = !live;
      if (live) {
        this.draft = state;
        await this.keepAll();
      } else if (state === found.state) this.draft = state;
      else await this.setDraft(state);
      return;
    }
    this.draft = { ...fresh, outside: state.outside };
    this.undecided = {
      from: { original: found.base, locale: state.locale, year: state.year },
      commands: found.commands,
      saved: state.saved,
    };
    const known = { ...state, changed: true };
    if (live) {
      const draft = { ...live, state: known };
      const kept = await this.begin(draft).catch(() => false);
      if (kept) this.forget();
      else this.update({ message: { kind: "unkept" }, unkept: true });
    } else if (!state.changed)
      await sheetDrafts.update(this.key, this.owner, known).catch(() => false);
    this.before = [...this.before, found.state.by];
    this.update({ changed: true });
  }

  /** The workbook with the edits that wait for a decision in it, for the person to keep beside the changed file. */
  async mine(): Promise<Uint8Array<ArrayBuffer> | undefined> {
    if (!this.engine || !this.undecided) return undefined;
    try {
      const outcome = await this.engine.call("mine", this.undecided);
      if (outcome.ok) return outcome.bytes;
      this.stopped(outcome.problems);
    } catch (cause) {
      this.update({ message: { kind: "failed", text: textOf(cause) } });
    }
    return undefined;
  }

  private stopped([problem = { part: "", what: "" }, ...more]: readonly SaveProblem[]) {
    this.update({ message: { kind: "stopped", problem, more: more.length } });
  }

  /** One window edits a file at a time, so that the edits kept for it are never mixed. */
  private lock(signal: AbortSignal): Promise<boolean> {
    if (this.unlock || !navigator.locks) return Promise.resolve(true);
    return new Promise((resolve) => {
      // The view this one replaces may still be letting go of the file.
      const patience = AbortSignal.any([signal, AbortSignal.timeout(1_000)]);
      navigator.locks
        .request(`scient-sheet:${this.key}`, { signal: patience }, () => {
          resolve(!signal.aborted);
          if (signal.aborted) return;
          return new Promise<void>((release) => {
            this.unlock = release;
          });
        })
        .catch(() => resolve(false));
    });
  }

  /** Whether the workbook is other than the file. Edits that were all undone again leave it the same. */
  private get unsaved(): boolean {
    return unsavedAfter(this.commands, this.draft.saved);
  }

  /** Enters what is being typed. False when it was refused, and is still in its cell. */
  private enterTyping: (() => Promise<boolean>) | undefined;
  onEnterTyping(enter: () => Promise<boolean>) {
    this.enterTyping = enter;
    return () => {
      if (this.enterTyping !== enter) return;
      this.enterTyping = undefined;
      this.typed(false);
    };
  }
  typed(typing: boolean) {
    if (typing !== this.state.typing) this.update({ typing });
  }

  private readonly running = new Set<Promise<unknown>>();
  /** Waits until every edit made so far is in the workbook and in `commands`. */
  private async settled(): Promise<boolean> {
    const entered = (await this.enterTyping?.()) ?? true;
    while (this.running.size > 0) await Promise.all(this.running);
    return entered;
  }

  /** Runs a command from outside the cells, after what is being typed in one. */
  async press(command: SheetCommand): Promise<void> {
    if (await this.settled()) await this.run(command);
  }

  run(command: SheetCommand): Promise<SheetResult | undefined> {
    const run = this.runNow(command);
    this.running.add(run);
    return run.finally(() => this.running.delete(run));
  }

  private async runNow(command: SheetCommand): Promise<SheetResult | undefined> {
    if (!this.state.editable) return undefined;
    if (command.kind === "undo" && !this.state.canUndo) return undefined;
    if (command.kind === "redo" && !this.state.canRedo) return undefined;
    let failure: string | undefined;
    const reply = await this.engine?.call("edit", { command }).catch((cause: unknown) => {
      failure = textOf(cause);
    });
    if (!reply) {
      if (!this.closed)
        return { ok: false, refused: [{ cell: "", reason: failure ?? "" }], count: 1 };
      // The file was left with something still being typed: it is there when the file is opened again.
      this.keep(command);
      return undefined;
    }
    const { result, layout, canUndo, canRedo } = reply;
    if (!result.ok) return result;
    if (result.box || command.kind === "undo" || command.kind === "redo") this.keep(command);
    this.update({
      canUndo,
      canRedo,
      dirty: this.unsaved,
      version: this.state.version + 1,
      message: this.state.message?.kind === "unkept" ? this.state.message : this.told,
      notes: result.notes.length > 0 ? { sheet: result.sheet, list: result.notes } : undefined,
    });
    const { grid } = this.state;
    const elsewhere = result.box && result.sheet !== grid?.sheet ? result.box : undefined;
    // Only an undo or redo goes to the sheet it changed. Typing left behind on another sheet stays there.
    if (elsewhere && (command.kind === "undo" || command.kind === "redo"))
      this.navigate?.(result.sheet, elsewhere);
    else if (layout && layout.info.activeSheet === grid?.sheet) grid.refresh(layout);
    return result;
  }

  /** Enters what was being typed when its sheet was left. Refused, it is named with the reason. */
  async enterLeft(command: SheetCommand & { readonly kind: "enter" }): Promise<void> {
    const result = await this.run(command);
    if (!result || result.ok) return;
    const [{ cell, reason } = { cell: "", reason: "" }] = result.refused;
    this.update({
      message: { kind: "refused", cell: `${cell} ${command.text}`.trim(), reason, more: 0 },
    });
  }

  /** A row or column the grid gave another size. */
  readonly sized = (command: SheetCommand | undefined) => {
    if (!command || !this.state.editable) return;
    this.keep(command);
    this.update({ canUndo: true, canRedo: false });
  };

  /** Undefined when a newer question took its place, or the workbook is closed. */
  async inspect(sheet: number, at: CellPoint, purpose: "select" | "edit") {
    const found = await this.engine
      ?.call("inspect", { sheet, at }, { key: `inspect-${purpose}` })
      .catch(() => undefined);
    if (found && found.marked !== this.state.marked) this.update({ marked: found.marked });
    return found;
  }

  /** What was last copied here, so that pasting it keeps formulas, looks and all digits. */
  private copied:
    | { readonly mark: string; readonly sheet: number; readonly box: CellBox }
    | undefined;
  /** Gives the mark that has to go on the clipboard with the cells' text. */
  copying(sheet: number, box: CellBox): string {
    const mark = randomUUID();
    this.copied = { mark, sheet, box };
    return mark;
  }
  /**
   * The cells that what is on the clipboard was copied from. Only the mark tells: text from anywhere else can read
   * the same as a cell here that holds a formula.
   */
  async source(text: string, mark: string) {
    const { copied, engine } = this;
    if (!copied || copied.mark !== mark || !engine || boxCells(copied.box) > 200_000)
      return undefined;
    const input = { sheet: copied.sheet, range: copied.box };
    const now = await engine.call("copy", input).catch(() => undefined);
    const plain = (value: string) => value.replaceAll("\r\n", "\n").replace(/\n$/, "");
    if (now === undefined || plain(now) !== plain(text)) return undefined;
    return { sheet: copied.sheet, box: copied.box };
  }

  dismiss(what: "message" | "notes") {
    const { message, notes } = this.state;
    if (what === "notes") {
      if (notes) this.update({ notes: undefined });
      return;
    }
    if (message?.kind === "clashes") void this.setDraft({ ...this.draft, outside: undefined });
    if (message?.kind === "unkept") this.update({ message: message.also ?? this.told });
    else {
      const unkept =
        this.state.unkept && message?.kind !== "clashes" && message?.kind !== "refused";
      this.update({ message: unkept ? { kind: "unkept", also: this.told } : this.told });
    }
  }

  private keep(command: SheetCommand) {
    const index = this.commands.push(command) - 1;
    if (this.kept) this.add(() => sheetDrafts.append(this.key, this.owner, index, command));
    else void this.keepAll();
  }

  private keepAll(): Promise<void> {
    this.kept = true;
    const { base, draft: state } = this;
    const commands = [...this.commands];
    return this.queue(async () => {
      if (!(await this.begin({ base, state, commands }))) return false;
      this.outdated = false;
      this.forget();
      if (this.closed) return true;
      const { message } = this.state;
      const now = message?.kind === "unkept" ? (message.also ?? this.told) : message;
      // Nothing was there that it could not read, or this would not have been stored.
      this.update({ message: now?.kind === "unread" ? undefined : now, unkept: false });
      return true;
    });
  }

  /** The session whose draft the store has, as far as this one knows. Its own, once it could claim it. */
  private over: unknown;
  /** Claims the draft if that did not work on opening. It never takes one that this session has not seen. */
  private async claimed(): Promise<boolean> {
    if (this.over === this.owner) return true;
    if (!(await sheetDrafts.take(this.key, this.owner, this.over))) return false;
    this.over = this.owner;
    return true;
  }

  private async begin(draft: SheetDraft): Promise<boolean> {
    if (!(await this.claimed()) || !(await sheetDrafts.begin(this.key, this.owner, draft)))
      return false;
    this.filled = true;
    this.right();
    return true;
  }

  /** Drafts that these edits took the place of, by their `by`. The store may still have one of them. */
  private before: readonly string[] = [];
  /** Whether the store has a draft of the file, as far as this session knows. */
  private filled = false;
  /** Whether it has one that the file already has too, and nothing tells so. */
  private leftover = false;

  /** Writes down what the file has of the drafts that the store may still have. */
  private note() {
    const { by, revision, sent } = this.draft;
    // Edits that were all undone are done with, like those that were saved.
    const done = !this.unsaved && !this.attempt;
    const saved = done ? this.commands.length : this.draft.saved;
    const all = Number.MAX_SAFE_INTEGER;
    const earlier = {
      revision,
      saved: done || saved > 0 ? all : 0,
      sent: sent && { ...sent, count: all },
    };
    const notes = Object.fromEntries(this.before.map((one) => [one, earlier]));
    const noted = savedNotes.add(this.key, { ...notes, [by]: { revision, saved, sent } });
    this.leftover = !noted && this.filled;
  }

  /** The store has nothing but what these edits are, so no note is needed. */
  private right() {
    this.before = [];
    this.leftover = false;
    savedNotes.clear(this.key);
  }

  /** Adds to what this session stored. If that did not work out, the store holds another draft, to be left alone. */
  private add(write: () => Promise<boolean>): Promise<void> {
    return this.queue(() => (this.kept ? write() : Promise.resolve(false)));
  }

  private queue(write: () => Promise<boolean>): Promise<void> {
    this.keeping = this.keeping
      .then(write)
      .catch(() => false)
      .then((kept) => {
        if (kept) return;
        // The next edit writes everything again.
        this.kept = false;
        if (!this.closed)
          this.update({ message: { kind: "unkept", also: this.told }, unkept: true });
      });
    return this.keeping;
  }

  /** Lets go of what this session had to hold because it could not be stored. */
  private forget() {
    if (unstored.get(this.key)?.owner === this.owner) unstored.delete(this.key);
  }

  /** Whether the store still holds the draft that these edits were brought from, because they did not fit. */
  private outdated = false;
  /** Leaves in the store what the file does not have. Only for once a save is confirmed. */
  private async tidy(): Promise<void> {
    if (!this.kept && this.unsaved) await this.keepAll();
    // What this session stored itself may hold more than the file does.
    if (this.kept || (this.unsaved && !this.outdated)) return;
    await this.drop();
  }

  /** Removes the stored draft. The window remembers it as gone if the store does not take that. */
  private drop(): Promise<void> {
    this.keeping = this.keeping
      .then(async () => (await this.claimed()) && sheetDrafts.remove(this.key, this.owner))
      .then(
        (gone) => {
          if (!gone) return this.outlived();
          this.outdated = false;
          this.filled = false;
          this.right();
          this.forget();
        },
        () => this.outlived(),
      );
    return this.keeping;
  }

  /** The store did not let go of a draft that is done with. */
  private outlived() {
    this.note();
    this.hold();
  }

  private hold() {
    const { base, draft: state, owner, over, before } = this;
    if ((unstored.get(this.key)?.owner ?? owner) !== owner) return;
    const draft = { base, state, commands: [...this.commands] };
    unstored.set(this.key, { owner, over, before, draft });
  }

  private setDraft(state: DraftState): Promise<void> {
    this.draft = state;
    return this.kept
      ? this.add(() => sheetDrafts.update(this.key, this.owner, state))
      : Promise.resolve();
  }

  async save(): Promise<void> {
    // Once the file is known to have changed, only a decision may lead to writing it, even if it is back as it was.
    if (!this.engine || !this.state.editable || this.state.saving || this.state.changed) return;
    // A refused entry is back in its cell, with the reason beside it: it must not look saved.
    if (!(await this.settled()) || this.state.saving) return;
    if (!this.unsaved && !this.attempt) return;
    this.update({ saving: true, message: undefined });
    try {
      if (this.attempt && !(await this.send())) return;
      if (!this.unsaved) return;
      while (this.running.size > 0) await Promise.all(this.running);
      const count = this.commands.length;
      const outcome = await this.engine.call("save", {});
      if (!outcome.ok) {
        this.stopped(outcome.problems);
        return;
      }
      const { bytes } = outcome;
      const revision = await officeRevision(bytes);
      this.attempt = { bytes, revision, mutationId: randomUUID(), count };
      await this.send();
    } catch (cause) {
      const kind = this.attempt ? "unconfirmed" : "failed";
      this.update({ message: { kind, text: textOf(cause) } });
    } finally {
      this.update({ saving: false, dirty: this.unsaved });
    }
  }

  /** Sends the attempt. True once the file is known to hold it. */
  private async send(): Promise<boolean> {
    const { attempt } = this;
    if (!attempt) return false;
    const { bytes, revision, mutationId, count } = attempt;
    const earlier = this.draft.sent;
    await this.setDraft({ ...this.draft, sent: { revision, count } });
    // Edits that could not be stored may fit by now. Then a lost answer does no harm.
    if (!this.kept) await this.keepAll();
    if (!this.kept) this.note();
    try {
      const saved = await this.store({
        ...this.file,
        bytes,
        mutationId,
        expectedRevision: this.draft.revision,
      });
      this.attempt = undefined;
      await this.landed(saved.revision, count);
      return true;
    } catch (cause) {
      // No answer: the file may have been replaced, so the same save is sent again next time.
      if (!isOfficeSaveError(cause)) throw cause;
      const { currentRevision, failure } = cause;
      if (currentRevision !== undefined && currentRevision === revision) {
        this.attempt = undefined;
        await this.landed(revision, count);
        return true;
      }
      if (currentRevision !== undefined && currentRevision === earlier?.revision) {
        // The save before this one did arrive. These bytes hold its edits too.
        await this.landed(earlier.revision, earlier.count);
        this.attempt = { ...attempt, mutationId: randomUUID() };
        return this.send();
      }
      const untouched = failure === "revision_conflict" || cause.publicationOutcome === "unchanged";
      // The server cannot say either. Asked twice, new bytes may go; `sent` still tells whether these arrived.
      if (!untouched && failure === "operation_failed" && !attempt.again) {
        this.attempt = { ...attempt, again: true };
        this.update({ message: { kind: "unconfirmed", text: cause.message } });
        return false;
      }
      this.attempt = undefined;
      const changed = failure === "revision_conflict" || this.draft.changed;
      const sent = untouched ? earlier : { revision, count };
      await this.setDraft({ ...this.draft, sent, changed });
      if (failure === "revision_conflict") this.update({ changed: true });
      else {
        const kind = failure === "recovery_required" ? "recovery" : "failed";
        this.update({ message: { kind, text: cause.message } });
      }
      return false;
    }
  }

  /** The file in the project holds the first `count` edits, and has this revision. */
  private async landed(revision: string, count: number): Promise<void> {
    const storing = this.setDraft({
      ...this.draft,
      revision,
      saved: count,
      sent: undefined,
      changed: undefined,
      outside: undefined,
    });
    // Before anything that can take time, or fail.
    this.note();
    await storing;
    await this.tidy();
    if (this.kept) this.right();
    const { message } = this.state;
    const unkept = message?.kind === "unkept" && this.unsaved;
    const over = message?.kind === "clashes" || message?.kind === "unkept";
    const rest = this.leftover ? ({ kind: "leftover" } as const) : over ? undefined : message;
    this.update({
      changed: false,
      message: unkept ? { kind: "unkept" } : rest,
      ...(!this.unsaved && { unkept: false }),
    });
  }

  /** The file in the project has this revision now. Tells whether it should be opened again. */
  noticed(revision: string): boolean {
    const { draft, state } = this;
    if (draft.revision === "" || state.saving) return false;
    if (revision === draft.revision) return false;
    if (draft.sent && revision === draft.sent.revision) {
      // A save that arrived, though its answer did not, or not yet.
      if (this.attempt?.revision === revision) this.attempt = undefined;
      void this.landed(revision, draft.sent.count).then(() => this.update({ dirty: this.unsaved }));
      return false;
    }
    if (!this.unsaved && !state.changed) return true;
    if (!state.changed) void this.setDraft({ ...draft, changed: true });
    this.update({ changed: true });
    return false;
  }

  /**
   * Called before the worker is closed. Edits that are not saved stay in the draft store. Those that it does not take
   * stay in this window, for when the file is opened again: by Keep, a reload, or coming back to it.
   */
  close(): Promise<void> {
    const closed = Promise.all([closing.get(this.key), this.leave()]).then(() => {
      if (closing.get(this.key) === closed) closing.delete(this.key);
    });
    closing.set(this.key, closed);
    return closed;
  }

  private async leave(): Promise<void> {
    this.closed = true;
    this.engine = undefined;
    const release = this.unlock;
    this.unlock = undefined;
    // What is still being typed is kept in the same moment, before the file is let go.
    await new Promise((resolve) => setTimeout(resolve));
    if (this.closed) {
      while (this.running.size > 0) await Promise.all(this.running);
      await this.keeping;
      if (this.commands.length > 0) await this.putAway();
    }
    release?.();
  }

  /** Tries once more to store what is left, and holds it in this window if that fails. */
  private async putAway(): Promise<void> {
    // With a save still unanswered, the file may have what was undone since.
    if (!this.unsaved && !this.attempt && !this.draft.sent) {
      this.kept = false;
      return this.drop();
    }
    if (this.kept) return;
    if (this.draft.saved > 0) await this.tidy();
    else await this.keepAll();
    if (!this.kept) this.hold();
  }
}

function textOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
