import { linesName, type SheetBook } from "./book.ts";
import { boxName, type CellBox, cellName, columnName } from "./refs.ts";
import type { Refusal, SheetCommand, SheetResult } from "./session.ts";
import { copyable, copyAgain, type Cut, TakenCells } from "./taken.ts";

/** A command with what became of it, or else with all that the workbook was told with it. */
export type KeptCommand = SheetCommand & {
  /** The name of an entry, by which it is known whether it was stored. */
  readonly id?: string;
  /** What it came to in the cells it wrote, so that carrying it out again can be held against that. */
  readonly outcome?: string;
  /** It was refused with nobody there to be told. It is no step, so an undo after it is about the one before. */
  readonly refused?: Refusal;
  /** It pastes the cells as they were after so many of the commands. */
  readonly pastes?: { readonly after: number; readonly cut: Cut };
  /** It is only meant if the edit just before it is accepted. */
  readonly afterEntry?: boolean;
};
/** Whether it takes carrying it out to know what it comes to. */
const unanswered = ({ kind, outcome, refused }: KeptCommand) =>
  outcome === undefined && !refused && kind !== "undo" && kind !== "redo" && kind !== "size";

export interface Replayed {
  /** The commands that were carried out, in order, with what they came to. */
  readonly ran: readonly KeptCommand[];
  /** The places in the list of those that were not. */
  readonly left: readonly number[];
  readonly refused: readonly Refusal[];
}

/**
 * Carries out commands again. One that is refused now, or comes to something else than it did, is left out with its
 * undo. One that got no answer is carried out as it would have been then: the same commands in the same order come to
 * the same. The first `saved` are in the file already, so one of those has to be known to be the same.
 */
export function replay(book: SheetBook, commands: readonly KeptCommand[], saved = 0): Replayed {
  const ran: KeptCommand[] = [];
  const left: number[] = [];
  const refused: Refusal[] = [];
  // Whether each step is one here too. Only then it can be undone here.
  const done: boolean[] = [];
  let undone: boolean[] = [];
  let accepted = true;
  const pasting = commands.filter((command) => command.pastes);
  const taken = new Map<KeptCommand, TakenCells>();
  const run = (command: SheetCommand) => {
    const { session } = book;
    const result = book.run(command);
    // Cells that were copied before rows or columns moved are not known any more.
    if (book.session !== session) taken.clear();
    for (const cells of taken.values()) cells.edited(result);
    return result;
  };
  for (const [index, kept] of commands.entries()) {
    for (const one of pasting)
      if (one.pastes?.after === index && one.kind === "copy") {
        const box = copyable(book.session, one.from.sheet, one.from.box, one.pastes.cut);
        if (box) taken.set(one, new TakenCells(book.session, one.from.sheet, box));
      }
    const { id, outcome, refused: never, pastes, afterEntry, ...asked } = kept;
    if (never || (afterEntry && !accepted)) {
      left.push(index);
      if (never) refused.push(refusalOf(asked, never));
      else if (asked.kind === "enter")
        refused.push({ cell: placeOf(asked), reason: `(${asked.text})`, why: "changed" });
      accepted = false;
      continue;
    }
    if (asked.kind === "undo" || asked.kind === "redo") {
      const [from, to] = asked.kind === "undo" ? [done, undone] : [undone, done];
      const here = from.pop();
      if (here !== undefined) to.push(here);
      if (here) {
        run(asked);
        ran.push(asked);
      } else left.push(index);
      accepted = true;
      continue;
    }
    const { steps } = book;
    const command = pastes && asked.kind === "copy" ? taken.get(kept)?.pasted(asked) : asked;
    const result: SheetResult = command
      ? run(command)
      : { ok: false, refused: [copyAgain], count: 1 };
    let here = book.steps > steps;
    if (!result.ok) {
      // One cell that is refused leaves out all that came with it.
      refused.push(refusalOf(asked, result.refused[0]));
    } else if (command && command.kind !== "size") {
      const now = here ? book.outcome : undefined;
      const same = outcome === undefined ? index >= saved : outcome === now;
      if (same && now !== undefined)
        ran.push({ ...command, ...(id === undefined ? {} : { id }), outcome: now });
      if (!same) {
        if (here) book.takeBack();
        here = false;
        refused.push({
          cell: placeOf(asked),
          reason: "It would not be the same edit now",
          why: "changed",
        });
      }
    } else if (here) ran.push(asked);
    if (!here) left.push(index);
    if (asked.kind !== "size") accepted = result.ok;
    // Coming to nothing, it was no step then either.
    if (!here && index >= saved && unanswered(kept)) continue;
    if (!here && undone.includes(true)) {
      // A step that changes nothing takes its place. What was undone before it could be done again otherwise.
      const sheet = "sheet" in asked ? asked.sheet : 0;
      const empty = { kind: "size", sheet, axis: "column", index: 0 } as const;
      run(empty);
      ran.push(empty);
      here = true;
    }
    done.push(here);
    undone = [];
  }
  return { ran, left, refused };
}

