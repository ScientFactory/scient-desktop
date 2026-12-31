import { T } from "gt-react";
import { type ReactNode } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";

import { isCodeSearchEscape } from "./files/fileEditorDismissal";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";
import { useCloseMobileSidebarOnOpen } from "./ui/sidebar";

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  // A thread pop-out's panel leaves the main window's sidebar alone.
  const inMainWindow = useOwnerWindow() === window;
  useCloseMobileSidebarOnOpen(props.open && inMainWindow);
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        if (eventDetails.reason === "escape-key" && isCodeSearchEscape(eventDetails.event)) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        transitionDurationMs={props.animationDurationMs}
        side="right"
        showCloseButton={false}
        keepMounted
        // SCIENT-FORK: the narrow sheet also reaches the sidebar toggle beside start-edge buttons.
        className="w-[min(42vw,28rem)] min-w-80 max-w-[28rem] max-[760px]:w-[min(88vw,24rem)] max-[760px]:min-w-0 window-controls-end:mt-(--workspace-topbar-height) max-[760px]:in-[[data-window-controls-side]]:mt-(--workspace-topbar-height)"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>
            <T>Workspace panel</T>
          </SheetTitle>
        </SheetHeader>
        {props.children}
      </SheetPopup>
    </Sheet>
  );
}
