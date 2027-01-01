import type { ComponentProps } from "react";

import FilePreviewPanel from "~/components/files/FilePreviewPanel";

import { RetainedSourceUndoContext } from "./retainedSourceUndo";

/** The file dialog's panel. The side panel behind it can hold the same file open. */
export default function DialogFilePreviewPanel(props: ComponentProps<typeof FilePreviewPanel>) {
  return (
    <RetainedSourceUndoContext value={false}>
      <FilePreviewPanel {...props} />
    </RetainedSourceUndoContext>
  );
}
