import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import {
  type CellBox,
  type CellLook,
  type CellPoint,
  cellName,
  changesFile,
  copyAgain,
  lastCol,
  lastRow,
  type Refusal,
  type RefusalWhy,
  type SaveProblem,
  type SetValue,
  type KeptCommand,
  type FileChange,
  type LookChange,
  type SheetCommand,
  type SheetNote,
  type SheetResult,
  type Span,
  standing,
  unsavedAfter,
} from "@scientfactory/scient-sheets";
import * as Schema from "effect/Schema";
import type { Selection } from "@betteroffice/xlsx/headless";
import type { SheetMethods } from "~/components/files/office/sheet-protocol";
import type { createWorkerClient } from "~/components/files/office/worker-rpc";

import { officeRevision } from "../office/officeRevision";
import { safely } from "../office/safely";
import type { saveOfficeFile } from "../office/saveOfficeFile";
import {
  type ClaimedDraft,
  type DraftState,
  type OutsideChanges,
  type SheetDraft,
  sheetDrafts,
} from "./sheetDrafts";
import { allOfIt, savedNotes } from "./savedNotes";
import type { CopyAs, SheetAnalytics } from "./sheetAnalytics";
import type { KeptEdits } from "./sheetEditProtocol";
import type { Clip } from "./sheetClipboard";
import type { SheetGridHandle } from "./sheetGrid";
import { type Cut, readMark } from "./sheetMark";
import { type Entry, type TypingNote, typingNotes } from "./typingNotes";

type Engine = ReturnType<typeof createWorkerClient<SheetMethods>>;
type OpenInput = SheetMethods["open"]["input"];
type OpenOutput = SheetMethods["open"]["output"];
type Opened = NonNullable<OpenOutput>;

export interface SheetFile {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}
const keyOf = (file: SheetFile) =>
  JSON.stringify([file.environmentId, file.cwd, file.relativePath]);

/** Cells to paste. */
export interface CopiedCells {
  readonly cells:
    | Pick<SheetCommand & { readonly kind: "copy" }, "from">
    | { readonly rows: readonly (readonly SetValue[])[] };
  readonly cut: Cut;
}
export const stillCopying: Refusal = {
  cell: "",
  reason: "Still copying. Paste again",
  why: "copied-cells",
};

const notSaid: Refusal = { cell: "", reason: "", why: "engine" };

/** What else the worker has to know of an edit. */
type EditHow = Omit<SheetMethods["edit"]["input"], "command">;

/** What to do with kept edits when the file changed since. */
export type Resolve = "ask" | "keep" | "discard";

/** The first that was refused, and how many more there are. */
export type Refused = Refusal & { readonly more: number };
const firstOf = ([first, ...more]: readonly Refusal[]): Refused | undefined =>
  first && { ...first, more: more.length };

export type SheetMessage =
  /** The check before saving found this, so the file was left alone. */
  | { readonly kind: "stopped"; readonly problem: SaveProblem; readonly more: number }
  | { readonly kind: "failed"; readonly text: string }
  /** The server kept what it found, for the person to look at. */
  | { readonly kind: "recovery"; readonly text: string }
  /** No answer came, so the file may or may not hold the edits. Saving again settles it. */
  | { readonly kind: "unconfirmed"; readonly text: string }
  /** Cells changed in the file too. Those entered here are what is shown. */
  | ({ readonly kind: "clashes"; readonly refused?: Refused | undefined } & OutsideChanges)
  /** These edits have no sure place in the changed file, so none was brought there. */
  | {
      readonly kind: "unplaced";
      readonly cells: readonly string[];
      /** What changed in the file and is in the way, as far as it comes down to single cells. */
      readonly changed: readonly string[];
      readonly refused?: Refused | undefined;
    }
  | {
      readonly kind: "refused";
      readonly why?: RefusalWhy;
      readonly cell: string;
      readonly reason: string;
      readonly more: number;
      readonly titles?: readonly string[];
    }
  /** These cells kept the look they have. */
  | { readonly kind: "unformatted"; readonly cell: string; readonly reason: string }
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
  /** Where the formula bar goes. */
  readonly bar: HTMLElement | undefined;
  readonly dirty: boolean;
  /** Whether a cell holds typing that is not entered yet. */
  readonly typing: boolean;
  readonly saving: boolean;
  /** Rows, columns or cells go elsewhere, or that is undone. A large workbook takes a while. */
  readonly moving: FileChange | { readonly kind: "undo" | "redo" } | undefined;
  /** The cells that were cut, until they are pasted or something else is done. */
  readonly cutting: { readonly sheet: number; readonly box: CellBox } | undefined;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The file changed outside this window, and there are edits it does not have. */
  readonly changed: boolean;
  /** With `changed`: the file is as they left it, but it may have had them in between. */
  readonly unsure: boolean;
  readonly message: SheetMessage | undefined;
  /** Whether there are edits that only this window has. */
  readonly unkept: boolean;
  readonly notes: { readonly sheet: number; readonly list: readonly SheetNote[] } | undefined;
  /** Whether the column of the selected cell is kept as text. */
  readonly marked: boolean;
  /** How the selected cell looks, once that is known. */
  readonly look: CellLook | undefined;
  /** Counts the changes to the workbook. */
  readonly version: number;
}

const opening: SheetState = {
  mode: "opening",
  editable: false,
  grid: undefined,
  bar: undefined,
  dirty: false,
  typing: false,
  saving: false,
  moving: undefined,
  cutting: undefined,
  canUndo: false,
  canRedo: false,
  changed: false,
  unsure: false,
  message: undefined,
  unkept: false,
  notes: undefined,
  marked: false,
  look: undefined,
  version: 0,
};

/**
 * The state for a file that is as one of these saves, or the last, left it. If the session did not end properly, it may
 * have saved the later edits too with nothing here able to take note, and the file was put back since: `unsure`.
 */
function arrived(state: DraftState, revision: string, unsure: boolean): DraftState {
  const sent = state.sends?.find((one) => one.revision === revision);
  const changed = state.changed ?? (unsure ? "unsure" : undefined);
  if (!sent) return state.revision === revision ? { ...state, changed } : state;
  const { count: saved, more: behind } = sent;
  const rest = { sends: undefined, changed: unsure ? changed : undefined, outside: undefined };
  return { ...state, ...rest, revision, saved, behind };
}

/** How this computer writes numbers and dates. */
export const systemLocale = () => window.desktopBridge?.getSystemLocale() ?? navigator.language;

function changedLook(look: CellLook, change: LookChange): CellLook {
  const { bold, italic, underline, textColor, fillColor, align } = change;
  return {
    ...look,
    bold: bold ?? look.bold,
    italic: italic ?? look.italic,
    underline: underline ?? look.underline,
    ...(textColor === undefined ? {} : { textColor: textColor ?? undefined }),
    ...(fillColor === undefined ? {} : { fillColor: fillColor ?? undefined }),
    ...(align === undefined ? {} : { align: align ?? undefined }),
  };
}

const isOfficeSaveError = Schema.is(OfficeSaveError);
const digitsOfYear = new Intl.DateTimeFormat("en-US", { year: "numeric", calendar: "gregory" });

/** What is typed in a cell, as its editor needs it to go on. */
export interface TypingAside {
  readonly entry: Entry;
  readonly how: "over" | "into";
  readonly was: string | undefined;
  /** Where the next cell pointed at goes. */
  readonly spot: Span;
}

/** What is typed while the cells it is for are not on show: on the way back to their sheet, or while lines move. */
export interface ComingBack {
  readonly sheet: number;
  readonly at: CellPoint;
  /** What was entered there, if anything. */
  readonly entered?: { readonly text: string; readonly ran: Promise<SheetResult | undefined> };
  /** Where Enter, Tab and the arrows went from there, and what was typed before each after the first. */
  readonly steps: readonly {
    readonly text?: string;
    readonly down: number;
    readonly across: number;
    readonly arrow?: boolean;
  }[];
  /** Rows or columns move, and the sheet stays. `refused` is why they did not. */
  readonly moved?: { readonly select?: Selection | undefined; readonly refused?: string };
}
/** The entries that were typed ahead for cells that are not on show any more. */
function typedAhead({ sheet, at, steps, moved }: ComingBack): Entry[] {
  const first = moved?.select;
  // A whole row or column is selected from its far end.
  let row = first ? Math.min(first.anchor.row, first.focus.row) : at.row;
  let col = first ? Math.min(first.anchor.col, first.focus.col) : at.col;
  let home: number | undefined;
  return steps.flatMap(({ text, down, across, arrow }) => {
    const here = { row, col };
    if (arrow) home = undefined;
    else if (across !== 0) home ??= col;
    else if (down !== 0 && home !== undefined) {
      col = home;
      home = undefined;
    }
    row = Math.max(0, Math.min(lastRow, row + down));
    col = Math.max(0, Math.min(lastCol, col + across));
    return text === undefined ? [] : [{ kind: "enter", sheet, at: here, text } as const];
  });
}

interface Unstored {
  readonly owner: string;
  /** Lists it took the place of. The store may have the last that it could take. */
  readonly before: readonly string[];
  readonly draft: SheetDraft;
}
/**
 * What the draft store should hold for a file but could not take, for when the file is opened again in this window.
 * One without unsaved edits stands for a draft that should be gone.
 */
