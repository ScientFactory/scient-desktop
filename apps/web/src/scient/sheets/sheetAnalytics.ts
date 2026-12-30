import type { OfficeAction, OfficeReason } from "@scientfactory/analytics/office";
import type { RefusalWhy, SheetCommand, SheetResult } from "@scientfactory/scient-sheets";

import type { OfficeEditing } from "../office/officeAnalytics";
import type { SheetDocument } from "./sheetDocument";

type Kind = SheetCommand["kind"];
const ACTIONS: Readonly<Record<Exclude<Kind, "enter" | "insert" | "remove">, OfficeAction>> = {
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
    default:
      return ACTIONS[command.kind];
  }
}

/**
 * What the Excel editor reports of its use, across every opening of the workbook in one view. It is
 * told of commands and results, and passes on which kind they were: no cell, value or message.
 */
export class SheetAnalytics {
  readonly #file: OfficeEditing;
  /** What came of the kept edits is known before the cells are on show, and told after. */
  #waiting: (() => void)[] = [];
  #hasConflict = false;
  #isUnkept = false;

  constructor(file: OfficeEditing) {
    this.#file = file;
  }

  /** Follows one opening of the workbook. `original` is only looked at for what kind of things it has. */
  follow(document: SheetDocument, original: ArrayBuffer): () => void {
    let last = document.snapshot();
    let stopDrawing: (() => void) | undefined;
    let watched: Element | null = null;
    let unwatch: (() => void) | undefined;
    const drawn = (grid: Element) => {
      this.#file.ready(original);
      for (const tell of this.#waiting.splice(0)) tell();
      const root = grid.closest("[data-office-editor]");
      if (root === null || root === watched) return;
      unwatch?.();
      watched = root;
      unwatch = this.#file.watch(root);
    };
    const see = () => {
      const state = document.snapshot();
      const { mode, grid, changed, unkept } = state;
      if (mode !== last.mode) {
        if (mode === "reading") this.#file.failed("unsupported");
        if (mode === "elsewhere") this.#file.failed("other-window");
      }
      if (grid !== last.grid) {
        stopDrawing?.();
        stopDrawing =
          grid &&
          grid.watch(() => {
            stopDrawing?.();
            if (document.snapshot().mode === "editing") drawn(grid.root);
          });
      }
      last = state;
      if (mode !== "editing") return;
      if (changed !== this.#hasConflict) {
        this.#hasConflict = changed;
        if (changed) this.#problem("merge", "changed");
        else this.#later(() => this.#file.worked("merge"));
      }
      if (unkept !== this.#isUnkept) {
        this.#isUnkept = unkept;
        if (unkept) this.#problem("draft", "not-written");
        else this.#later(() => this.#file.worked("draft"));
      }
    };
    const stop = document.subscribe(see);
    see();
    return () => {
      stop();
      stopDrawing?.();
      unwatch?.();
      this.#waiting = [];
    };
  }

  /** They let their edits go, so what comes next puts nothing right. */
  discarded() {
    this.#hasConflict = false;
    this.#isUnkept = false;
  }

  /** A command was carried out or refused. Without a result, the workbook did not answer. */
  ran(command: SheetCommand, result: SheetResult | undefined) {
    const action = actionOf(command);
    if (result === undefined) this.#edit("failed", action, "engine");
    else if (!result.ok) {
      // With no reason of its own, it was left out after another that was refused.
      const [first] = result.refused;
      if (first) this.#edit("refused", action, first.why);
    } else if (result.box) this.#file.did(action);
  }
  /** A row or column has another size, or not: undefined when the workbook did not answer. */
  sized(isDone: boolean | undefined) {
    if (isDone) this.#file.did("resize");
    else if (isDone === undefined) this.#edit("failed", "resize", "engine");
  }
  pasteRefused(why: RefusalWhy) {
    this.#edit("refused", "paste", why);
  }
  copied(as: "copy" | "cut") {
    this.#file.did(as);
  }
  notCopied(as: "copy" | "cut", reason: "engine" | "too-many") {
    this.#edit(reason === "engine" ? "failed" : "refused", as, reason);
  }
  /** The cells on screen were drawn, or could not be. */
  drew(isDrawn: boolean) {
    if (isDrawn) this.#file.worked("draw");
    else if (this.#file.isReady) this.#problem("draw", "engine");
    else this.#file.failed("engine");
  }

  saving() {
    this.#file.did("save");
  }
  saved(ms?: number) {
    this.#file.worked("save", ms);
  }
  notSaved(reason: OfficeReason) {
    this.#problem("save", reason);
  }
  /** Their version was downloaded beside the changed file, or could not be made. */
  tookMine(failed?: "check-failed" | "engine") {
    if (failed) return this.#problem("copy", failed);
    this.#file.worked("copy");
    this.#file.gaveUp("copy");
  }

  /** Edits kept from before are in the workbook again. Undefined: all of them. */
  restored(refused?: RefusalWhy) {
    if (refused === undefined) this.#later(() => this.#file.worked("draft"));
    else this.#problem("draft", refused, "refused");
  }
  /** The kept edits could not even be read. */
  unread() {
    this.#problem("draft", "unavailable");
  }
  /** Not all edits could go to the file that changed. */
  notMerged(why: RefusalWhy) {
    this.#problem("merge", why, "refused");
  }

  #later(tell: () => void) {
    if (this.#file.isReady) tell();
    else this.#waiting.push(tell);
  }
  #edit(result: "failed" | "refused", action: OfficeAction, reason: OfficeReason) {
    this.#file.problem({ step: "edit", result, action, reason, shown: true });
  }
  #problem(
    step: "save" | "draft" | "merge" | "copy" | "draw",
    reason: OfficeReason,
    result: "failed" | "refused" = "failed",
  ) {
    this.#later(() => this.#file.problem({ step, result, reason, shown: true }));
  }
}
