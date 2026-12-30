import { type ComponentType, createContext } from "react";

import type { Resolve, SheetDocument, SheetFile } from "./sheetDocument";

/** Set around a workbook preview that may be edited and saved. */
export interface SheetEditHost {
  readonly file: SheetFile;
  readonly open: (original: ArrayBuffer) => SheetDocument;
  /** Brought by whoever edits, so that pages that only show a workbook do not load them. */
  readonly Editor: ComponentType<{ readonly editing: SheetDocument }>;
  readonly Toolbar: ComponentType<{ readonly editing: SheetDocument }>;
  /** Opens the file as it is now. */
  readonly reload: (resolve: Resolve) => void;
  /** Told which document is open, and null once it closes. */
  readonly onDocument: (document: SheetDocument | null) => void;
  /** Told that the workbook could not be opened or shown, and that it asks for its password. */
  readonly onFailed?: (cause: unknown) => void;
  readonly onPassword?: () => void;
}

export const SheetEditContext = createContext<SheetEditHost | null>(null);
