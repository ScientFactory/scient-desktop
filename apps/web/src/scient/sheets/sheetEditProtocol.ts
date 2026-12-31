import type {
  Carried,
  CellBox,
  CellLook,
  CellPoint,
  KeptCommand,
  Refusal,
  Replayed,
  SaveProblem,
  SheetCommand,
  SheetNote,
  SheetResult,
  SheetValues,
} from "@scientfactory/scient-sheets";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";
import type { Method } from "~/components/files/office/worker-rpc";

import type { Cut } from "./sheetMark";

/** The file to edit, and how the person writes numbers and dates. */
export type SheetEditSource = {
  readonly original: ArrayBuffer;
  readonly locale: string;
  readonly year: number;
};

/** Edits, the version of the file they were made on, and how many of them that file already has. */
export type KeptEdits = {
  readonly from: SheetEditSource;
  readonly commands: readonly KeptCommand[];
  readonly saved: number;
};

type SavedBytes =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly problems: readonly SaveProblem[] };

export type SheetSteps = { readonly canUndo: boolean; readonly canRedo: boolean };

/** What a workbook open for editing answers, next to the preview's own methods. */
export type SheetEditMethods = {
  /** `layout` is the shown sheet's, and is there when something changed. */
  readonly edit: Method<
    {
      readonly command: SheetCommand;
      /** The mark of the copy that it pastes. The cells are taken as they were then. */
      readonly pastes?: string | undefined;
      /** Whether it is only meant if what was typed just before it was accepted. */
      readonly afterEntry?: boolean | undefined;
    },
    SheetSteps & {
      /** What was carried out, with all that it takes to do it again. */
      readonly command: SheetCommand;
      readonly result: SheetResult;
      readonly outcome: string | undefined;
      readonly layout: SheetLayout | undefined;
    }
  >;
  /** Whether the edits that the file has come to the same again. Asked before anything is opened. */
  readonly repeats: Method<KeptEdits, boolean>;
  /** Carries out edits kept from before again, on the same version of the file. */
  readonly replay: Method<
    { readonly commands: readonly KeptCommand[] },
    SheetSteps & Replayed & { readonly layout: SheetLayout }
  >;
  /** Brings kept edits to the file that is open now, which changed since they were made. All of them, or none. */
  readonly carry: Method<
    KeptEdits,
    { readonly carried: Carried; readonly layout: SheetLayout } & SheetSteps
  >;
  /** The workbook with the kept edits in it, as it would have been saved had the file not changed. */
  readonly mine: Method<KeptEdits, SavedBytes & { readonly refused: readonly Refusal[] }>;
  /** What the opened workbook has no result for, so that an empty cell is not taken for the result. */
  readonly left: Method<
    Record<string, never>,
    { readonly sheet: number; readonly notes: readonly SheetNote[] }
  >;
  /** A cell as its editor shows it, the items it can be chosen from, whether its column is kept as text, and its look. */
  readonly inspect: Method<
    { readonly sheet: number; readonly at: CellPoint },
    {
      readonly text: string;
      readonly items: readonly string[] | undefined;
      readonly marked: boolean;
      readonly look: CellLook;
    }
  >;
  /** Remembers cells for pasting them in this workbook, and gives what they came to, to be set in another one. */
  readonly take: Method<
    { readonly mark: string; readonly sheet: number; readonly box: CellBox; readonly cut: Cut },
    SheetValues
  >;
  readonly save: Method<Record<string, never>, SavedBytes>;
};
