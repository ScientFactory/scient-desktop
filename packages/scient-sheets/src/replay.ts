import { boxName, boxOf, type CellBox, lastCol, lastRow } from "./refs.ts";
import type { Refusal, SheetCommand, SheetSession } from "./session.ts";

export interface Replayed {
  /** The commands that were carried out, in order. */
  readonly ran: readonly SheetCommand[];
  /** The places in the list of those that were not. */
  readonly left: readonly number[];
  readonly refused: readonly Refusal[];
}

interface Place {
  readonly sheet: number;
  readonly boxes: readonly CellBox[];
}
/** A step as it was made. Only one that was made again `here` can be undone here. */
interface Step {
  readonly here: boolean;
  /** Cells that do not hold what they did, because this was refused. */
  readonly lost?: Place;
  readonly filled?: Place;
}

/**
 * Carries out commands again. One that is refused now is left out, with its undo, and with what was made from the
 * cells it should have filled. What the first `known` were refused for is not told.
 */
export function replay(
  session: SheetSession,
  commands: readonly SheetCommand[],
  known = 0,
): Replayed {
  const ran: SheetCommand[] = [];
  const left: number[] = [];
  const refused: Refusal[] = [];
  const done: Step[] = [];
  let undone: Step[] = [];
  for (const [index, command] of commands.entries()) {
    if (command.kind === "undo" || command.kind === "redo") {
      const [from, to] = command.kind === "undo" ? [done, undone] : [undone, done];
      const step = from.pop();
      if (step) to.push(step);
      if (step?.here) {
        session.run(command);
        ran.push(command);
      } else left.push(index);
      continue;
    }
    const { steps } = session;
    const { fills } = placesOf(command);
    const cell = fills.boxes.map(boxName).join(", ");
    const result = builtOnLost(done, command)
      ? ({ ok: false, refused: [{ cell, reason: "It was made from a refused edit" }] } as const)
      : session.run(command);
    const here = session.steps > steps;
    if (here) ran.push(command);
    else left.push(index);
    if (!result.ok && index >= known) refused.push(...result.refused);
    done.push({ here, ...(result.ok ? { filled: fills } : { lost: fills }) });
    undone = [];
  }
  return { ran, left, refused };
}

/** Whether a command takes something from cells that a refused one should have filled. */
function builtOnLost(done: readonly Step[], command: SheetCommand): boolean {
  if (!done.some((step) => step.lost)) return false;
  const { reads } = placesOf(command);
  return (reads?.boxes ?? []).some((box) => {
    const last = done.findLast(({ lost, filled }) =>
      lost
        ? lost.sheet === reads?.sheet && lost.boxes.some((one) => touching(one, box))
        : filled?.sheet === reads?.sheet && filled?.boxes.some((one) => covers(one, box)),
    );
    return last?.lost !== undefined;
  });
}

const touching = (a: CellBox, b: CellBox) =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
const covers = (a: CellBox, b: CellBox) =>
  a.top <= b.top && b.bottom <= a.bottom && a.left <= b.left && b.right <= a.right;
const everywhere: CellBox = { top: 0, left: 0, bottom: lastRow, right: lastCol };

/** The cells a command writes, and those whose content it goes by. */
function placesOf(command: SheetCommand): { readonly fills: Place; readonly reads?: Place } {
  const at = (sheet: number, ...boxes: CellBox[]): Place => ({ sheet, boxes });
  switch (command.kind) {
    case "enter":
      return { fills: at(command.sheet, boxOf(command.at)) };
    case "paste":
    case "set": {
      const { row, col } = command.at;
      const width = Math.max(1, ...command.rows.map((one) => one.length));
      const bottom = row + Math.max(1, command.rows.length) - 1;
      return { fills: at(command.sheet, { top: row, left: col, bottom, right: col + width - 1 }) };
    }
    case "fill":
      return {
        fills: at(command.sheet, command.to),
        reads: at(command.sheet, command.from),
      };
    case "copy": {
      const { from, to, was } = command;
      const { top, left, bottom, right } = from.box;
      const block = {
        ...to,
        bottom: Math.max(to.bottom, to.top + bottom - top),
        right: Math.max(to.right, to.left + right - left),
      };
      return {
        fills: at(command.sheet, block),
        ...(was ? {} : { reads: at(from.sheet, from.box) }),
      };
    }
    case "clear":
      return { fills: at(command.sheet, command.box) };
    case "replace": {
      const place = at(command.sheet, command.box ?? everywhere);
      return { fills: place, reads: place };
    }
    case "choose": {
      const place = at(command.sheet, ...command.boxes);
      return { fills: place, reads: place };
    }
    case "put":
      return { fills: at(command.sheet, ...command.cells.map((one) => boxOf(one.at))) };
    default:
      return { fills: at(0) };
  }
}

/** The commands still in force, without what was undone. An undo of something before them has nothing to take back. */
export function standing(commands: readonly SheetCommand[]): SheetCommand[] {
  const done: SheetCommand[] = [];
  let undone: SheetCommand[] = [];
  for (const command of commands)
    if (command.kind === "undo") {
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

/** Whether the commands after the first `saved` leave the workbook other than those did. Sizes are not saved. */
export function unsavedAfter(commands: readonly SheetCommand[], saved: number): boolean {
  const inForce = (list: readonly SheetCommand[]) =>
    standing(list).filter((command) => command.kind !== "size");
  const [now, before] = [inForce(commands), inForce(commands.slice(0, saved))];
  return now.length !== before.length || now.some((command, index) => command !== before[index]);
}
