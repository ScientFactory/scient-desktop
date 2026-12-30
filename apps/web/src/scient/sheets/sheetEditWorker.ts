import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import {
  carry,
  copyable,
  copyAgain,
  regionFromLocale,
  replay,
  type SaveOutcome,
  type SheetCommand,
  type SheetResult,
  SheetSession,
  TakenCells,
} from "@scientfactory/scient-sheets";
import { attempt } from "~/components/files/office/sheet-cells";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";
import { Transfer } from "~/components/files/office/worker-rpc";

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
  let copied: { readonly mark: string; readonly cells: TakenCells } | undefined;
  /** Whether the last edit was accepted. */
  let accepted = true;
  const run = (session: SheetSession, command: SheetCommand | undefined): SheetResult => {
    if (!command) return { ok: false, refused: [copyAgain], count: 1 };
    const result = session.run(command);
    copied?.cells.edited(result);
    return result;
  };
  return {
    edit: ({ command: asked, pastes, afterEntry }) => {
      const { session, redrawn } = editing();
      const known = asked.kind === "copy" && copied?.mark === pastes ? copied?.cells : undefined;
      const command =
        pastes === undefined ? asked : asked.kind === "copy" ? known?.pasted(asked) : undefined;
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
      const box = copyable(session, sheet, selected, cut);
      if (!box) throw new Error("Too many cells to copy");
      copied = { mark, cells: new TakenCells(session, sheet, box) };
      return session.values(sheet, box);
    },
    save: () => moved(editing().session.save()),
  };
}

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
