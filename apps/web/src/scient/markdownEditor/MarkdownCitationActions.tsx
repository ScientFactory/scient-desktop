import type { FileCitation } from "@t3tools/contracts/fileCitations";
import { msg, useMessages } from "gt-react";
import { useEffect, useSyncExternalStore } from "react";
import { SelectionCitationToolbar } from "~/components/chat/AssistantSelectionToolbar";
import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  captureMarkdownCitation,
  markdownCitationRevision,
  type MarkdownCitationSource,
  type MarkdownCiteHandler,
} from "./markdownCitation";
import { revealMarkdownCitation } from "./markdownCitationReveal";
import type { ScientMarkdownEditorView } from "./prosemirror/view";
import { useSelectionOverlayHost } from "./ui/selectionOverlayHost";

function isNestedCodeSelectionTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".cm-editor") !== null;
}

export function MarkdownCitationActions({
  controller,
  source,
  onCite,
  reveal,
  revealId,
}: {
  controller: ScientMarkdownEditorView;
  source: MarkdownCitationSource;
  onCite?: MarkdownCiteHandler | undefined;
  reveal?: FileCitation | undefined;
  revealId?: number | undefined;
}) {
  const readViewport = () => {
    const root = controller.view?.dom;
    return root?.closest<HTMLElement>(".scient-markdown-document-shell") ?? root ?? null;
  };
  const m = useMessages();
  // A language switch does not reveal the citation again.
  const readMessages = useStableCallback(() => m);
  const viewport = useSyncExternalStore(controller.subscribe, readViewport, () => null);
  const host = useSelectionOverlayHost(onCite !== undefined);
  const { environmentId, threadId, cwd, path } = source;
  const capture = () =>
    captureMarkdownCitation(
      controller,
      { environmentId, threadId, cwd, path },
      // The document's own window: a popped-out thread is drawn into another one.
      (controller.view?.dom.ownerDocument ?? document).getSelection(),
    );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the citation in the editor viewport through the imperative controller until dismissed
  useEffect(() => {
    if (!viewport || !reveal || revealId === undefined) return;
    return revealMarkdownCitation(controller, reveal, readMessages());
  }, [controller, viewport, reveal, revealId, readMessages]);
  if (!onCite || !host) return null;
  return (
    <SelectionCitationToolbar
      container={host}
      viewport={viewport}
      capture={capture}
      allowPreventedSelectionStart={isNestedCodeSelectionTarget}
      onCite={(citation, anchor, destination) => {
        // A toolbar may still be visible after an external update. Never silently
        // replace its captured quote with a newly selected or edited passage.
        if (
          !anchor.source.isConnected ||
          markdownCitationRevision(controller.session) !== citation.revision ||
          citation.environmentId !== environmentId ||
          citation.threadId !== threadId ||
          citation.cwd !== cwd ||
          citation.path !== path
        ) {
          toastManager.add({
            type: "warning",
            title: m(msg("The selection has changed")),
            description: m(msg("Select the text again to cite its current version.")),
          });
          return false;
        }
        const accepted = onCite(citation, anchor, destination);
        if (!accepted)
          toastManager.add({
            type: "warning",
            title: m(msg("Could not add the citation")),
            description: m(msg("The chat input is not ready. Your selection is unchanged.")),
          });
        return accepted;
      }}
    />
  );
}
