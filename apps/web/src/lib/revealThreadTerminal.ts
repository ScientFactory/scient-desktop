import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../rightPanelStore";
// SCIENT-FORK:START — leaving the active surface waits for its pending file save.
import { requestActiveSurfaceDeparture } from "../scient/fileSurfaces/activeSurfaceDeparture";
// SCIENT-FORK:END
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { isThreadPoppedOut } from "../threadPopoutStore";
import { closeRightPanel } from "./closeRightPanel";
import { focusTerminalOnNavigation } from "./terminalFocus";

/**
 * Moves the panel off the terminal drawer, and says whether it was in the way. The drawer is in the
 * chat column: a maximized panel hides it and a sheet covers it.
 * `sheetLayout`: whether the window that shows the thread draws its panel as a sheet.
 */
export function uncoverTerminalDrawer(
  threadRef: ScopedThreadRef,
  options: { readonly sheetLayout: boolean },
  afterSheetClose?: () => void,
): boolean {
  const panels = useRightPanelStore.getState();
  const stored = selectThreadRightPanelState(panels.byThreadKey, threadRef);
  // A pop-out draws no conversation tabs, so a stored panel that holds only those is not in the way.
  const shown = isThreadPoppedOut(threadRef) ? withoutConversationSurfaces(stored) : stored;
  if (!shown.isOpen) return false;
  if (options.sheetLayout) {
    // SCIENT-FORK:START — leave the sheet only after any pending save succeeds.
    requestActiveSurfaceDeparture(threadRef, null, () => {
      closeRightPanel(
        threadRef,
        shown.surfaces.find((surface) => surface.id === shown.activeSurfaceId) ?? null,
      );
      afterSheetClose?.();
    });
    // SCIENT-FORK:END
    return true;
  }
  if (!shown.maximized) return false;
  panels.setMaximized(threadRef, false);
  return true;
}

export function revealThreadTerminal(
  threadRef: ScopedThreadRef,
  terminalId: string,
  options: { readonly sheetLayout: boolean },
) {
  const panels = useRightPanelStore.getState();
  const surface = selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces.find(
    (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
  );
  if (surface) {
    // SCIENT-FORK:START — switching to the terminal tab waits for a pending file save, as other
    // panel switches do; a failed save keeps its editor in front.
    requestActiveSurfaceDeparture(threadRef, surface.id, () => {
      panels.activateTerminal(threadRef, surface.id, terminalId);
      panels.activateSurface(threadRef, surface.id);
      focusTerminalOnNavigation(threadRef, terminalId);
    });
    // SCIENT-FORK:END
    return;
  }
  // SCIENT-FORK:START — a failed save leaves the drawer closed.
  const show = () => {
    useTerminalUiStateStore.getState().ensureTerminal(threadRef, terminalId, {
      open: true,
      active: true,
    });
    focusTerminalOnNavigation(threadRef, terminalId);
  };
  if (!uncoverTerminalDrawer(threadRef, options, show) || !options.sheetLayout) show();
  // SCIENT-FORK:END
}
