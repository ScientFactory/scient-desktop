import type { OfficeAction, OfficeReason, OfficeVia } from "@scientfactory/analytics/office";
import type {
  LookChange,
  LookToggle,
  Refusal,
  RefusalWhy,
  SheetCommand,
  SheetResult,
} from "@scientfactory/scient-sheets";

import type { OfficeEditing } from "../office/officeAnalytics";
import { safely } from "../office/safely";
import type { SheetDocument } from "./sheetDocument";

export type CopyAs = "copy" | "cut";
type Kind = SheetCommand["kind"];
const ACTIONS: Readonly<
  Record<Exclude<Kind, "enter" | "insert" | "remove" | "format">, OfficeAction>
> = {
  paste: "paste",
  set: "paste",
  copy: "paste",
  fill: "fill",
  clear: "clear",
  replace: "replace-all",
  markText: "column-as-text",
  choose: "reading-choose",
  put: "other",
  size: "resize",
  move: "cells-move",
  undo: "undo",
  redo: "redo",
};
/** What someone did. Of what they typed only whether it is a formula counts, and that stays here. */
function actionOf(command: SheetCommand): OfficeAction {
  switch (command.kind) {
    case "enter":
      if (command.item !== undefined) return "choose-item";
      return command.text.trimStart().startsWith("=") ? "formula" : "type";
    case "insert":
      return `${command.axis}-insert`;
    case "remove":
      return `${command.axis}-delete`;
    case "format":
      return formatOf(command.change);
    default:
      return ACTIONS[command.kind];
  }
}
function formatOf(change: LookChange | LookToggle): OfficeAction {
  if ("toggle" in change) return change.toggle;
  if (change.bold !== undefined) return "bold";
  if (change.italic !== undefined) return "italic";
  if (change.underline !== undefined) return "underline";
  if (change.textColor !== undefined) return "text-color";
  if (change.fillColor !== undefined) return "cell-style";
  return change.align !== undefined ? "align" : "number-format";
}

/**
 * What the Excel editor reports of its use, across every opening of the workbook in one view. It is
 * told of commands and results, and passes on which kind they were: no cell, value or message.
 */
export class SheetAnalytics {
  readonly #file: OfficeEditing;
  #hasConflict = false;
  /** The opening that is known to have failed. More can go wrong with it, but it is one failure. */
  #failed: number | undefined;
  #count = 0;

  constructor(file: OfficeEditing) {
    this.#file = file;
  }

  /**
   * Follows the workbook as it was opened for the `count`th time. `original` is only looked at for
   * what kind of things it has.
   */
  follow(document: SheetDocument, original: ArrayBuffer, count: number): () => void {
    this.#count = count;
    let last = document.snapshot();
    let isUnkept = false;
    let stopDrawing: (() => void) | undefined;
    let watched: Element | null = null;
    let unwatch: (() => void) | undefined;
    const drawn = (grid: Element) => {
      this.#file.ready(original);
      const root = grid.closest("[data-office-editor]");
      if (root === null || root === watched) return;
      unwatch?.();
      watched = root;
      unwatch = this.#file.watch(root);
    };
    const see = () => {
      const state = document.snapshot();
      const { mode, grid, changed, unsure, unkept } = state;
      if (mode !== last.mode) {
        if (mode === "reading") this.failed("unsupported", count);
        if (mode === "elsewhere") this.failed("other-window", count);
      }
      if (grid !== last.grid) {
        stopDrawing?.();
        stopDrawing =
          grid &&
          grid.watch(() =>
            safely(() => {
              stopDrawing?.();
              if (document.snapshot().mode === "editing") drawn(grid.root);
            }),
          );
      }
      last = state;
      if (mode !== "editing") return;
      if (changed && !this.#hasConflict)
        // The file can also be as they left it, with a save in between that nobody can account for.
        this.#problem("merge", unsure ? "unconfirmed" : "changed");
      this.#hasConflict = changed;
      if (unkept && !isUnkept) this.#problem("draft", "not-written");
      isUnkept = unkept;
    };
    const stop = document.subscribe(() => safely(see));
    safely(see);
    return () => {
      stop();
      stopDrawing?.();
      unwatch?.();
    };
  }
  failed(reason: OfficeReason, count: number) {
    if (this.#failed === count) return;
    this.#failed = count;
    if (this.#file.isReady) this.#problem("draw", reason);
    else this.#file.failed(reason);
  }

  /** How they ask for what they ask for now. By the time it is done they can be elsewhere. */
  get via(): OfficeVia | undefined {
    return this.#file.via;
  }
  /** A command was carried out or refused. Without a result, the workbook did not answer. */
  ran(command: SheetCommand, result: SheetResult | undefined, via: OfficeVia | undefined) {
    const action = actionOf(command);
    if (result === undefined) this.#edit("failed", action, "engine");
    else if (!result.ok) {
      // With no reason of its own, it was left out after another that was refused.
      const [first] = result.refused;
      if (first) this.#edit("refused", action, first.why);
    } else if (result.box) this.#file.did(action, via);
  }
  /** A row or column has another size, or not: undefined when the workbook did not answer. */
  sized(isDone: boolean | undefined, via: OfficeVia | undefined) {
    if (isDone) this.#file.did("resize", via);
    else if (isDone === undefined) this.#edit("failed", "resize", "engine");
  }
  pasteRefused({ why }: Refusal) {
    this.#edit("refused", "paste", why);
  }
  copied(as: CopyAs, via: OfficeVia | undefined) {
    this.#file.did(as, via);
  }
  notCopied(as: CopyAs, reason: "engine" | "too-many") {
    this.#edit(reason === "engine" ? "failed" : "refused", as, reason);
  }
  /** The cells on screen were drawn, or could not be. */
  drew(isDrawn: boolean) {
    if (isDrawn) this.#file.worked("draw");
    else if (this.#file.isReady) this.#problem("draw", "engine");
    else this.failed("engine", this.#count);
  }

  saving(via: OfficeVia | undefined) {
    this.#file.did("save", via);
  }
  saved(ms?: number) {
    this.#file.worked("save", ms);
  }
  notSaved(reason: OfficeReason) {
    this.#problem("save", reason);
  }
  /** The download of their version, beside the changed file, was started. */
  tookMine() {
    this.#file.worked("copy");
    this.#file.gaveUp("copy");
  }
  noMine(reason: "check-failed" | "engine") {
    this.#problem("copy", reason);
  }

  /** Edits kept from before are in the workbook again, or could be stored after all. */
  kept() {
    this.#file.worked("draft");
  }
  /** Not all of the edits kept from before could be carried out again. */
  notRestored({ why }: Refusal) {
    this.#problem("draft", why, "refused");
  }
  /** The kept edits could not even be read. */
  unread() {
    this.#problem("draft", "unavailable");
  }
  /** Edits went into the file that had changed. */
  merged() {
    this.#file.worked("merge");
  }
  /** They let go of the edits that the changed file does not have. */
  discarded() {
    this.#file.settled("merge");
  }
  notMerged(why: RefusalWhy) {
    this.#problem("merge", why, "refused");
  }

  #edit(result: "failed" | "refused", action: OfficeAction, reason: OfficeReason) {
    this.#file.problem({ step: "edit", result, action, reason, shown: true });
  }
  #problem(
    step: "save" | "draft" | "merge" | "copy" | "draw",
    reason: OfficeReason,
    result: "failed" | "refused" = "failed",
  ) {
    this.#file.problem({ step, result, reason, shown: true });
  }
}
