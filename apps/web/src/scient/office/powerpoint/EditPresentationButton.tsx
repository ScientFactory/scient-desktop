import { useEffect, useState } from "react";

import { OfficeModeButton } from "../OfficeModeButton";
import { watchDraft } from "./recovery";

export function EditPresentationButton({
  fileKey,
  onEdit,
}: {
  fileKey: string;
  onEdit: () => void;
}) {
  const [recover, setRecover] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow durable drafts even if a save completes after returning to the reader.
  useEffect(() => watchDraft(fileKey, setRecover), [fileKey]);
  return <OfficeModeButton to={recover ? "recover" : "edit"} onPress={onEdit} />;
}
