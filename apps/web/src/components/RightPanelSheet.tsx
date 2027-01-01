import { T } from "gt-react";
// SCIENT-FORK:START
import { use, useState, type ReactNode } from "react";
// SCIENT-FORK:END

import { useOwnerWindow } from "~/lib/ownerWindow";

// SCIENT-FORK:START
import { HiddenThreadContext } from "./chat/backgroundThread";
// SCIENT-FORK:END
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
  // SCIENT-FORK:START — The portal sits outside the inert thread. Defer new openings under
  // Settings or Usage, but keep an open sheet so the modal can restore focus to its opener.
  const hidden = use(HiddenThreadContext);
  const [wasOpen, setWasOpen] = useState(props.open && !hidden);
  const sheetOpen = props.open && (wasOpen || !hidden);
  if (wasOpen !== sheetOpen) setWasOpen(sheetOpen);
  useCloseMobileSidebarOnOpen(sheetOpen && inMainWindow);
  // SCIENT-FORK:END
  return (
    <Sheet
      // SCIENT-FORK:START
      open={sheetOpen}
      // SCIENT-FORK:END
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        if (eventDetails.reason === "escape-key" && isCodeSearchEscape(eventDetails.event)) {
          return eventDetails.cancel();
        }
        // Some IMEs cancel composition with an Escape that reports keyCode 229.
        if (
          eventDetails.reason === "escape-key" &&
          (eventDetails.event.isComposing || eventDetails.event.keyCode === 229)
        ) {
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
