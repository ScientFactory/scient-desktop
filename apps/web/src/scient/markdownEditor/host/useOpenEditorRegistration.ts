import { useEffect } from "react";

import { editorCompositions } from "../../editorFlush/editorComposition";
import {
  documentIdentity,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import { registerRenameParticipant } from "../persistence/renameOpenDocument";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { registerRenderedEditor } from "./uploadedImagePlacement";

/** Lists a Rendered editor wherever the app looks up the editors of an open document. */
export function useOpenEditorRegistration(
  controller: ScientMarkdownEditorView,
  persistence: MarkdownPersistenceLease,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists this editor in the document registries until unmount
  useEffect(() => {
    const documentId = documentIdentity(persistence);
    const removals = [
      // A lost upload of this document, even one from a closed view, can go in here.
      registerRenderedEditor(documentId, controller),
      // An in-place rename waits while an input method is composing here.
      registerRenameParticipant(documentId, { readyToMove: () => !controller.isComposing() }),
      // A folder flush names this file while an input method is composing here.
      editorCompositions.register(
        () => persistence.target,
        () => controller.isComposing(),
      ),
    ];
    return () => removals.forEach((remove) => remove());
  }, [controller, persistence]);
}
