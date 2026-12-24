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

/** Whether the commands after the first `saved` leave the workbook other than those did. Sizes are not saved. */
export function unsavedAfter(commands: readonly SheetCommand[], saved: number): boolean {
  const inForce = (list: readonly SheetCommand[]) =>
    standing(list).filter((command) => command.kind !== "size");
  const [now, before] = [inForce(commands), inForce(commands.slice(0, saved))];
  return now.length !== before.length || now.some((command, index) => command !== before[index]);
}
