import { use, useEffect, useState } from "react";

import { SheetDocument } from "./sheetDocument";
import { type SheetEditHost, SheetEditContext } from "./sheetEditContext";

/** The document to edit, when the preview is of a project workbook that may be edited. */
export function useSheetDocument(original: ArrayBuffer | undefined): SheetDocument | null {
  const host = use(SheetEditContext);
  const create = (one: SheetEditHost | null) =>
    one && original ? new SheetDocument(original, one.file, one.resolve) : null;
  const [held, setHeld] = useState(() => ({ original, document: create(host) }));
  let { document } = held;
  // The surface opens the preview anew for each file and each decision, so only the bytes can change here.
  if (held.original !== original) {
    document = create(host);
    setHeld({ original, document });
  }
  const onDocument = host?.onDocument;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the surface, which watches the file itself, which document is open
  useEffect(() => {
    if (!onDocument || !document) return;
    onDocument(document);
    return () => onDocument(null);
  }, [onDocument, document]);
  return document;
}
