import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { toastManager } from "~/components/ui/toast";
import { readThreadPreviewState } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";

/** Opens a second copy of a browser or terminal tab. */
export function duplicatePanelSurface<E>(input: {
  readonly surface: RightPanelSurface;
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly addTerminal: () => void;
}): void {
  const { surface } = input;
  if (surface.kind === "terminal") {
    input.addTerminal();
    return;
  }
  if (surface.kind !== "preview") return;
  const session =
    surface.resourceId === null
      ? undefined
      : readThreadPreviewState(input.threadRef).sessions[surface.resourceId];
  // T3's browser copy keeps the page, profile, viewport and runtime and sits beside its source.
  void addBrowserSurface({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    ...(session === undefined ? {} : { duplicateFrom: session }),
  }).then(async (result) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const m = await getMessages();
      toastManager.add({ type: "error", title: m(msg("The tab could not be duplicated.")) });
    }
  });
}
