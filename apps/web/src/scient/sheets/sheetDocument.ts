import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import {
  boxCells,
  type CellBox,
  type CellPoint,
  type SaveProblem,
  type SheetCommand,
  type SheetNote,
  type SheetResult,
  standing,
} from "@scientfactory/scient-sheets";
import * as Schema from "effect/Schema";
import type { SheetMethods } from "~/components/files/office/sheet-protocol";
import type { createWorkerClient } from "~/components/files/office/worker-rpc";

import { randomUUID } from "~/lib/utils";
import { officeRevision, saveOfficeFile } from "../office/saveOfficeFile";
import { type DraftState, sheetDrafts } from "./sheetDrafts";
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
  /** Cells changed both here and in the file. What was entered here is what is shown. */
  | { readonly kind: "clashes"; readonly cells: readonly string[] }
  | {
      readonly kind: "refused";
      readonly cell: string;
      readonly reason: string;
      readonly more: number;
    }
  | { readonly kind: "unkept" };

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
  notes: undefined,
  marked: false,
  version: 0,
};

const isOfficeSaveError = Schema.is(OfficeSaveError);
const digitsOfYear = new Intl.DateTimeFormat("en-US", { year: "numeric", calendar: "gregory" });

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
    const undecided = next.changed && this.commands.length === 0;
    this.state = { ...next, editable: next.mode === "editing" && !undecided };
    for (const listener of this.listeners) listener();
  }

  readonly attach = (grid: SheetGridHandle) => {
    this.update({ grid });
    return () => {
      if (this.state.grid === grid) this.update({ grid: undefined });
    };
  };
  /** `navigate` shows another sheet, with these cells selected. */
  onNavigate(navigate: (sheet: number, box: CellBox) => void) {
    this.navigate = navigate;
  }

  /** Opens the workbook in a new worker, with the edits it should have. */
  async open(engine: Engine, input: OpenInput, signal: AbortSignal): Promise<OpenOutput> {
    this.closed = false;
    this.engine = engine;
    const free = await this.lock(signal);
    signal.throwIfAborted();
    if (!free) {
      this.update({ mode: "elsewhere" });
      return engine.call("open", input, { transfer: [input.bytes], signal });
    }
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
    const older = this.older;
    if (this.commands.length === 0) {
      this.update({ mode: "editing" });
      return value;
    }
    const again = await engine.call(
      "replay",
      { commands: this.commands, ...(older ? { onto: older } : {}) },
      { signal },
    );
    const all = this.commands.length;
    this.commands = [...again.ran];
    this.older = undefined;
    if (older || this.commands.length !== all) await this.keepAll();
    const [refused] = again.refused;
    this.update({
      mode: "editing",
      canUndo: again.canUndo,
      canRedo: again.canRedo,
      dirty: this.unsaved,
      message: refused
        ? { kind: "refused", ...refused, more: again.refused.length - 1 }
        : again.clashes.length > 0
          ? { kind: "clashes", cells: again.clashes }
          : this.state.message,
    });
    return { ...value, layout: { ...again.layout, info: value.layout.info } };
  }

  /** The version the edits were made on, until they are carried over to the one in the project now. */
  private older: SheetMethods["replay"]["input"]["onto"];

  private async load() {
    const revision = await officeRevision(new Uint8Array(this.original));
    const { locale, year } = this.draft;
    const fresh = { revision, saved: 0, locale, year };
    const found = await sheetDrafts.read(this.key).catch(() => undefined);
    this.draft = fresh;
    if (!found) return;
    const { sent } = found.state;
    // A save that arrived, though its answer did not.
    const state =
      sent?.revision === revision ? { ...found.state, revision, saved: sent.count } : found.state;
    const left = found.commands.slice(state.saved);
    const changed = state.revision !== revision;
    if ((changed ? standing(left) : left).length === 0 || this.resolve === "discard") {
      await sheetDrafts.remove(this.key).catch(() => undefined);
      return;
    }
    if (!changed) {
      this.base = found.base;
      this.draft = { ...state, sent: undefined };
      this.commands = [...found.commands];
      this.kept = true;
      return;
    }
    if (this.resolve === "ask") {
      this.update({ changed: true });
      return;
    }
    const source = { locale: state.locale, year: state.year };
    this.commands = standing(left);
    this.draft = { ...fresh, ...source };
    this.older = {
      ...source,
      original: found.base,
      before: found.commands.slice(0, state.saved),
    };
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
    const inForce = (commands: readonly SheetCommand[]) =>
      standing(commands).filter((command) => command.kind !== "size");
    const now = inForce(this.commands);
    const saved = inForce(this.commands.slice(0, this.draft.saved));
    return now.length !== saved.length || now.some((command, index) => command !== saved[index]);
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
      message: this.state.message?.kind === "unkept" ? this.state.message : undefined,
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
    if (!command) return;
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
    if (this.state[what]) this.update({ [what]: undefined });
  }

  private keep(command: SheetCommand) {
    const index = this.commands.push(command) - 1;
    if (this.kept) this.queue(() => sheetDrafts.append(this.key, index, command));
    else void this.keepAll();
  }

  private keepAll(): Promise<void> {
    this.kept = true;
    const { base, draft: state } = this;
    const commands = [...this.commands];
    return this.queue(() => sheetDrafts.begin(this.key, { base, state, commands }));
  }

  private queue(write: () => Promise<void>): Promise<void> {
    this.keeping = this.keeping.then(write).catch(() => {
      // The next edit writes everything again.
      this.kept = false;
      this.update({ message: { kind: "unkept" } });
    });
    return this.keeping;
  }

  private setDraft(state: DraftState): Promise<void> {
    this.draft = state;
    return this.kept ? this.queue(() => sheetDrafts.update(this.key, state)) : Promise.resolve();
  }

  async save(): Promise<void> {
    if (!this.engine || !this.state.editable || this.state.saving) return;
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
        const [problem = { part: "", what: "" }] = outcome.problems;
        const more = outcome.problems.length - 1;
        this.update({ message: { kind: "stopped", problem, more } });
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
      await this.setDraft({ ...this.draft, sent: untouched ? earlier : { revision, count } });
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
    await this.setDraft({ ...this.draft, revision, saved: count, sent: undefined });
    this.update({ changed: false });
  }

  /** The file in the project has this revision now. Tells whether it should be opened again. */
  noticed(revision: string): boolean {
    const { draft, state } = this;
    if (draft.revision === "" || state.saving) return false;
    if (revision === draft.revision || revision === draft.sent?.revision) return false;
    if (!this.unsaved && !state.changed) return true;
    this.update({ changed: true });
    return false;
  }

  /** Called before the worker is closed. Edits that are not saved stay in the draft store. */
  async close(): Promise<void> {
    this.closed = true;
    this.engine = undefined;
    const release = this.unlock;
    this.unlock = undefined;
    // What is still being typed is kept in the same moment, before the file is let go.
    await new Promise((resolve) => setTimeout(resolve));
    if (this.closed) {
      if (this.kept && !this.unsaved && !this.attempt) {
        this.kept = false;
        void this.queue(() => sheetDrafts.remove(this.key));
      }
      await this.keeping;
    }
    release?.();
  }
}

function textOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
