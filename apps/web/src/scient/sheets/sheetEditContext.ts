import { createContext } from "react";

import type { Resolve, SheetDocument, SheetFile } from "./sheetDocument";

/** Set around a workbook preview that may be edited and saved. */
export interface SheetEditHost {
  readonly file: SheetFile;
  readonly resolve: Resolve;
  /** Opens the file as it is now. */
  readonly reload: (resolve: Resolve) => void;
  /** Told which document is open, and null once it closes. */
  readonly onDocument: (document: SheetDocument | null) => void;
}

export const SheetEditContext = createContext<SheetEditHost | null>(null);
