import { useLocation } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { AppRouteModal, AppRouteModalClose } from "./AppRouteModal";
import { RightPanelSheet } from "./RightPanelSheet";
import { HiddenThreadContext } from "./chat/backgroundThread";
import { isAppModalPage } from "./sidebar/mainAppLocation";

function Workspace({ onClose }: { onClose: () => void }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const hidden = isAppModalPage(pathname);
  const sheet = useRightPanelSheetLayout();
  return (
    <>
      <HiddenThreadContext value={hidden}>
        {sheet ? (
          <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
            <button type="button">First tab</button>
            <input aria-label="Panel draft" data-testid="panel-draft" />
          </RightPanelSheet>
        ) : null}
      </HiddenThreadContext>
      {hidden && (
        <AppRouteModal label={pathname === "/usage" ? "Usage" : "Settings"}>
          <AppRouteModalClose />
        </AppRouteModal>
      )}
    </>
  );
}

it.each([
  { name: "Settings", route: "/settings/general", dismiss: "Escape" },
  { name: "Usage", route: "/usage", dismiss: "click" },
] as const)(
  "keeps $name focused across a resize and respects $dismiss dismissal over an open sheet",
  async ({ name, route, dismiss }) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1712, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const onClose = vi.fn();
    await using screen = await render(<Workspace onClose={onClose} />, { router: route });
    const modal = page.getByRole("dialog", { name });
    const close = modal.getByRole("button", { name: "Close" });
    const panel = page.getByRole("dialog", { name: "Workspace panel" });
    const firstTab = panel.getByRole("button", { name: "First tab" });
    const draft = panel.getByRole("textbox", { name: "Panel draft" });

    await expect.element(modal).toHaveFocus();
    await page.viewport(400, 900);
    // Wait for the sheet portal to mount before checking which dialog owns focus.
    await expect.element(page.getByTestId("panel-draft")).toBeInTheDocument();
    await expect.element(modal).toHaveFocus();
    await userEvent.tab();
    await expect.element(close).toHaveFocus();
    await close.click();
    await expect.element(firstTab).toHaveFocus();

    // The opener must differ from the sheet's initial focus target.
    await draft.fill("Keep this");
    await expect.element(draft).toHaveFocus();
    const openSheet = panel.element();
    await screen.router!.navigate({ to: route });
    await expect.element(modal).toHaveFocus();
    expect(openSheet).toHaveAttribute("data-open");
    if (dismiss === "Escape") {
      await userEvent.keyboard("{Escape}");
      await expect.element(draft).toHaveFocus();
    } else {
      await close.click();
      await expect.poll(() => screen.router!.state.location.pathname).toBe("/");
      await expect.element(panel).toBeVisible();
      expect(document.activeElement).toBe(document.body);
    }
    await expect.element(draft).toHaveValue("Keep this");
    expect(onClose).not.toHaveBeenCalled();
  },
);
