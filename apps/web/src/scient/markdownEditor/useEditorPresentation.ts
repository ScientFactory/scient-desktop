import { useEffect, useLayoutEffect, useRef } from "react";

import type { LibraryCitationCandidate } from "../sources/libraryCitations";
import type { ScientMarkdownExternalPresentationChange } from "./nodes/externalPresentation";
import type { ScientMarkdownEditorView } from "./prosemirror/view";

const EMPTY_LIBRARY_CITATIONS: ReadonlyArray<LibraryCitationCandidate> = [];

/** Redraws what depends on `value` when it changes; the editor was built with the first one. */
function useExternalRefresh(
  controller: ScientMarkdownEditorView,
  change: ScientMarkdownExternalPresentationChange,
  value: string | undefined,
): void {
  const drawnRef = useRef(value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- redraws the imperative editor's outside content when the value it depends on changes
  useEffect(() => {
    if (drawnRef.current === value) return;
    drawnRef.current = value;
    controller.refreshExternalPresentation(change);
  }, [controller, change, value]);
}

/** Hands the editor what its host knows and the document does not. */
export function useEditorPresentation(
  controller: ScientMarkdownEditorView,
  host: {
    readonly ariaLabel: string;
    readonly resolvedTheme?: "light" | "dark" | undefined;
    readonly workspaceResourceIndexKey?: string | undefined;
    readonly libraryCitations?: ReadonlyArray<LibraryCitationCandidate> | undefined;
  },
): void {
  const { ariaLabel, resolvedTheme, workspaceResourceIndexKey, libraryCitations } = host;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the loaded Library to the imperative editor controller
  useLayoutEffect(() => {
    controller.setLibraryCitations(libraryCitations ?? EMPTY_LIBRARY_CITATIONS);
  }, [controller, libraryCitations]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the aria label onto the editor controller's DOM surface
  useEffect(() => controller.setAriaLabel(ariaLabel), [controller, ariaLabel]);
  useExternalRefresh(controller, "appearance", resolvedTheme);
  useExternalRefresh(controller, "workspace", workspaceResourceIndexKey);
}