const unstored = new Map<string, readonly Unstored[]>();
/** The names of all lists that are of no use beside this one. */
const namesOf = ({ by, was = [] }: DraftState, before: readonly string[]) => [
  by,
  ...was.map((one) => one.by),
  ...before,
];
/** The session that opened a file last in this window. One before it must not put anything back. */
const latest = new Map<string, string>();
/** The edits that a file was last shown with, by name. Keep and Discard are about those. */
const shown = new Map<string, string>();
/** The documents that have edits which the draft store was not told to be at rest. */
const active = new Map<string, SheetDocument>();
/**
 * The page is gone after these; the app quits without the first. Not so after `beforeunload`: an update asks with it
 * while work goes on, and a page may refuse to go.
 */
const endings = ["pagehide", "scient:quit"];
const end = (event: Event) => {
  if ("persisted" in event && event.persisted) return;
  for (const document of active.values()) document.end();
};
/**
 * The sessions of this page that went on with the edits. What those saved is known here, also when it could not be
 * written down.
 */
const here = new Set<string>();
/** What a file had to say to someone who left before it showed. */
const untold = new Map<string, SheetMessage>();
/** The last save of each file that is under way or has its turn to come, also by a document closed since. */
const saving = new Map<string, Promise<void>>();

/** Bytes sent, or about to be. */
interface Attempt {
  readonly bytes: Uint8Array;
  readonly revision: string;
  readonly mutationId: string;
  readonly count: number;
  /** Whether the server already answered once, and it is still not known whether this arrived. */
  readonly again?: boolean;
  /** The saves without an answer before this one. One of them can have the same bytes. */
  readonly before?: DraftState["sends"];
}
/** Whether a save is not accounted for that nobody has decided about. */
const unresolved = (sends: DraftState["sends"], saved: number) =>
  sends?.some((one) => !one.decided && one.count > saved) ?? false;
/** Sent again, it is also one of those before: if that fails for sure, this one can still arrive. */
function unanswered(attempt: Attempt): Attempt {
  const { revision, count, before = [] } = attempt;
  return {
    ...attempt,
    before: [...before.filter((one) => one.revision !== revision), { revision, count }],
  };
}
/** How a save ended, other than by arriving. `unknown` has the attempt if the same one can be sent again. */
type Failed =
  | { readonly how: "unchanged" | "changed"; readonly before: DraftState["sends"] }
  | { readonly how: "unknown"; readonly attempt: Attempt | undefined };
/** What documents of each file still have to do after they were closed. */
const closing = new Map<string, Promise<void>>();

/**
 * One project workbook open for editing: its edits, the copy of them kept on this computer, and saving. The workbook
 * itself is in the worker; this outlives a worker that has to be started again.
 */
export class SheetDocument {
  private state = opening;
  private readonly listeners = new Set<() => void>();
  /** For usage reports. Whatever happens there, the workbook goes on. */
  private report(tell: (to: SheetAnalytics) => void) {
    const { analytics } = this;
    if (analytics) safely(() => tell(analytics));
  }
  private readonly key: string;

  /** The worker that has the workbook with all edits in it. */
  private opened: Engine | undefined;
  /** The same once its cells are on show. Before that, those of a worker that stopped can still be. */
  private engine: Engine | undefined;
  /** A save that the worker has not answered when the file is left is not sent: another view may open it. */
  private leaving = new AbortController();
  private base: ArrayBuffer;
  private draft: DraftState;
  private commands: KeptCommand[] = [];
  /** Whether the draft store holds this session, so that an edit only has to be added. */
  private kept = false;
  private keeping: Promise<void> = Promise.resolve();
  private loading: Promise<void> | undefined;
  private closed = false;
  private unlock: (() => void) | undefined;
  /** Bytes sent without a known answer. The same ones go again before anything newer. */
  private attempt: Attempt | undefined;

  private navigate: ((sheet: number, box: CellBox) => void) | undefined;

  readonly original: ArrayBuffer;
  private readonly file: SheetFile;
  private readonly resolve: Resolve;

  private readonly store: typeof saveOfficeFile;

  private readonly newId: () => string;
  private readonly analytics: SheetAnalytics | undefined;
  /** Tells the drafts of this session from those of any other. */
  private readonly owner: string;

