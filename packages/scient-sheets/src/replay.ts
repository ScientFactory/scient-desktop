import { type CellBox, cellName, lastCol, lastRow } from "./refs.ts";
import type { Refusal, SheetCommand, SheetSession } from "./session.ts";

export interface Replayed {
  /** The commands that were carried out, in order. */
  readonly ran: readonly SheetCommand[];
  readonly refused: readonly Refusal[];
}

/** Carries out commands again. One that is refused now is left out, with the choices made about it. */
export function replay(session: SheetSession, commands: readonly SheetCommand[]): Replayed {
  const ran: SheetCommand[] = [];
  const refused: Refusal[] = [];
  let skipped = false;
  for (const command of commands) {
    if (skipped && command.kind === "choose") continue;
    const result = session.run(command);
    skipped = !result.ok;
    if (result.ok) ran.push(command);
    else refused.push(...result.refused);
  }
  return { ran, refused };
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

const compared = 20_000;

/**
 * The cells these commands change that hold something else in one workbook than in the other, before any of the
 * commands. `scratch` is a third session of the same file as `old`, used to find out what the commands touch.
 */
export function clashes(
  commands: readonly SheetCommand[],
  { old, scratch, now }: { old: SheetSession; scratch: SheetSession; now: SheetSession },
): string[] {
  const names = now.workbook.sheetInfo().sheetNames;
  const found = new Set<string>();
  let left = compared;
  for (const command of commands) {
    const result = scratch.run(command);
    if (!result.ok || !result.box || command.kind === "markText") continue;
    const { sheet } = result;
    const box: CellBox = result.box;
    for (let row = box.top; row <= Math.min(box.bottom, lastRow) && left > 0; row++)
      for (let col = box.left; col <= Math.min(box.right, lastCol) && left > 0; col++, left--) {
        const at = { row, col };
        if (names[sheet] === undefined || old.editText(sheet, at) !== now.editText(sheet, at))
          found.add(`${names[sheet] ?? ""}!${cellName(at)}`);
      }
  }
  return [...found];
}
