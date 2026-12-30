import { boxName } from "./refs.ts";
import type { Refusal, SheetCommand, SheetSession } from "./session.ts";

/** A command with what it came to in the cells it wrote, so that carrying it out again can be held against that. */
export type KeptCommand = SheetCommand & { readonly outcome?: string };

export interface Replayed {
  /** The commands that were carried out, in order, with what they came to. */
  readonly ran: readonly KeptCommand[];
  /** The places in the list of those that were not. */
  readonly left: readonly number[];
  /** Why, with the command's place in the list. */
  readonly refused: readonly (Refusal & { readonly index: number })[];
}

/** A step as it was made. Only one that was made again `here` can be undone here. */
interface Step {
  readonly index: number;
  readonly here: boolean;
  readonly cell: string;
}

/**
 * Carries out commands again. One that is refused now, or comes to something else than it did, is left out with its
 * undo. The first `saved` are in the file already, so one of those has to be known to be the same.
 */
export function replay(
  session: SheetSession,
  commands: readonly KeptCommand[],
  saved = 0,
): Replayed {
  const ran: KeptCommand[] = [];
  const left: number[] = [];
  const refused: (Refusal & { index: number })[] = [];
  const done: Step[] = [];
  let undone: Step[] = [];
  const lost = () => new Map(done.flatMap((one) => (one.here ? [] : [[one.index, one.cell]])));
  let before = lost();
  for (const [index, command] of commands.entries()) {
    if (index === saved) before = lost();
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
    const result = session.run(command);
    const { outcome } = command;
    let here = session.steps > steps;
    let cell = result.ok ? "" : (result.refused[0]?.cell ?? "");
    if (!result.ok) refused.push(...result.refused.map((one) => ({ ...one, index })));
    else if (command.kind !== "size") {
      const now = here ? session.outcome : undefined;
      const same = outcome === undefined ? index >= saved : outcome === now;
      if (here && same && now !== undefined) ran.push({ ...command, outcome: now });
      if (!same) {
        if (here) session.takeBack();
        here = false;
        cell = result.box ? boxName(result.box) : "";
        refused.push({ cell, reason: "It would not be the same edit now", index });
      }
    } else if (here) ran.push(command);
    if (!here) left.push(index);
    done.push({ index, here, cell });
    undone = [];
  }
  if (saved >= commands.length) return { ran, left, refused };
  // The file has a saved edit that is lost here, or was to lose it again: what was done to it since cannot be.
  const after = lost();
  for (const [index, cell] of [...before, ...after])
    if (index < saved && before.has(index) !== after.has(index))
      refused.push({ cell, reason: "It was saved before, and cannot be undone now", index: saved });
  return { ran, left, refused };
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
