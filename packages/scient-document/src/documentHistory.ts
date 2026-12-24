import {
  composeSourcePatches,
  invertSourcePatches,
  mapDocumentSelection,
  rebaseSourcePatches,
  type DocumentSelection,
  type ExactSourcePatch,
} from "./sourceChange.ts";

/**
 * `auto` joins the open step from the same origin when soon and adjacent;
 * `new` is its own step; `join` extends the previous step if nothing came
 * between; `skip` is no step, and history moves over it like an outside change.
 */
export type DocumentHistoryMode = "auto" | "new" | "join" | "skip";

export interface DocumentHistoryRecord {
  readonly origin: string;
  readonly mode?: DocumentHistoryMode;
  readonly selectionBefore?: DocumentSelection | null;
  readonly selectionAfter?: DocumentSelection | null;
  readonly time: number;
}

export interface DocumentHistoryOptions {
  /** Typing after a longer pause starts a new step. */
  readonly groupDelayMs?: number;
  /** Undo steps kept; the oldest go first. */
  readonly maxSteps?: number;
  /** UTF-16 code units of patch text kept across both stacks. */
  readonly maxChars?: number;
}

interface HistoryStep {
  /** Relative to the text before the step. */
  readonly forward: readonly ExactSourcePatch[];
  readonly origin: string;
  readonly selectionBefore: DocumentSelection | null;
  readonly selectionAfter: DocumentSelection | null;
  /** The last change's new text, in after-step offsets, for joining adjacent typing. */
  readonly lastRange: { readonly from: number; readonly to: number } | null;
  readonly lastTime: number;
  readonly open: boolean;
  readonly chars: number;
}

/** What undo or redo would apply next; nothing has changed yet. */
export interface DocumentHistoryPlan {
  /** The edit version it applies to. Taking it at any other version is refused as stale. */
  readonly basedOnVersion: number;
  /** Relative to that version's text. */
  readonly patches: readonly ExactSourcePatch[];
  /** Where to put the selection once applied, in the resulting text. */
  readonly selection: DocumentSelection | null;
}

function charsOf(patches: readonly ExactSourcePatch[]): number {
  let chars = 0;
  for (const patch of patches) chars += patch.removed.length + patch.replacement.length;
  return chars;
}

function lastRangeOf(
  patches: readonly ExactSourcePatch[],
): { readonly from: number; readonly to: number } | null {
  if (patches.length === 0) return null;
  let delta = 0;
  let from = 0;
  let to = 0;
  patches.forEach((patch, index) => {
    const start = patch.start + delta;
    if (index === 0) from = start;
    to = start + patch.replacement.length;
    delta += patch.replacement.length - (patch.end - patch.start);
  });
  return { from, to };
}

/** The caret after applying `patches`: the end of the last changed text. */
function caretAfter(patches: readonly ExactSourcePatch[]): DocumentSelection | null {
  const range = lastRangeOf(patches);
  return range === null ? null : { anchor: range.to, head: range.to };
}

function touches(
  patches: readonly ExactSourcePatch[],
  range: { readonly from: number; readonly to: number },
): boolean {
  return patches.every((patch) => patch.start <= range.to && patch.end >= range.from);
}

/**
 * A document's one undo history, as exact composed patches. Changes that are
 * not steps move every step; a step whose text such a change touched is
 * dropped with every older one, never applied over someone else's text.
 */
export class DocumentHistory {
  private undoSteps: HistoryStep[] = [];
  private redoSteps: HistoryStep[] = [];
  /** The top undo step was the last change: `join` may extend it. */
  private topIsLatest = false;
  private readonly groupDelayMs: number;
  private readonly maxSteps: number;
  private readonly maxChars: number;

  constructor(options: DocumentHistoryOptions = {}) {
    this.groupDelayMs = options.groupDelayMs ?? 500;
    this.maxSteps = options.maxSteps ?? 200;
    this.maxChars = options.maxChars ?? 8_000_000;
  }

  get canUndo(): boolean {
    return this.undoSteps.length > 0;
  }

  get canRedo(): boolean {
    return this.redoSteps.length > 0;
  }

  get undoDepth(): number {
    return this.undoSteps.length;
  }

  get redoDepth(): number {
    return this.redoSteps.length;
  }

  /** A local change was applied to the current text. */
  record(patches: readonly ExactSourcePatch[], record: DocumentHistoryRecord): void {
    if (patches.length === 0) return;
    const mode = record.mode ?? "auto";
    if (mode === "skip") {
      this.rebase(patches);
      return;
    }
    this.redoSteps = [];
    const top = this.undoSteps.at(-1);
    const joinable =
      top !== undefined &&
      ((mode === "join" && this.topIsLatest) ||
        (mode === "auto" &&
          top.open &&
          this.topIsLatest &&
          top.origin === record.origin &&
          record.time - top.lastTime < this.groupDelayMs &&
          top.lastRange !== null &&
          touches(patches, top.lastRange)));
    if (joinable) {
      const forward = composeSourcePatches(top.forward, patches);
      this.undoSteps[this.undoSteps.length - 1] = {
        forward,
        origin: top.origin,
        selectionBefore: top.selectionBefore,
        selectionAfter: record.selectionAfter ?? caretAfter(patches),
        lastRange: lastRangeOf(patches),
        lastTime: record.time,
        open: mode !== "join" || top.open,
        chars: charsOf(forward),
      };
      // Composing may cancel out entirely (typing then deleting the same text).
      if (forward.length === 0) this.undoSteps.pop();
    } else {
      this.undoSteps.push({
        forward: [...patches],
        origin: record.origin,
        selectionBefore: record.selectionBefore ?? null,
        selectionAfter: record.selectionAfter ?? caretAfter(patches),
        lastRange: lastRangeOf(patches),
        lastTime: record.time,
        open: mode === "auto",
        chars: charsOf(patches),
      });
    }
    this.topIsLatest = this.undoSteps.length > 0;
    this.trim();
  }