function refusalOf(command: SheetCommand, first: Refusal | undefined): Refusal {
  const cell = placeOf(command);
  const reason = [first?.cell === cell ? "" : first?.cell, first?.reason];
  // One kept by an earlier version of Scient has no `why`.
  return { cell, reason: reason.filter(Boolean).join(": "), why: first?.why ?? "other" };
}

/** The cells a command is about, as they are called on their sheet. */
export function placeOf(command: SheetCommand): string {
  switch (command.kind) {
    case "enter":
      return cellName(command.at);
    case "paste":
    case "set": {
      const { at, rows } = command;
      const width = rows.reduce((most, row) => Math.max(most, row.length), 1);
      return boxName(blockAt(at.row, at.col, rows.length, width));
    }
    case "copy": {
      const { to, from } = command;
      const [rows, columns] = sizeOf(from.box);
      const [height, width] = sizeOf(to);
      // Repeated only as often as it fits whole.
      const fits = height % rows === 0 && width % columns === 0;
      return boxName(fits ? to : blockAt(to.top, to.left, rows, columns));
    }
    case "fill":
      return boxName(command.to);
    case "choose":
      return command.boxes.map(boxName).join(", ");
    case "put":
      return command.cells.map(({ at }) => cellName(at)).join(", ");
    case "dress":
      return command.looks.flatMap(({ boxes }) => boxes.map(boxName)).join(", ");
    case "markText":
      return columnName(command.col);
    case "clear":
    case "format":
      return boxName(command.box);
    case "move":
      return boxName(command.box);
    case "insert":
    case "remove":
      return linesName(command);
    case "replace":
      return command.box ? boxName(command.box) : command.find;
    default:
      return "";
  }
}

const sizeOf = ({ top, left, bottom, right }: CellBox) =>
  [bottom - top + 1, right - left + 1] as const;
const blockAt = (top: number, left: number, rows: number, columns: number): CellBox => ({
  top,
  left,
  bottom: top + Math.max(rows, 1) - 1,
  right: left + columns - 1,
});

/** The commands that were done or undone after the first `saved`. Sizes are not saved. */
export function sinceSaved(commands: readonly KeptCommand[], saved: number): SheetCommand[] {
  const now = new Set(standing(commands));
  const before = new Set(standing(commands.slice(0, saved)));
  return [
    ...[...before].filter((command) => !now.has(command)),
    ...[...now].filter((command) => !before.has(command)),
  ].filter((command) => command.kind !== "size");
}

/** The commands still in force, without what was undone. An undo of something before them has nothing to take back. */
export function standing(commands: readonly KeptCommand[]): SheetCommand[] {
  const done: SheetCommand[] = [];
  let undone: SheetCommand[] = [];
  for (const command of commands)
    if (command.refused) continue;
    else if (command.kind === "undo") {
      const last = done.pop();
      if (last) undone.push(last);
    } else if (command.kind === "redo") {
      const next = undone.pop();
      if (next) done.push(next);
    } else {
      done.push(command);
      undone = [];
    }
  return done;
}

/**
 * Whether the commands after the first `saved` leave the workbook other than those did, or may do so. Sizes are not
 * saved.
 */
export function unsavedAfter(commands: readonly KeptCommand[], saved: number): boolean {
  if (commands.slice(saved).some(unanswered)) return true;
  const inForce = (list: readonly KeptCommand[]) =>
    standing(list).filter((command) => command.kind !== "size");
  const [now, before] = [inForce(commands), inForce(commands.slice(0, saved))];
  return now.length !== before.length || now.some((command, index) => command !== before[index]);
}
