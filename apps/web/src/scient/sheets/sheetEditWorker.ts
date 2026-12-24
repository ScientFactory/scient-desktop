import { openWorkbook } from "@betteroffice/xlsx";
import { clashes, regionFromLocale, replay, SheetSession } from "@scientfactory/scient-sheets";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";
import { Transfer } from "~/components/files/office/worker-rpc";

import type { SheetEditMethods, SheetEditSource } from "./sheetEditProtocol";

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
  ) => SheetEditMethods[K]["output"] | Transfer<SheetEditMethods[K]["output"]>;
} {
  const editing = () => {
    const { session, redrawn } = opened();
    if (!session) throw new Error("The workbook is open only to be read");
    return { session, redrawn };
  };
  const steps = ({ canUndo, canRedo }: SheetSession) => ({ canUndo, canRedo });
  return {
    edit: ({ command }) => {
      const { session, redrawn } = editing();
      const result = session.run(command);
      return { ...steps(session), result, layout: result.ok ? redrawn() : undefined };
    },
    replay: ({ commands, onto }) => {
      const { session, redrawn } = editing();
      const touched = onto ? compare(session, commands, onto) : [];
      const { ran, refused } = replay(session, commands);
      return { ...steps(session), ran, refused, clashes: touched, layout: redrawn() };
    },
    inspect: ({ sheet, at }) => {
      const { session } = editing();
      return {
        text: session.editText(sheet, at),
        items: session.dropDown(sheet, at),
        marked: session.isMarked(sheet, at.col),
      };
    },
    save: () => {
      const outcome = editing().session.save();
      if (!outcome.ok) return outcome;
      // An unedited workbook answers with the bytes the session still needs, so what moves is a copy.
      const bytes = new Uint8Array(outcome.bytes);
      return new Transfer({ ok: true as const, bytes }, [bytes.buffer]);
    },
  };
}

function compare(
  now: SheetSession,
  commands: Parameters<typeof clashes>[0],
  { before, ...source }: NonNullable<SheetEditMethods["replay"]["input"]["onto"]>,
): readonly string[] {
  const [old, scratch] = [openForEditing(source), openForEditing(source)];
  for (const session of [old, scratch]) replay(session, before);
  try {
    return clashes(commands, { old, scratch, now });
  } finally {
    for (const session of [old, scratch]) session.workbook.dispose();
  }
}