  /** A view switch or explicit boundary: the next change starts a new step. */
  closeGroup(): void {
    const top = this.undoSteps.at(-1);
    if (top?.open) this.undoSteps[this.undoSteps.length - 1] = { ...top, open: false };
  }

  planUndo(): Omit<DocumentHistoryPlan, "basedOnVersion"> | null {
    const step = this.undoSteps.at(-1);
    if (step === undefined) return null;
    const patches = invertSourcePatches(step.forward);
    return { patches, selection: step.selectionBefore ?? caretAfter(patches) };
  }

  planRedo(): Omit<DocumentHistoryPlan, "basedOnVersion"> | null {
    const step = this.redoSteps.at(-1);
    if (step === undefined) return null;
    return {
      patches: step.forward,
      selection: step.selectionAfter ?? caretAfter(step.forward),
    };
  }

  /** The planned undo was applied: its step moves to redo. */
  commitUndo(): void {
    const step = this.undoSteps.pop();
    if (step === undefined) return;
    this.redoSteps.push({ ...step, open: false });
    this.topIsLatest = false;
  }

  commitRedo(): void {
    const step = this.redoSteps.pop();
    if (step === undefined) return;
    this.undoSteps.push({ ...step, open: false });
    this.topIsLatest = false;
  }

  clear(): void {
    this.undoSteps = [];
    this.redoSteps = [];
    this.topIsLatest = false;
  }

  /**
   * A change that is not a step (an outside update, a skipped derived change)
   * was applied to the current text. Move both stacks over it.
   */
  rebase(patches: readonly ExactSourcePatch[]): void {
    this.topIsLatest = false;
    if (patches.length === 0) return;
    this.undoSteps = rebaseStack(this.undoSteps, patches, "undo");
    this.redoSteps = rebaseStack(this.redoSteps, patches, "redo");
  }

  private trim(): void {
    let chars = 0;
    for (const step of this.undoSteps) chars += step.chars;
    for (const step of this.redoSteps) chars += step.chars;
    let drop = Math.max(0, this.undoSteps.length - this.maxSteps);
    while (drop < this.undoSteps.length - 1 && chars > this.maxChars) {
      chars -= this.undoSteps[drop]!.chars;
      drop += 1;
    }
    if (drop > 0) this.undoSteps = this.undoSteps.slice(drop);
  }
}

/**
 * Move a stack (newest last) over `foreign`, a change to the current text: the
 * top undo step's after-text, or the top redo step's before-text. A step it
 * would touch is dropped with everything below it.
 */
function rebaseStack(
  steps: readonly HistoryStep[],
  foreign: readonly ExactSourcePatch[],
  kind: "undo" | "redo",
): HistoryStep[] {
  const kept: HistoryStep[] = [];
  let carried: readonly ExactSourcePatch[] = foreign;
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]!;
    if (carried.length === 0) {
      kept.push(step);
      continue;
    }
    if (kind === "undo") {
      // `carried` applies to the step's after-text.
      const inverse = invertSourcePatches(step.forward);
      const movedInverse = rebaseSourcePatches(inverse, carried);
      const nextCarried = rebaseSourcePatches(carried, inverse);
      if (movedInverse === null || nextCarried === null) break;
      const forward = invertSourcePatches(movedInverse);
      kept.push({
        ...step,
        forward,
        selectionAfter:
          step.selectionAfter === null ? null : mapDocumentSelection(carried, step.selectionAfter),
        selectionBefore:
          step.selectionBefore === null
            ? null
            : mapDocumentSelection(nextCarried, step.selectionBefore),
        lastRange: null,
        open: false,
      });
      carried = nextCarried;
    } else {
      // `carried` applies to the step's before-text.
      const movedForward = rebaseSourcePatches(step.forward, carried);
      const nextCarried = rebaseSourcePatches(carried, step.forward);
      if (movedForward === null || nextCarried === null) break;
      kept.push({
        ...step,
        forward: movedForward,
        selectionBefore:
          step.selectionBefore === null
            ? null
            : mapDocumentSelection(carried, step.selectionBefore),
        selectionAfter:
          step.selectionAfter === null
            ? null
            : mapDocumentSelection(nextCarried, step.selectionAfter),
        lastRange: null,
        open: false,
      });
      carried = nextCarried;
    }
  }
  return kept.toReversed();
}
