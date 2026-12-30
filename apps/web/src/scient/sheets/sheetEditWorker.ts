import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import {
  boxCells,
  carry,
  type CellBox,
  type CellState,
  regionFromLocale,
  replay,
  type SaveOutcome,
  type SheetCommand,
  type SheetResult,
  SheetSession,
} from "@scientfactory/scient-sheets";
import { attempt } from "~/components/files/office/sheet-cells";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";
import { Transfer } from "~/components/files/office/worker-rpc";

import type { Cut } from "./sheetMark";
import type { KeptEdits, SheetEditMethods, SheetEditSource } from "./sheetEditProtocol";

export function openForEditing({ original, locale, year }: SheetEditSource): SheetSession {
  return new SheetSession(openWorkbook, new Uint8Array(original), {
    region: regionFromLocale(locale),
    year,
  });
}

/** The workbook worker's editing methods. `opened` is read at each call, as the workbook opens later. */
export function sheetEditing(
  opened: () => { readonly session: SheetSession | undefined; readonly redrawn: () => SheetLayout },
): {
  readonly [K in keyof SheetEditMethods]: (
    input: SheetEditMethods[K]["input"],
  ) =>
    | SheetEditMethods[K]["output"]
    | Transfer<SheetEditMethods[K]["output"]>
    | Promise<SheetEditMethods[K]["output"]>;
} {
  const editing = () => {
    const { session, redrawn } = opened();
    if (!session) throw new Error("The workbook is open only to be read");
    return { session, redrawn };
  };
  const steps = ({ canUndo, canRedo }: SheetSession) => ({ canUndo, canRedo });
  let copied: Taken | undefined;
  /** Whether the last edit was accepted. */
  let accepted = true;
  const run = (session: SheetSession, command: SheetCommand | undefined): SheetResult => {
    if (!command) return { ok: false, refused: [copyAgain], count: 1 };
    const result = session.run(command);
    if (copied && result.ok && result.box && result.sheet === copied.sheet)
      copied.changed ||= touching(result.box, copied.box);
    return result;
  };
  return {
    edit: ({ command: asked, pastes, afterEntry }) => {
      const { session, redrawn } = editing();
      const command = pastes === undefined ? asked : withCells(asked, pastes, copied);
      const result: SheetResult =
        afterEntry && !accepted ? { ok: false, refused: [], count: 0 } : run(session, command);
      accepted = result.ok;
      const outcome = result.ok && result.box ? session.outcome : undefined;
      const layout = result.ok ? redrawn() : undefined;
      return { ...steps(session), command: command ?? asked, result, outcome, layout };
    },
    repeats: async ({ from, commands, saved }) => {
      await initWasm();
      const session = attempt(() => openForEditing(from));
      // Then it opens only to be read, and its edits stay where they are.
      if (!session) return true;
      try {
        return replay(session, commands.slice(0, saved), saved).left.length === 0;
      } finally {
        session.workbook.dispose();
      }
    },
    replay: ({ commands }) => {
      const { session, redrawn } = editing();
      const replayed = replay(session, commands);
      return { ...steps(session), ...replayed, layout: redrawn() };
    },
    carry: (kept) => {
      const { session, redrawn } = editing();
      const carried = reopened(kept, (before, after) =>
        carry(kept.commands, kept.saved, { before, after, now: session }),
      );
      return { ...steps(session), carried, layout: redrawn() };
    },
    mine: ({ from, commands, saved }) => {
      const session = openForEditing(from);
      try {
        const { refused } = replay(session, commands, saved);
        const { value, transfer } = moved(session.save());
        return new Transfer({ ...value, refused }, transfer);
      } finally {
        session.workbook.dispose();
      }
    },
    left: () => editing().session.left,
    inspect: ({ sheet, at }) => {
      const { session } = editing();
      return {
        text: session.editText(sheet, at),
        items: session.dropDown(sheet, at),
        marked: session.isMarked(sheet, at.col),
      };
    },
    take: ({ mark, sheet, box: selected, cut }) => {
      const { session } = editing();
      copied = undefined;
      const box = copyable(session.workbook, sheet, selected, cut);
      if (!box) throw new Error("Too many cells to copy");
      const cells = boxCells(box) > 20_000 ? undefined : session.snapshot(sheet, box);
      copied = { mark, sheet, box, cells, changed: false };
      return session.values(sheet, box);
    },
    save: () => moved(editing().session.save()),
  };
}

const copyAgain = { cell: "", reason: "Copy these cells again" };
/** The cells that a copy takes: rows or columns selected to the end of the sheet are cut to what is in use by now. */
export function copyable(
  workbook: SheetSession["workbook"],
  sheet: number,
  box: CellBox,
  cut: Cut,
): CellBox | undefined {
  const used = workbook.selectionData(sheet, 0, 0, "usedRange").usedRange;
  const { bottom, right } = used ?? { bottom: 0, right: 0 };
  const cells = {
    ...box,
    ...(cut.rows && { bottom: Math.min(box.bottom, Math.max(box.top, bottom)) }),
    ...(cut.columns && { right: Math.min(box.right, Math.max(box.left, right)) }),
  };
  return boxCells(cells) > 200_000 ? undefined : cells;
}

/** The cells that were copied last. */
interface Taken {
  readonly mark: string;
  readonly sheet: number;
  readonly box: CellBox;
  /** What was in them, unless there are very many. */
  readonly cells: readonly CellState[] | undefined;
  /** Whether any of them was edited since. */
  changed: boolean;
}
/** A paste of cells as they were copied. Undefined when that is not known any more. */
function withCells(asked: SheetCommand, mark: string, copied: Taken | undefined) {
  if (asked.kind !== "copy" || copied?.mark !== mark) return undefined;
  const command = { ...asked, from: { sheet: copied.sheet, box: copied.box } };
  if (!copied.changed) return command;
  return copied.cells && { ...command, was: copied.cells };
}
const touching = (a: CellBox, b: CellBox) =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;

/** Opens the version the edits were made on, as often as asked, and lets go of it again. */
function reopened<T>(
  { from }: KeptEdits,
  use: (before: SheetSession, after: SheetSession) => T,
): T {
  const before = openForEditing(from);
  try {
    const after = openForEditing(from);
    try {
      return use(before, after);
    } finally {
      after.workbook.dispose();
    }
  } finally {
    before.workbook.dispose();
  }
}

function moved(outcome: SaveOutcome): Transfer<SheetEditMethods["save"]["output"]> {
  if (!outcome.ok) return new Transfer(outcome, []);
  // An unedited workbook answers with the bytes the session still needs, so what moves is a copy.
  const bytes = new Uint8Array(outcome.bytes);
  return new Transfer({ ok: true as const, bytes }, [bytes.buffer]);
}
