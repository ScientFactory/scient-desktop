import { useState, useEffect } from "react";
import { useGT } from "gt-react";
import { Pencil } from "lucide-react";
import { watchDraft } from "./recovery";

export function EditPresentationButton({
  fileKey,
  onEdit,
}: {
  fileKey: string;
  onEdit: () => void;
}) {
  const gt = useGT();
  const [recover, setRecover] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow durable drafts even if a save completes after returning to the reader.
  useEffect(() => watchDraft(fileKey, setRecover), [fileKey]);
  return (
    <button
      type="button"
      onClick={onEdit}
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
    >
      <Pencil className="size-3.5" />
      {recover ? gt`Recover edits` : gt`Edit`}
    </button>
  );
}