  constructor(
    original: ArrayBuffer,
    file: SheetFile,
    resolve: Resolve,
    store: typeof saveOfficeFile,
    newId: () => string,
    analytics?: SheetAnalytics,
  ) {
    this.analytics = analytics;
    this.store = store;
    this.newId = newId;
    this.owner = newId();
    this.original = original;
    this.file = file;
    this.resolve = resolve;
    this.base = original;
    this.key = keyOf(file);
    this.draft = {
      by: this.newId(),
      revision: "",
      saved: 0,
      locale: systemLocale(),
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
    const editable = next.mode === "editing" && !this.undecided && this.engine !== undefined;
    this.state = { ...next, editable };
    for (const listener of this.listeners) listener();
  }

  private shown = false;
  /** Shows the cells of this worker. Edits are for what is on screen, so none is taken before that. */
  readonly attach = (grid: SheetGridHandle, engine: Engine) => {
    this.switching = false;
    if (this.opened === engine) {
      this.engine = engine;
      this.showUntold();
    }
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
  private switching = false;
  /** Called right before another sheet takes the place of the one on show. */
  turning() {
    this.switching = true;
    // The next cells must not start out in the grid that goes.
    this.update({ grid: undefined });
  }
  /**
   * A formula that is written on while its cell's sheet is not on show, to point at cells of another one. It is held
   * here until something is typed in the editor that goes on with it.
   */
  aside: TypingAside | undefined;
  /** Until its sheet is on show again, nothing typed is for the cells that still are. */
  comingBack: ComingBack | undefined;
  goingBack(now: ComingBack | undefined) {
    this.comingBack = now;
  }
  comeBack(to: ComingBack) {
    this.comingBack = to;
    this.navigate?.(to.sheet, {
      top: to.at.row,
      left: to.at.col,
      bottom: to.at.row,
      right: to.at.col,
    });
  }
  /** Whether it goes on there. If the workbook closes instead, it has to be entered. */
  setAside(typing: TypingAside): boolean {
    if (!this.switching || this.parting || !this.state.editable) return false;
    this.aside = typing;
    return true;
  }
  /** The toolbar has the place, but what is typed there belongs to the cells. */
  readonly placeBar = (bar: HTMLElement | null) => this.update({ bar: bar ?? undefined });
  /** Whether this opening came on show. What it has to say was not seen before that. */
  private seen = false;
  /** Whether that is about typing that the file does not take any more. Its note stays until it was seen. */
  private outran = false;
  private showUntold() {
    if (this.seen || this.state.mode !== "editing") return;
    this.seen = true;
    if (this.outran) this.noteTyping();
    this.outran = false;
    const message = untold.get(this.key);
    if (!message || this.state.message) return;
    untold.delete(this.key);
    this.update({ message });
  }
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

  /**
   * Opens the workbook in a new worker, with the edits it should have. Until that is done it takes no others, though
   * the view before can still be on screen.
   */
  open(engine: Engine, input: OpenInput, signal: AbortSignal): Promise<OpenOutput> {
    const leaving = new AbortController();
    this.leaving = leaving;
    const value = this.openAfter(engine, input, AbortSignal.any([signal, leaving.signal]));
    this.opening = value.catch(() => undefined);
    return value;
  }
  private opening: Promise<unknown> | undefined;

  private async openAfter(
    engine: Engine,
    input: OpenInput,
    signal: AbortSignal,
  ): Promise<OpenOutput> {
    // The view this one replaces may still be putting its edits away, also with this same document.
    await closing.get(this.key);
    signal.throwIfAborted();
    this.closed = false;
    this.seen = false;
    this.turnsKept = [];
    this.accepted = true;
    const value = await this.openWith(engine, input, signal);
    if (this.state.mode === "editing") {
      const { sheet, notes } = await engine.call("left", {}, { signal });
      if (notes.length > 0) this.update({ notes: { sheet, list: notes } });
    }
    signal.throwIfAborted();
    this.opened = engine;
    return value;
  }

  private async openWith(
    engine: Engine,
    input: OpenInput,
    signal: AbortSignal,
  ): Promise<OpenOutput> {
    const free = await this.lock(signal);
    signal.throwIfAborted();
    if (!free) {
      this.update({ mode: "elsewhere" });
      return engine.call("open", input, { transfer: [input.bytes], signal });
    }
    // Another session had the file in the meantime, so what is known here of its draft is out of date.
    if (this.loading && !(await this.resumed())) this.loading = undefined;
    await (this.loading ??= this.load());
    signal.throwIfAborted();
    const { locale, year, saved, revision } = this.draft;
    if (saved > 0 && this.commands.length > 0) {
      const from = { original: this.base, locale, year };
      const kept = { from, commands: this.commands, saved };
      if ((await engine.call("repeats", kept, { signal })) === false) {
        // A later version reads a saved edit another way. The others wait beside the file, as when it changed.
        const state = { ...this.draft, changed: true as const };
        const [found, live] = [{ base: this.base, state, commands: this.commands }, !this.kept];
        this.base = this.original;
        this.commands = [];
        this.kept = false;
        this.draft = { by: this.newId(), revision, saved: 0, locale, year };
        await this.takeUp(found, live, "ask");
      }
      signal.throwIfAborted();
    }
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
    if (this.undecided && this.brings) {
      const kept = this.undecided;
      const { carried, layout, ...can } = await engine.call("carry", kept, { signal });
      const refused = firstOf(carried.refused);
      if (!carried.ok) {
        const { cells, changed } = carried;
        const message = { kind: "unplaced", cells, changed, refused } as const;
        this.update({ mode: "editing", message });
        this.report((to) => to.notMerged("changed"));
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
      const { wasChanged } = this;
      this.undecided = undefined;
      here.add(this.owner);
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
                titles: outside.titles,
              },
        ),
      });
      if (wasChanged && this.commands.length > 0) this.report((to) => to.merged());
      if (refused) this.report((to) => to.notMerged(refused.why));
      return opened(value, layout);
    }
    if (this.commands.length === 0) {
      this.update({ mode: "editing", dirty: false, canUndo: false, canRedo: false });
      return value;
    }
    const { outside } = this.draft;
    const again = await engine.call("replay", { commands: this.commands }, { signal });
    const changed = again.left.length > 0;
    // Typed when the workbook was left, it is known only now what an edit comes to.
    const news = again.ran.some(({ outcome }, index) => outcome !== this.commands[index]?.outcome);
    this.commands = [...again.ran];
    if (changed && this.commands.length === 0) await this.drop();
    else if (changed) {
      // A save that was sent holds the first of these, unless one of those it was sent with is left out.
      const [first = 0] = again.left;
      const { sends } = this.draft;
      const same = first >= this.draft.saved && (sends ?? []).every(({ count }) => count <= first);
      this.before = namesOf(this.draft, this.before);
      this.whole = same ? this.commands.length : 0;
      this.undone = 0;
      const brought = outside && {
        ...outside,
        edits: outside.edits - again.left.filter((index) => index < outside.edits).length,
      };
      this.draft = {
        ...this.draft,
        by: this.newId(),
        was: undefined,
        sends: same ? sends : undefined,
        outside: brought,
      };
      await this.keepAll();
    } else if (!this.kept || news) await this.keepAll();
    this.noteTyping();
    const refused = firstOf(again.refused);
    this.update({
      mode: "editing",
      canUndo: again.canUndo,
      canRedo: again.canRedo,
      dirty: this.unsaved,
      message: this.afterStorage(
        refused ? { kind: "refused", ...refused } : (this.state.message ?? this.told),
      ),
    });
    if (refused) this.report((to) => to.notRestored(refused));
    else if (this.fromBefore) this.report((to) => to.kept());
    this.fromBefore = false;
    return opened(value, again.layout);
  }

  /** Whether the edits were kept by an earlier session, and are not in the workbook yet. */
  private fromBefore = false;

  /** Whether this session can go on after a close. What the store was told then must not hold any longer. */
  private resumed(): Promise<boolean> {
    this.draft = { ...this.draft, rests: undefined };
    if (!this.kept) return sheetDrafts.owned(this.key, this.owner).catch(() => true);
    return sheetDrafts.update(this.key, this.owner, this.draft).catch(() => false);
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
    latest.set(this.key, this.owner);
    here.add(this.owner);
    active.set(this.key, this);
    for (const ending of endings) window.addEventListener(ending, end);
    const revision = await officeRevision(new Uint8Array(this.original));
    const { locale, year } = this.draft;
    const fresh = { by: this.newId(), revision, saved: 0, locale, year };
    let stored: ClaimedDraft | undefined = await sheetDrafts
      .claim(this.key, this.owner)
      .catch(() => undefined);
    let typed = typingNotes.read(this.key);
    const by = typed?.by ?? "";
    // This window can still hold those edits with what was typed after them.
    const held = (unstored.get(this.key) ?? []).some(({ draft, before }) =>
      namesOf(draft.state, before).includes(by),
    );
    let rescued: SheetDraft | undefined;
    if (typed && (held || stored?.draft?.state.by === by)) {
      this.recovered = typed;
      typed = undefined;
      if (stored?.draft?.state.by === by) {
        const { draft, all } = await this.withTyped(stored.draft, this.recovered);
        stored = { ...stored, draft };
        if (all) this.stored();
        else if (!held) {
          rescued = draft;
          this.put({ owner: this.owner, before: [], draft });
        }
      }
    }
    let resolve = this.decided ? "ask" : this.resolve;
    this.decided = true;
    this.base = this.original;
    this.commands = [];
    this.kept = false;
    this.outdated = false;
    this.attempt = undefined;
    this.undecided = undefined;
    this.update({ changed: false, unsure: false, unkept: false });
    for (;;) {
      this.draft = fresh;
      this.filled = !stored || stored.draft !== undefined;
      const asked = resolve === "ask" ? undefined : shown.get(this.key);
      const left = this.leftHere(stored?.draft, asked);
      const known = left ? namesOf(left.draft.state, left.before) : [];
      // Of a draft that this window has not seen, nothing is changed as long as there is another to go first.
      const other = stored?.draft !== undefined && !known.includes(stored.draft.state.by);
      this.owns = stored !== undefined && !(left && other);
      this.before = left?.before ?? [];
      this.whole = 0;
      const last = left?.draft ?? stored?.draft;
      if (!last) {
        if (!stored && resolve === "discard" && asked !== undefined) {
          // Not to be read now, but what was let go of is known by its name.
          this.before = [asked];
          await this.drop();
        } else if (!stored) {
          this.update({ message: { kind: "unread" } });
          this.report((to) => to.unread());
        } else savedNotes.clear(this.key);
        if (typed) this.takeTyped(typed, revision, stored !== undefined);
        return;
      }
      if (left) this.put({ owner: this.owner, before: left.before, draft: last }, left);
      const found = savedNotes.applied(this.key, last);
      if (asked !== undefined && found.state.by !== asked) resolve = "ask";
      if (resolve === "discard" && left && other) {
        this.forget();
        resolve = "ask";
        continue;
      }
      const { rests } = found.state;
      const from = stored?.from;
      const ended = from !== undefined && (rests === from || here.has(from));
      // Held only because its last entry could not be stored, it is still one that this window has not seen.
      const live = left !== undefined && left.draft !== rescued;
      const state = arrived(found.state, revision, !live && !ended);
      // A save without an answer may have reached the file, and that be put back since. One under way will still tell.
      const open = unresolved(found.state.sends, state.saved) && !this.underWay;
      const doubt = state.changed ?? (open ? "unsure" : undefined);
      // With all of it undone there is nothing to decide. That, or Keep, goes on with the edits as they were made, for
      // this is the version they were made for: a save may still arrive, and an undo has to count against it.
      const keeps = doubt === "unsure" && resolve === "keep";
      const settled = keeps || (doubt === "unsure" && !unsavedAfter(found.commands, state.saved));
      const changed = state.revision !== revision ? true : settled ? undefined : doubt;
      const pending = state.sends ?? this.pending(found.state.sends, state.saved);
      const sends = keeps ? pending?.map((one) => ({ ...one, decided: true })) : pending;
      const unsaved =
        changed !== undefined || state.behind
          ? unsavedAfter(found.commands, state.saved)
          : found.commands.length > state.saved;
      if (!unsaved || resolve === "discard") {
        this.before = namesOf(state, this.before);
        await this.drop();
        const never = firstOf(
          found.commands.flatMap((one) => (one.refused ? withText(one.refused, one) : [])),
        );
        if (this.leftover) this.update({ message: { kind: "leftover" } });
        else if (never && resolve !== "discard") {
          this.update({ message: { kind: "refused", ...never } });
          this.report((to) => to.notRestored(never));
        }
        if (this.filled) return;
        // Let go of with the edits it came after.
        if (resolve === "discard") typed = undefined;
        stored = { draft: undefined };
        resolve = "ask";
        continue;
      }
      const now = { ...state, changed, sends };
      await this.takeUp({ ...found, state: now }, left !== undefined, resolve);
      return;
    }
  }

  /** The stored edits with what was still being typed after them, as if it had been entered. */
  private async withTyped(draft: SheetDraft, { entries }: TypingNote) {
    const stored = new Set(draft.commands.map(({ id }) => id));
    const commands = [...draft.commands];
    let all = true;
    for (const entry of entries) {
      if (stored.has(entry.id)) continue;
      const index = commands.push(entry) - 1;
      all &&= await sheetDrafts.append(this.key, this.owner, index, entry).catch(() => false);
    }
    return { draft: { ...draft, commands }, all };
  }
  /** What was typed before Scient closed, until the store has it. Its note stays as it is until then. */
  private recovered: TypingNote | undefined;
  private stored() {
    if (!this.recovered) return;
    this.recovered = undefined;
    this.noteTyping();
  }
  /**
   * Goes on with what was typed when there were no other edits, unless the file is another now. If the store could not
   * be `read`, there may be others, and the note stays for once it can.
   */
  private takeTyped(note: TypingNote, now: string, read: boolean) {
    const { entries, revision } = note;
    const [first] = entries;
    if (revision === now || !read) this.recovered = note;
    if (revision === now) {
      this.commands = [...entries];
      this.fromBefore = true;
    } else if (first && read) {
      const cell = `${cellName(first.at)} ${first.text}`;
      const refused = {
        cell,
        reason: "The file changed since it was typed",
        why: "changed",
      } as const;
      this.update({ message: { kind: "refused", ...refused, more: entries.length - 1 } });
      this.report((to) => to.notRestored(refused));
      this.outran = true;
    }
  }

  /** Whether what was decided about the edits is done, so that it is not taken for a decision about later ones. */
  private decided = false;
  /** The name of the edits that wait for a decision. */
  private waiting: string | undefined;
  /** Whether those waiting go into the file without a question: someone chose so, or the file is their own save. */
  private brings = false;
  /** Whether they wait because of the file, and not only of what their own save left out. */
  private wasChanged = false;

  /**
   * What this window still has of the file: the edits the question was about, or else unsaved ones. They were on show
   * last, so they go before a draft in the store that this window has not seen. That one is offered after them.
   */
  private leftHere(stored: SheetDraft | undefined, asked: string | undefined) {
    const all = unstored.get(this.key) ?? [];
    if (asked !== undefined) {
      const one = all.find(({ draft }) => draft.state.by === asked);
      if (one || stored?.state.by === asked) return one;
    }
    const unsaved = all.findLast(({ draft }) => {
      const { commands, state } = savedNotes.applied(this.key, draft);
      return unsavedAfter(commands, state.saved);
    });
    // The rest stand for drafts that should be gone.
    const gone = ({ draft, before }: Unstored) =>
      !stored || namesOf(draft.state, before).includes(stored.state.by);
    return unsaved ?? all.findLast(gone);
  }

  /** Goes on with a draft, or has it wait if the file is no longer what it was made for. */
  private async takeUp(found: SheetDraft, live: boolean, resolve: Resolve) {
    const { base, state, commands } = found;
    const { changed } = state;
    if (!changed && !state.behind) {
      this.base = base;
      this.commands = [...commands];
      this.fromBefore = true;
      this.kept = !live;
      // A name of its own: what is added now is not what another session may have added.
      const was = [...(state.was ?? []), { by: state.by, count: commands.length }];
      this.draft = { ...state, by: this.draft.by, was };
      await (live ? this.keepAll() : this.setDraft(this.draft));
      return;
    }
    here.delete(this.owner);
    this.brings = resolve === "keep" || !changed;
    this.wasChanged = changed !== undefined;
    this.waiting = state.by;
    this.draft = { ...this.draft, outside: state.outside };
    this.undecided = {
      from: { original: base, locale: state.locale, year: state.year },
      commands,
      saved: state.saved,
    };
    const names = namesOf(state, this.before);
    if (live) {
      const kept = await this.begin(found).catch(() => false);
      if (kept) this.forget();
      else {
        // Opened again, it has to ask the same.
        this.put({ owner: this.owner, before: this.before, draft: found });
        this.update({ message: { kind: "unkept" }, unkept: true });
      }
    } else await sheetDrafts.update(this.key, this.owner, state).catch(() => false);
    this.before = names;
    this.update({ changed: true, unsure: changed === "unsure" });
  }

  /** The workbook with the edits that wait for a decision in it, for the person to keep beside the changed file. */
  async mine(): Promise<Uint8Array<ArrayBuffer> | undefined> {
    if (!this.engine || !this.undecided) return undefined;
    try {
      const outcome = await this.engine.call("mine", this.undecided);
      const refused = firstOf(outcome.refused);
      if (outcome.ok && refused) this.update({ message: { kind: "refused", ...refused } });
      if (outcome.ok) return outcome.bytes;
      this.report((to) => to.noMine("check-failed"));
      this.stopped(outcome.problems);
    } catch (cause) {
      this.report((to) => to.noMine("engine"));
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

  /**
   * Whether the workbook is other than the file, or there is an edit to be told of. Edits that were all undone again
   * leave it the same.
   */
  private get unsaved(): boolean {
    return this.unsavedOf(this.commands);
  }
  private unsavedOf(commands: readonly KeptCommand[]): boolean {
    return commands.some((command) => command.refused) || unsavedAfter(commands, this.draft.saved);
  }

  /** Enters what is being typed. False when it was refused, and is still in its cell. */
  private enterTyping: (() => Promise<boolean>) | undefined;
  onEnterTyping(enter: () => Promise<boolean>) {
    this.enterTyping = enter;
    return () => {
      if (this.enterTyping !== enter) return;
      this.enterTyping = undefined;
      if (!this.aside) this.typed(undefined);
    };
  }
  /** What the cell being typed in would enter now, or nothing once that is over. */
  typed(entry: Entry | undefined) {
    this.aside = undefined;
    if (this.typing === entry) return;
    this.typing = entry;
    this.noteTyping();
    const typing = entry !== undefined;
    if (typing !== this.state.typing) this.update({ typing });
  }
  private typing: Entry | undefined;
  /** Entered, but not yet among the stored edits. */
  private readonly entering = new Map<string, Entry>();
  private noteTyping() {
    if (latest.get(this.key) !== this.owner) return;
    const entries: TypingNote["entries"][number][] = [...(this.recovered?.entries ?? [])];
    for (const [id, entry] of this.entering) entries.push({ ...entry, id });
    if (this.typing) entries.push({ ...this.typing, id: this.newId() });
    const { by, revision } = this.recovered ?? this.draft;
    const note = { by, revision, entries };
    typingNotes.write(this.key, entries.length > 0 ? note : undefined);
  }

  private readonly running = new Set<Promise<unknown>>();

  /** Runs a command from outside the cells, after what is being typed in one. `select` is for after moved lines. */
  press(command: SheetCommand, select?: Selection): Promise<SheetResult | undefined> {
    const { turns } = this;
    void this.enterTyping?.();
    const afterEntry = this.turns > turns || this.entering.size > 0;
    return this.run(command, { afterEntry }, select);
  }

  private movesLines(command: SheetCommand): command is NonNullable<SheetState["moving"]> {
    if (changesFile(command)) return true;
    if (command.kind !== "undo" && command.kind !== "redo") return false;
    return this.commands.some(changesFile);
  }
  /** Until the lines are where they go, what is typed is held for the cells as they are then. */
  private async movingLines(
    command: NonNullable<SheetState["moving"]>,
    ran: Promise<SheetResult | undefined>,
    select: Selection | undefined,
  ) {
    const { grid } = this.state;
    if (grid) {
      const { sheet } = grid;
      this.comingBack = { sheet, at: grid.active(), steps: [], moved: { select } };
    }
    this.update({ moving: command });
    const result = await ran.catch(() => undefined);
    const { comingBack: back } = this;
    // With no reason of its own, it was only left out after something else that was refused.
    const [why = notSaid] = result?.ok === false ? result.refused : [];
    const no = (result ? !result.ok : !this.closed) ? why : undefined;
    const refused = no && [no.cell, no.reason].filter(Boolean).join(": ");
    if (back?.moved) {
      const here = this.closed ? undefined : this.state.grid?.sheet;
      const to = result?.ok && result.box ? result.sheet : here;
      const undone = command.kind === "undo" || command.kind === "redo";
      const { top: row = 0, left: col = 0 } = (result?.ok && result.box) || {};
      const moved = { select, ...(refused !== undefined && { refused }) };
      if (undone && to !== undefined && to !== here)
        this.comingBack = { ...back, sheet: to, at: { row, col } };
      else if (back.sheet === here) this.comingBack = { ...back, moved };
      else {
        this.comingBack = undefined;
        this.enterAhead(typedAhead({ ...back, moved }), no);
      }
    }
    this.update({ moving: undefined });
    if (refused && !this.comingBack && this.state.message?.kind !== "refused")
      this.update({ message: { kind: "refused", ...no, more: 0 } });
  }

  /** Enters what was typed for a sheet or a file that was left since, or tells of it if its lines did not move. */
  private enterAhead(entries: readonly Entry[], refused: Refusal | undefined) {
    if (this.closed)
      for (const entry of entries)
        this.keep(
          { ...entry, id: this.newId(), ...(refused ? { refused } : { afterEntry: true }) },
          ++this.turns,
        );
    else if (!refused) for (const entry of entries) void this.enterLeft(entry);
    else if (entries.length > 0) {
      const reason = `${refused.reason} (${entries.map(({ text }) => text).join(", ")})`;
      this.update({ message: { kind: "refused", cell: refused.cell, reason, more: 0 } });
    }
  }

  /** Sent to the worker in the same moment, which carries out everything in the order it was asked for. */
  run(
    command: SheetCommand,
    how: EditHow = {},
    select?: Selection,
  ): Promise<SheetResult | undefined> {
    const parting = this.parting && command.kind === "enter";
    if (!this.state.editable && !parting) return Promise.resolve(undefined);
    this.uncut();
    // The same can be entered twice in a row, so each entry is known by a name.
    const id = command.kind === "enter" ? this.newId() : undefined;
    const run = this.runNow(command, how, ++this.turns, id);
    this.running.add(run);
    if (this.movesLines(command)) {
      const moved = this.movingLines(command, run, select);
      this.running.add(moved);
      void moved.finally(() => this.running.delete(moved));
    }
    if (command.kind === "enter" && id !== undefined) {
      this.entering.set(id, command);
      this.noteTyping();
      const stored = async () => {
        await run.catch(() => undefined);
        await this.keeping;
        // Left with this in the window alone, the note is all there is if Scient closes too.
        if (this.closed && !this.kept && this.commands.some((one) => one.id === id)) return;
        this.entering.delete(id);
        this.noteTyping();
      };
      void stored();
    }
    return run.finally(() => this.running.delete(run));
  }

  /** Counts what was asked for, and tells of the commands kept since opening which of that they were. */
  private turns = 0;
  private turnsKept: number[] = [];
  /** Whether the last edit was accepted. Undefined while that is not known. */
  private accepted: boolean | undefined = true;

  private async runNow(
    command: SheetCommand,
    how: EditHow,
    turn: number,
    id: string | undefined,
  ): Promise<SheetResult | undefined> {
    const { copied } = this;
    const named = id === undefined ? {} : { id };
    // An edit still under way can make the first step to undo.
    const known = this.running.size === 0;
    if (known && command.kind === "undo" && !this.state.canUndo) return undefined;
    if (known && command.kind === "redo" && !this.state.canRedo) return undefined;
    let failure: string | undefined;
    const before = [...this.running];
    const reply = await this.engine?.call("edit", { command, ...how }).catch((cause: unknown) => {
      failure = textOf(cause);
    });
    if (!reply) {
      if (!this.closed) {
        this.report((to) => to.ran(command, undefined));
        const refused = { ...notSaid, reason: failure ?? "" };
        return { ok: false, refused: [refused], count: 1 };
      }
      // The file was left with something still being typed: it is there when the file is opened again.
      await Promise.allSettled(before);
      if (how.afterEntry && this.accepted === false) return undefined;
      const afterEntry = how.afterEntry && this.accepted === undefined ? true : undefined;
      const later = this.turnsKept.filter((one) => one > (copied?.turn ?? 0)).length;
      const after = this.commands.length - later;
      this.keep(
        {
          ...command,
          ...named,
          ...(afterEntry && { afterEntry }),
          ...(how.pastes !== undefined && copied && { pastes: { after, cut: copied.cut } }),
        },
        turn,
      );
      this.accepted = undefined;
      return undefined;
    }
    const { result, outcome, layout, canUndo, canRedo } = reply;
    this.accepted = result.ok;
    this.report((to) => to.ran(command, result));
    if (!result.ok) {
      // Nobody is there to be told, until the file is opened again.
      const [refused] = result.refused;
      if (this.closed && refused) this.keep({ ...command, ...named, refused }, turn);
      return result;
    }
    const done = { ...reply.command, ...named };
    if (result.box) this.keep(outcome === undefined ? done : { ...done, outcome }, turn);
    if (this.closed) return result;
    // Another cell may be in its place now.
    this.looked = undefined;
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
  async enterLeft(command: SheetCommand & { readonly kind: "enter" }): Promise<boolean> {
    const result = await this.run(command);
    if (!result || result.ok) return true;
    const { cell, reason } = withText(result.refused[0] ?? notSaid, command);
    this.update({
      message: { kind: "refused", cell, reason, more: 0 },
    });
    return false;
  }

  /** Gives a row or column another size. That is a step like any other, also once the sheet or the file is left. */
  resize(to: SheetMethods["resize"]["input"]): Promise<SheetMethods["resize"]["output"]> {
    if (!this.engine) return Promise.reject(new Error("The workbook is not open"));
    this.uncut();
    const sized = this.engine.call("resize", to);
    const run = this.sizing(to, sized, ++this.turns);
    this.running.add(run);
    void run.finally(() => this.running.delete(run));
    return sized;
  }
  private async sizing(
    { sheet, axis, index }: SheetMethods["resize"]["input"],
    sized: Promise<SheetMethods["resize"]["output"]>,
    turn: number,
  ): Promise<void> {
    if (!this.state.editable) return;
    const before = [...this.running];
    const reply = await sized.catch(() => undefined);
    if (reply?.command) this.keep(reply.command, turn);
    // How wide it became is not known, but an undo that was asked for after it is its own.
    else if (!reply && this.closed) {
      await Promise.allSettled(before);
      this.keep({ kind: "size", sheet, axis, index }, turn);
    }
    if (reply?.command || !this.closed)
      this.report((to) => to.sized(reply && reply.command !== undefined));
    if (!this.closed && reply?.command) this.update({ canUndo: true, canRedo: false });
  }

  /** Undefined when a newer question took its place, or the workbook is closed. */
  async inspect(sheet: number, at: CellPoint, purpose: "select" | "edit" | "toggle") {
    const { formats } = this;
    const isNow = () => {
      const { grid } = this.state;
      const active = grid?.active();
      return (
        formats === this.formats &&
        grid?.sheet === sheet &&
        active?.row === at.row &&
        active.col === at.col
      );
    };
    const found = await this.engine
      ?.call("inspect", { sheet, at }, { key: `inspect-${purpose}` })
      .catch(() => undefined);
    if (found && isNow()) {
      const { marked, look } = found;
      this.looked = { sheet, at };
      const same = JSON.stringify(look) === JSON.stringify(this.state.look);
      if (!same || marked !== this.state.marked) this.update({ marked, look });
    }
    return found;
  }
  /** The cell that `state.look` is of. */
  private looked: { readonly sheet: number; readonly at: CellPoint } | undefined;
  /** Counts the changes of looks asked for. What was seen before the last of them is out of date. */
  private formats = 0;
  private toggling: Promise<void> = Promise.resolve();

  /** Gives the selected cells what the first of them does not have, or takes it from all of them. */
  toggle(one: "bold" | "italic" | "underline"): Promise<void> {
    const selected = this.selected();
    if (!selected) return Promise.resolve();
    const { sheet, at, box } = selected;
    const turn = async () => {
      // Pressed right after another cell was selected, its look is not known yet.
      const known = this.isLooked(sheet, at) ? this.state.look : undefined;
      const look = known ?? (await this.inspect(sheet, at, "toggle"))?.look;
      if (look) await this.format({ [one]: !look[one] }, { sheet, at, box });
    };
    if (this.isLooked(sheet, at)) return turn();
    return (this.toggling = this.toggling.then(turn));
  }

  private isLooked(sheet: number, at: CellPoint): boolean {
    const { looked } = this;
    return looked?.sheet === sheet && looked.at.row === at.row && looked.at.col === at.col;
  }

  private selected() {
    const { grid, editable, moving } = this.state;
    if (!grid || !editable || moving) return undefined;
    return { sheet: grid.sheet, at: grid.active(), box: grid.range() };
  }

  /** Changes how the selected cells look. The buttons show it at once, so that pressing one again takes it back. */
  async format(change: LookChange, selected = this.selected()): Promise<void> {
    if (!selected) return;
    const { sheet, at, box } = selected;
    this.formats++;
    const { look } = this.state;
    if (look && this.isLooked(sheet, at)) this.update({ look: changedLook(look, change) });
    const result = await this.press({ kind: "format", sheet, box, change });
    if (this.closed) return;
    // Without one, it was only meant if what was typed before was accepted.
    const refused = result && !result.ok ? result.refused[0] : undefined;
    if (refused)
      this.update({
        message: { kind: "unformatted", cell: refused.cell, reason: refused.reason },
      });
    const { grid } = this.state;
    if (grid) await this.inspect(grid.sheet, grid.active(), "select");
  }

  /** What was last copied here, so that pasting it keeps formulas, looks and all digits. The worker has the cells. */
  private copied:
    | {
        readonly mark: string;
        readonly sheet: number;
        readonly box: CellBox;
        readonly cut: Cut;
        /** The last that was asked for before it. */
        readonly turn: number;
      }
    | undefined;
  /** The marks of cells that were cut and pasted. */
  private readonly spent = new Set<string>();
  private reading: Promise<unknown> | undefined;
  /**
   * Gives the mark that this workbook knows the cells by, and all that goes on the clipboard. For other workbooks the
   * mark there also has the values themselves: the text is rounded as the cells show it. Both are asked for in the
   * same moment, so that no edit comes in between.
   */
  copying(
    sheet: number,
    box: CellBox,
    cut: Cut,
    read: () => Promise<string | undefined>,
  ): { readonly mark: string; readonly whole: Promise<Clip> } {
    if (!this.engine)
      return { mark: "", whole: Promise.reject(new Error("The workbook is not open")) };
    const mark = this.newId();
    this.copied = { mark, sheet, box, cut, turn: this.turns };
    this.uncut();
    const taken = this.engine.call("take", { mark, sheet, box, cut }).catch(() => undefined);
    const whole = Promise.all([read(), taken]).then(([text, values]) => {
      if (text === undefined) throw new Error("No cells");
      return { text, mark: JSON.stringify({ mark, cut, ...values }) };
    });
    const reading = whole
      .catch(() => undefined)
      .then(() => {
        if (this.reading === reading) this.reading = undefined;
      });
    this.reading = reading;
    return { mark: JSON.stringify({ mark, cut }), whole };
  }

  /** `written`: once the cells are on the clipboard. */
  async copies(as: CopyAs, written: Promise<unknown>) {
    await written.then(
      () => this.report((to) => to.copied(as)),
      () => this.report((to) => to.notCopied(as, "engine")),
    );
  }
  copiesTooMany(as: CopyAs) {
    this.report((to) => to.notCopied(as, "too-many"));
  }
  /** Whether the cells in sight could be drawn. */
  drew(isDrawn: boolean) {
    this.report((to) => to.drew(isDrawn));
  }
  /** Whoever pastes was told why it goes nowhere. */
  pasteRefused(refused: Refusal) {
    this.report((to) => to.pasteRefused(refused));
  }
  /** Their version, as `mine` gives it, was handed to them. */
  tookMine() {
    this.report((to) => to.tookMine());
  }

  /** The cells just copied go where they are pasted, unless something else is done first. */
  cutCopied() {
    const { copied } = this;
    if (copied) this.update({ cutting: { sheet: copied.sheet, box: copied.box } });
  }
  uncut() {
    if (this.state.cutting) this.update({ cutting: undefined });
  }

  /** Pastes what is on the clipboard. Cells of this workbook do not have to be read for it first. */
  async paste(
    clip: Clip,
    command: (text: string, copied: CopiedCells | undefined) => SheetCommand,
  ): Promise<SheetResult | undefined> {
    const { text, mark } = clip;
    const refuse = (refused: Refusal) => {
      this.pasteRefused(refused);
      return { ok: false, refused: [refused], count: 1 } as const;
    };
    if (mark === "") {
      if (clip.coming) return refuse(stillCopying);
      return text === "" ? undefined : this.run(command(text, undefined));
    }
    const known = readMark(mark);
    const { copied } = this;
    if (copied && copied.mark === known?.mark) {
      const { sheet, box, cut } = copied;
      const asked = command(text, { cells: { from: { sheet, box } }, cut });
      if (this.state.cutting && asked.kind === "copy") {
        const { sheet: there, to } = asked;
        const at = { row: to.top, col: to.left };
        const move = { kind: "move", sheet, box, to: { sheet: there, at } } as const;
        const last = { row: at.row + box.bottom - box.top, col: at.col + box.right - box.left };
        // They are not where they were copied any more, and are pasted once.
        this.copied = undefined;
        this.spent.add(copied.mark);
        const moving = this.run(move, {}, { anchor: at, focus: last });
        const turn = this.turns;
        const result = await moving;
        if (result?.ok === false && !this.copied && this.turns === turn) {
          // Nothing moved, so they can still go elsewhere.
          this.spent.delete(copied.mark);
          this.copied = copied;
          this.cutCopied();
        }
        return result;
      }
      return this.run(asked, { pastes: copied.mark });
    }
    if (clip.coming) return refuse(stillCopying);
    if (known && this.spent.has(known.mark)) return refuse(copyAgain);
    // The text of marked cells is never taken in their place, for it is rounded.
    if (known && "rows" in known)
      return this.run(command(text, { cells: { rows: known.rows }, cut: known.cut }));
    const inTheirWay = known && "refused" in known ? known.refused : undefined;
    return refuse(inTheirWay ? { ...inTheirWay, why: "copied-cells" } : copyAgain);
  }

  /** Until the edits and the copy that were asked for are done, if there are any. The worker is needed for them. */
  busy(): Promise<unknown> | undefined {
    const asked = [...this.running, ...(this.reading ? [this.reading] : [])];
    return asked.length > 0 ? Promise.allSettled(asked) : undefined;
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

  private keep(command: KeptCommand, turn: number) {
    const index = this.commands.push(command) - 1;
    this.turnsKept.push(turn);
    this.taken = false;
    if ((command.kind === "undo" || command.kind === "redo") && !this.unsaved)
      this.undone = this.commands.length;
    if (this.kept) this.add(() => sheetDrafts.append(this.key, this.owner, index, command));
    else void this.keepAll();
  }

  private keepAll(): Promise<void> {
    this.kept = true;
    const { base, draft: state } = this;
    const commands = [...this.commands];
    return this.queue(async () => {
      if (!(await this.begin({ base, state, commands }))) return false;
      if (this.state.unkept) this.report((to) => to.kept());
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

  /** Whether this session claimed the store, and what is there is of its own edits. */
  private owns = false;
  /** Claims the draft if that did not work on opening. It never takes one that this session has not seen. */
  private async claimed(): Promise<boolean> {
    if (this.owns) return true;
    if (latest.get(this.key) !== this.owner) return false;
    const names = namesOf(this.draft, this.before);
    this.owns = await sheetDrafts.take(this.key, this.owner, names);
    return this.owns;
  }

  private async begin(draft: SheetDraft): Promise<boolean> {
    if (!(await this.claimed()) || !(await sheetDrafts.begin(this.key, this.owner, draft)))
      return false;
    this.filled = true;
    // One that was in its note alone is stored now. Left there, it would count as typed after all of these.
    const noted = draft.commands.filter(({ id }) => id !== undefined && this.entering.delete(id));
    if (noted.length > 0) this.noteTyping();
    this.right();
    return true;
  }

  /** Lists that these edits took the place of, other than by adding to them. The store may still have one. */
  private before: readonly string[] = [];
  /** How many of these edits the file must have before it has all it should of those lists. */
  private whole = 0;
  /** Whether the store has a draft of the file, as far as this session knows. */
  private filled = false;
  /** Whether it has one that the file already has too, and nothing tells so. */
  private leftover = false;

  /** How many edits there were when they had last all been undone, back to what is saved. */
  private undone = 0;

  /** Writes down what the file has of the lists that the store may still have. */
  private note(rests?: string): boolean {
    const { by, was = [], revision, sends } = this.draft;
    // Edits that were all undone are done with, like those that were saved. Unless they are in a save that may still
    // arrive: then it takes the undo to get rid of them.
    const over = sends?.every(({ count }) => count >= this.undone) ?? true;
    const done = !this.unsaved && !this.attempt && !sends?.length;
    const undone = over ? this.undone : 0;
    const saved = done ? this.commands.length : Math.max(this.draft.saved, undone);
    /** Of a list these edits go on from, or of one they took the place of as a whole. */
    const of = (count: number) => {
      const whole = (some: number) => (some >= count ? allOfIt : some);
      return {
        revision,
        saved: done ? allOfIt : saved > 0 ? whole(saved) : 0,
        sends: sends?.map((one) => ({ ...one, count: whole(one.count) })),
        rests,
      };
    };
    const notes = [
      ...this.before.map((one) => [one, of(this.whole)] as const),
      ...was.map((one) => [one.by, of(one.count)] as const),
      [by, { revision, saved, sends, rests }] as const,
    ];
    const noted = savedNotes.add(this.key, Object.fromEntries(notes));
    this.leftover = !noted && this.filled;
    return noted;
  }

  /** Corrects what was noted before a save was known to have failed, if anything. */
  private renote() {
    if (savedNotes.some(this.key)) this.note();
  }

  /** Whether it is noted that this session sent no save besides those known. Before one is sent, that has to go. */
  private ended = false;
  private noteEnd(ended: boolean): boolean {
    const { by, revision, saved, sends } = this.draft;
    const rests = ended ? this.owner : undefined;
    const noted =
      !this.kept || this.writing > 0
        ? this.note(rests)
        : savedNotes.add(this.key, { [by]: { revision, saved, sends, rests } });
    if (noted) this.ended = ended;
    return noted;
  }
  /** Whether a save of the file is under way. It may still arrive when nothing can take note of it any more. */
  private get underWay(): boolean {
    return saving.has(this.key);
  }
  /** Of the saves without an answer, those with later edits than the file has, while one is still under way. */
  private pending(sends: DraftState["sends"], saved: number): DraftState["sends"] {
    const later = this.underWay ? sends?.filter((one) => one.count > saved) : undefined;
    return later?.length ? later : undefined;
  }
  /** Notes the end in the same moment, for there may be no other. */
  end() {
    if (this.waits || this.commands.length === 0) return;
    this.noteEnd(!this.underWay);
  }

  /** The store is right about these edits. An answer to an earlier session can still come. */
  private right() {
    savedNotes.clear(this.key, [this.draft.by, ...this.before]);
    this.before = [];
    this.whole = 0;
    this.leftover = false;
  }

  /** Adds to what this session stored. If that did not work out, the store holds another draft, to be left alone. */
  private add(write: () => Promise<boolean>): Promise<void> {
    return this.queue(() => (this.kept ? write() : Promise.resolve(false)));
  }

  /** How many changes to the store are not in it yet. */
  private writing = 0;
  private queue(write: () => Promise<boolean>): Promise<void> {
    this.writing += 1;
    this.keeping = this.keeping
      .then(write)
      .catch(() => false)
      .then((kept) => {
        this.writing -= 1;
        if (kept) return;
        // The next edit writes everything again.
        this.kept = false;
        if (this.undone > this.draft.saved) this.note();
        if (!this.closed)
          this.update({ message: { kind: "unkept", also: this.told }, unkept: true });
      });
    return this.keeping;
  }

  /** Lets go of what this session had to hold because it could not be stored. */
  private forget() {
    this.release();
    this.stored();
  }
  private release() {
    const rest = (unstored.get(this.key) ?? []).filter(({ owner }) => owner !== this.owner);
    if (rest.length > 0) unstored.set(this.key, rest);
    else unstored.delete(this.key);
  }
  /** Holds it in this window, in place of what this session held so far. */
  private put(one: Unstored, instead?: Unstored) {
    this.release();
    const rest = (unstored.get(this.key) ?? []).filter((other) => other !== instead);
    unstored.set(this.key, [...rest, one]);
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
    // An edit after this needs the whole draft to be stored again.
    this.kept = false;
    this.stored();
    this.keeping = this.keeping
      .then(async () => (await this.claimed()) && sheetDrafts.remove(this.key, this.owner))
      .then(
        (gone) => {
          if (!gone) return this.outlived();
          this.outdated = false;
          this.filled = false;
          savedNotes.clear(this.key, namesOf(this.draft, this.before));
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

  /** Whether another session went on with what this one had stored. */
  private taken = false;
  private get held(): boolean {
    return unstored.get(this.key)?.some(({ owner }) => owner === this.owner) ?? false;
  }
  private hold() {
    if (this.taken || latest.get(this.key) !== this.owner) return;
    const { base, draft: state, owner, before } = this;
    this.put({ owner, before, draft: { base, state, commands: [...this.commands] } });
  }

  private setDraft(state: DraftState): Promise<void> {
    this.draft = state;
    if (!this.kept) return Promise.resolve();
    return this.add(async () => {
      const kept = await sheetDrafts.update(this.key, this.owner, state);
      this.taken = !kept;
      return kept;
    });
  }

  async save(): Promise<void> {
    // Once the file is known to have changed, only a decision may lead to writing it, even if it is back as it was.
    const { engine } = this;
    if (!engine || !this.state.editable || this.state.saving || this.state.changed) return;
    // The file can be left, and even be opened here again, while this waits. Then nobody asked to save what is there.
    const { signal } = this.leaving;
    const typed = this.enterTyping?.();
    if (this.running.size === 0 && !this.unsaved && !this.attempt) return;
    // Asked for in the same moment, the bytes have every edit made until now and none that is made while this goes on.
    const { turns } = this;
    const made = engine.call("save", {}, { signal });
    made.catch(() => undefined);
    await Promise.allSettled(this.running);
    // A refused entry is back in its cell, with the reason beside it: it must not look saved.
    if ((await typed) === false || signal.aborted) return;
    if (!this.state.editable || this.state.saving || this.state.changed) return;
    const count = this.commands.length - this.turnsKept.filter((one) => one > turns).length;
    const unsaved = () => this.unsavedOf(this.commands.slice(0, count));
    if (!unsaved() && !this.attempt) return;
    // Scient quits, or did not after all. The edits stay as unsaved ones if the note cannot be taken back.
    if (this.ended && !this.noteEnd(false)) {
      this.update({ message: { kind: "failed", text: "" } });
      this.report((to) => to.notSaved("not-written"));
      return;
    }
    const startedAt = performance.now();
    this.report((to) => to.saving());
    const before = saving.get(this.key);
    const { promise: over, resolve: done } = Promise.withResolvers<void>();
    saving.set(this.key, over);
    this.update({ saving: true, message: undefined });
    try {
      if (before) {
        // The view before this one is still saving. What comes of it decides what may be sent, if anything.
        await before;
        if (signal.aborted || !this.state.editable || this.state.changed) return;
        this.update({ message: undefined });
      }
      if (this.attempt) {
        if (!(await this.send())) return;
        this.report((to) => to.saved());
      }
      if (!unsaved()) return;
      if (unresolved(this.draft.sends, this.draft.saved)) {
        // It may have reached the file, and that be put back since. A new request would replace that for good.
        this.update({ changed: true, unsure: true });
        this.report((to) => to.notSaved("unconfirmed"));
        return;
      }
      const outcome = await made;
      if (!outcome.ok) {
        this.stopped(outcome.problems);
        this.report((to) => to.notSaved("check-failed"));
        return;
      }
      const { bytes } = outcome;
      const revision = await officeRevision(bytes);
      // From here on it is noted as sent, for whoever opens the file next.
      signal.throwIfAborted();
      const sends = this.draft.sends;
      this.attempt = { bytes, revision, mutationId: this.newId(), count, before: sends };
      if (await this.send()) this.report((to) => to.saved(performance.now() - startedAt));
    } catch (cause) {
      const attempt = this.attempt && unanswered(this.attempt);
      this.attempt = attempt;
      const kind = attempt ? "unconfirmed" : "failed";
      this.update({ message: { kind, text: textOf(cause) } });
      // Stopped because the file was left, it did not fail.
      if (attempt || !signal.aborted)
        this.report((to) => to.notSaved(attempt ? "unconfirmed" : "engine"));
      if (attempt) this.tell(attempt.revision, { how: "unknown", attempt });
    } finally {
      // Until the view that has the file now knows, this counts as under way.
      await this.telling;
      if (saving.get(this.key) === over) saving.delete(this.key);
      done();
      this.update({ saving: false, dirty: this.unsaved });
      await active.get(this.key)?.rested();
    }
  }

  /** What the document that has the file now is still being told of the saves of this one. */
  private telling: Promise<void> = Promise.resolve();
  /** Tells how a save ended to the document that has the file now, if this one was closed in the meantime. */
  private tell(revision: string, failed?: Failed) {
    const { message } = this.state;
    const telling = this.telling.then(async () => {
      const now = active.get(this.key);
      if (now && now !== this) await now.hears(revision, failed, message);
    });
    // Whatever happens there, the next save of the file must get its turn.
    this.telling = telling.catch(() => undefined);
  }

  /** How a save ended that was sent before the file was opened here. These edits may go on from what it holds. */
  async hears(revision: string, failed: Failed | undefined, message?: SheetMessage) {
    await this.loading?.catch(() => undefined);
    if (!failed) {
      this.noticed(revision, true);
      return;
    }
    const { draft } = this;
    const sent = draft.sends?.find((one) => one.revision === revision);
    // Seen in the file since, let go of, or gone on without: then it is of no more concern here.
    if (!sent || (sent.decided && failed.how !== "unchanged")) return;
    if (failed.how === "unknown") {
      const { attempt } = failed;
      // Without the request, or with edits in it that are not known here, the next save asks.
      if (attempt && !sent.more) this.attempt = { ...attempt, count: sent.count };
      if (!this.state.message) this.update({ message });
      return;
    }
    // One with the same bytes, sent before that, can still arrive.
    const same = failed.before?.filter((one) => one.revision === revision) ?? [];
    const sends = [...(draft.sends ?? []).filter((one) => one !== sent), ...same];
    // With all of it undone there is nothing to decide.
    const asks = failed.how === "changed" && this.unsaved;
    await this.setDraft({ ...draft, sends, changed: asks || draft.changed });
    this.renote();
    if (asks) this.update({ changed: true, unsure: false });
    else if (!this.state.message) this.update({ message });
    if (this.held) this.hold();
  }

  /** After the last save of the file: one closed during it can be at rest now. */
  async rested(): Promise<void> {
    await closing.get(this.key);
    if (!this.closed || this.underWay) return;
    await this.rest();
    this.retire();
  }

  /** Sends the attempt. True once the file is known to hold it. */
  private async send(): Promise<boolean> {
    const { attempt } = this;
    if (!attempt) return false;
    const { bytes, revision, mutationId, count } = attempt;
    const earlier = this.draft.sends?.filter((one) => one.revision !== revision) ?? [];
    await this.setDraft({
      ...this.draft,
      sends: [...earlier, { revision, count }],
    });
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
      const before = earlier.find((one) => one.revision === currentRevision);
      if (before?.more) {
        // The save before this one did arrive, with edits these bytes do not hold. The file has to be opened anew.
        this.attempt = undefined;
        await this.setDraft({ ...this.draft, sends: earlier });
        this.update({ changed: true });
        this.report((to) => to.notSaved("changed"));
        this.tell(revision, { how: "changed", before: attempt.before });
        return false;
      }
      if (before) {
        // The save before this one did arrive. These bytes hold its edits too.
        await this.landed(before.revision, before.count);
        this.attempt = { ...attempt, mutationId: this.newId(), before: undefined };
        return this.send();
      }
      const conflict = failure === "revision_conflict";
      // Whether a file is read-only is asked before anything else, so the server does not say more.
      const untouched =
        conflict || cause.publicationOutcome === "unchanged" || failure === "read_only_in_files";
      const lost = attempt.before?.some((one) => one.revision === revision && !one.decided);
      const kind =
        failure === "recovery_required" ? "recovery" : untouched ? "failed" : "unconfirmed";
      const why = conflict
        ? "changed"
        : failure === "read_only_in_files"
          ? "read-only"
          : failure === "recovery_required"
            ? "needs-review"
            : untouched
              ? "not-written"
              : "unconfirmed";
      this.report((to) => to.notSaved(why));
      // The same request finds out what became of an earlier one. Not for ever: these bytes may be what is wrong.
      if (!conflict && (!untouched || lost) && !attempt.again) {
        this.attempt = { ...unanswered(attempt), again: true };
        this.update({ message: { kind, text: cause.message } });
        this.tell(revision, { how: "unknown", attempt: this.attempt });
        return false;
      }
      this.attempt = undefined;
      const changed = conflict ? true : this.draft.changed;
      const sends = untouched ? attempt.before : [...earlier, { revision, count }];
      await this.setDraft({ ...this.draft, sends, changed });
      if (untouched) this.renote();
      if (conflict) this.update({ changed: true });
      else this.update({ message: { kind, text: cause.message } });
      if (!untouched) this.tell(revision, { how: "unknown", attempt: undefined });
      else {
        const how = conflict ? "changed" : "unchanged";
        this.tell(revision, { how, before: attempt.before });
      }
      return false;
    }
  }

  private arrivals = 0;
  /** The file in the project holds the first `count` edits, and has this revision. */
  private async landed(revision: string, count: number): Promise<void> {
    this.arrivals++;
    this.undone = 0;
    const storing = this.setDraft({
      ...this.draft,
      revision,
      saved: count,
      sends: this.pending(this.draft.sends, count),
      changed: undefined,
      outside: undefined,
    });
    // Before anything that can take time, or fail.
    this.note();
    // The file may have been opened again since, with these edits as not saved yet.
    this.tell(revision);
    await storing;
    await this.tidy();
    if (this.kept) this.right();
    const { message } = this.state;
    const unkept = message?.kind === "unkept" && this.unsaved;
    const over =
      message?.kind === "clashes" ||
      message?.kind === "unkept" ||
      (message?.kind === "unconfirmed" && !this.attempt);
    const rest = this.leftover ? ({ kind: "leftover" } as const) : over ? undefined : message;
    this.update({
      changed: false,
      message: unkept ? { kind: "unkept" } : rest,
      ...(!this.unsaved && { unkept: false }),
    });
  }

  /**
   * Looks at the file in the project, and tells whether it should be opened again. What is read while a save is under
   * way can be from before it, so the file is read again after one.
   */
  async look(read: () => Promise<string | undefined>): Promise<boolean> {
    let revision: string | undefined;
    let arrivals: number;
    do {
      await this.saved();
      ({ arrivals } = this);
      revision = await read();
    } while (revision !== undefined && (this.state.saving || arrivals !== this.arrivals));
    return revision !== undefined && this.noticed(revision);
  }
  private saved(): Promise<void> {
    if (!this.state.saving) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = this.subscribe(() => {
        if (this.state.saving) return;
        stop();
        resolve();
      });
    });
  }

  /**
   * The file in the project has this revision now. Tells whether it should be opened again. A save of this document
   * has its own answer, unless it only waits for the one that this is `told` of.
   */
  noticed(revision: string, told = false): boolean {
    const { draft, state } = this;
    if (draft.revision === "" || (state.saving && !told)) return false;
    if (revision === draft.revision) return false;
    const sent = draft.sends?.find((one) => one.revision === revision);
    // Opened anew, the file also has what this window does not know of. The edits since go there by themselves.
    if (sent?.more) return true;
    if (sent) {
      // A save that arrived, though its answer did not, or not yet.
      if (this.attempt?.revision === revision) this.attempt = undefined;
      // The document that sent it has told of it already.
      if (!told) this.report((to) => to.saved());
      void this.landed(revision, sent.count).then(() => this.update({ dirty: this.unsaved }));
      return false;
    }
    if (!this.unsaved && !state.changed) return true;
    if (!state.changed) void this.setDraft({ ...draft, changed: true });
    this.update({ changed: true, unsure: false });
    return false;
  }

  /**
   * Whether this can be left now with nothing that only this window would have. Tries again to store what is not. A
   * cell still being typed is stored once it is left, so the store has to work for that too.
   */
  async settled(): Promise<boolean> {
    for (;;) {
      await this.saved();
      await Promise.allSettled(this.running);
      await this.keeping;
      if (this.running.size > 0 || this.writing > 0 || this.state.saving) continue;
      if (this.state.mode === "opening") return !unstored.has(this.key);
      const { turns, typing } = this;
      if (this.state.editable && !this.waits && (this.unsaved || this.state.typing))
        await (this.kept ? this.setDraft(this.draft) : this.keepAll());
      // People go on meanwhile, and only what is there now may be left behind.
      if (this.turns === turns && this.typing === typing) return !this.state.unkept;
    }
  }

  /**
   * Called before the worker is closed. Edits that are not saved stay in the draft store. Those that it does not take
   * stay in this window, for when the file is opened again: by Keep, a reload, or coming back to it.
   */
  close(): Promise<void> {
    if (this.loading) shown.set(this.key, this.waits ? (this.waiting ?? "") : this.draft.by);
    const closed = Promise.all([closing.get(this.key), this.leave()]).then(() => {
      if (closing.get(this.key) === closed) closing.delete(this.key);
    });
    closing.set(this.key, closed);
    return closed;
  }

  /** Whether this was left. What it did not store is held for the file then, not here. */
  get gone(): boolean {
    return this.closed;
  }

  /** Whether the cells are closing right now, and what they still hold is taken. */
  private parting = false;
  private async leave(): Promise<void> {
    const { opening } = this;
    this.closed = true;
    this.parting = this.state.editable;
    this.opened = undefined;
    this.engine = undefined;
    this.copied = undefined;
    this.leaving.abort();
    const release = this.unlock;
    this.unlock = undefined;
    // The cells close with this. What is still being typed is kept in the same moment, before the file is let go.
    this.update({ cutting: undefined });
    if (this.aside) void this.enterLeft(this.aside.entry);
    this.aside = undefined;
    await new Promise((resolve) => setTimeout(resolve));
    this.parting = false;
    await opening;
    while (this.running.size > 0) await Promise.all(this.running);
    await this.keeping;
    if (this.commands.length > 0) await this.putAway();
    if (!this.held && this.entering.size > 0) {
      this.entering.clear();
      this.noteTyping();
    }
    const { message } = this.state;
    if (!this.seen && !this.outran && message?.kind === "refused") untold.set(this.key, message);
    // For the button of a reader that looked while this was closing.
    this.update({});
    // Until a save under way is over, there is something to be told, and to be noted if the page goes.
    if (!this.underWay) this.retire();
    release?.();
  }
  private retire() {
    if (!this.held && active.get(this.key) === this) active.delete(this.key);
  }

  /** Stores that this session was closed. During a save that has to wait until it is over. */
  private rest(): Promise<void> {
    return this.setDraft({ ...this.draft, rests: this.underWay ? undefined : this.owner });
  }

  /** Tries once more to store what is left, and holds it in this window if that fails. */
  private async putAway(): Promise<void> {
    // With a save still unanswered, the file may have what was undone since.
    if (!this.unsaved && !this.attempt && !this.draft.sends?.length) {
      this.kept = false;
      return this.drop();
    }
    await this.rest();
    if (this.kept) return;
    // With everything undone, what is left is the undo of a save that may still arrive.
    if (this.draft.saved > 0 && this.unsaved) await this.tidy();
    else await this.keepAll();
    if (this.kept) return;
    this.note();
    this.hold();
  }
}

/** Whether a file that is not open has nothing that only this window has. */
export async function settledFile(file: SheetFile): Promise<boolean> {
  const key = keyOf(file);
  await closing.get(key);
  return !unstored.has(key);
}
/** Whether edits of a file wait for its editor. This neither claims nor changes them. */
async function waiting(key: string): Promise<boolean> {
  await closing.get(key);
  const document = active.get(key);
  const { mode, dirty, typing, changed } = document?.snapshot() ?? opening;
  if (mode === "editing" && !document?.gone) return dirty || typing || changed;
  if (typingNotes.read(key) || untold.has(key)) return true;
  const drafts = [
    ...(unstored.get(key) ?? []).map(({ draft }) => draft),
    await sheetDrafts.peek(key).catch(() => undefined),
  ];
  return drafts.some((draft) => {
    if (!draft) return false;
    const { commands, state } = savedNotes.applied(key, draft);
    return unsavedAfter(commands, state.saved);
  });
}
/** Tells whether a file that is only read has unsaved edits, now and when that changes. */
export function watchUnsaved(file: SheetFile, tell: (unsaved: boolean) => void): () => void {
  const key = keyOf(file);
  let looks = 0;
  const look = async () => {
    const turn = ++looks;
    const unsaved = await waiting(key);
    if (turn === looks) tell(unsaved);
  };
  void look();
  // Its editor can still be there out of sight, with a save under way.
  const stop = active.get(key)?.subscribe(() => void look());
  // Another window can leave edits, or save them.
  const signs = ["focus", "storage"];
  const again = () => void look();
  for (const sign of signs) window.addEventListener(sign, again);
  return () => {
    looks = -1;
    stop?.();
    for (const sign of signs) window.removeEventListener(sign, again);
  };
}

/** Once the file was left, the message is all that is left of what was typed, so it has that too. */
/** What was opened, with the cells as kept edits left them. It still begins where the file does. */
function opened(value: Opened, layout: Opened["layout"]): Opened {
  const { frozenRows, frozenCols, contentWidth, contentHeight } = layout.info;
  const info = { ...value.layout.info, frozenRows, frozenCols, contentWidth, contentHeight };
  return { ...value, layout: { ...layout, info } };
}

function withText({ cell, reason, why }: Refusal, command: SheetCommand): Refusal {
  const text = command.kind === "enter" ? command.text : "";
  return { cell: `${cell} ${text}`.trim(), reason, why };
}

function textOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
