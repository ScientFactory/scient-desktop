import { useEffect, useState } from "react";

import { OfficeModeButton } from "../office/OfficeModeButton";
import { type SheetFile, watchUnsaved } from "./sheetDocument";

/** Goes from the reader of a workbook to its editor. Edits that were left unsaved are waiting there. */
export function EditSheetButton(props: SheetFile & { readonly onEdit: () => void }) {
  const { environmentId, cwd, relativePath } = props;
  const [recover, setRecover] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the edits kept for the file, which a save under way can still take from there
  useEffect(
    () => watchUnsaved({ environmentId, cwd, relativePath }, setRecover),
    [environmentId, cwd, relativePath],
  );
  return <OfficeModeButton to={recover ? "recover" : "edit"} onPress={props.onEdit} />;
}
