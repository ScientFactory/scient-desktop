import type {
  CellPoint,
  Refusal,
  SaveProblem,
  SheetCommand,
  SheetResult,
} from "@scientfactory/scient-sheets";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";
import type { Method } from "~/components/files/office/worker-rpc";

/** The file to edit, and how the person writes numbers and dates. */
export type SheetEditSource = {
  readonly original: ArrayBuffer;
  readonly locale: string;
  readonly year: number;
};

export type SheetSteps = { readonly canUndo: boolean; readonly canRedo: boolean };

/** What a workbook open for editing answers, next to the preview's own methods. */
export type SheetEditMethods = {
  /** `layout` is the shown sheet's, and is there when something changed. */
  readonly edit: Method<
    { readonly command: SheetCommand },
    SheetSteps & { readonly result: SheetResult; readonly layout: SheetLayout | undefined }
  >;
  /**
   * Carries out edits kept from before. With `onto`, the file changed since: `onto` is the version they were made on,
   * with the edits that version already had, and `clashes` names the cells that changed in both.
   */
  readonly replay: Method<
    {
      readonly commands: readonly SheetCommand[];
      readonly onto?: SheetEditSource & { readonly before: readonly SheetCommand[] };
    },
    SheetSteps & {
      readonly ran: readonly SheetCommand[];
      readonly refused: readonly Refusal[];
      readonly clashes: readonly string[];
      readonly layout: SheetLayout;
    }
  >;
  /** A cell as its editor shows it, the items it can be chosen from, and whether its column is kept as text. */
  readonly inspect: Method<
    { readonly sheet: number; readonly at: CellPoint },
    {
      readonly text: string;
      readonly items: readonly string[] | undefined;
      readonly marked: boolean;
    }
  >;
  readonly save: Method<
    Record<string, never>,
    | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
    | { readonly ok: false; readonly problems: readonly SaveProblem[] }
  >;
};
