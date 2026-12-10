import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { createElement } from "react";
import { type ReactNode } from "react";
import { render } from "../../../test/render";

import "~/index.css";
import { describe, expect, it, vi } from "vite-plus/test";
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (selector: (settings: ClientSettings) => unknown) =>
    selector(DEFAULT_CLIENT_SETTINGS),
  useEnvironmentIdentificationMode: () => "none",
}));
vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: ({ variant }: { variant: string }) => `stage-${variant}`,
  useSidebarStageBackdropVariant: () => null,
}));
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
function renderRunningActions(
  showSendWhileRunning: boolean,
  hasSendableContent: boolean,
  isStopping = false,
) {
  return renderMarkup(
    createElement(ComposerPrimaryActions, {
      compact: true,
      canOperateThread: true,
      pendingAction: null,
      isRunning: true,
      canInterrupt: true,
      isStopping,
      isSendBusy: false,
      sendDisabledReason: null,
      isEnvironmentUnavailable: false,
      isPreparingWorktree: false,
      hasSendableContent,
      showSendWhileRunning,
      followUpBehavior: "queue",
      onPreviousPendingQuestion: () => {},
      onInterrupt: () => {},
    }),
  );
}
describe("ComposerPrimaryActions", () => {
  // regression: 8e449111bd fix(orchestration): cancel checkpoint preparation on Stop
  it("acknowledges Stop visibly while keeping its retry button available", async () => {
    const markup = await renderRunningActions(false, false, true);
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Stopping…");
    expect(markup).toContain('aria-label="Stop generation"');
    // The button's class names carry `disabled:` variants; the attribute must not be set.
    expect(markup).not.toContain('disabled=""');
    expect(await renderRunningActions(false, false)).not.toContain("Stopping…");
  });
  it("renders the queue button alongside stop while running with sendable content", async () => {
    const markup = await renderRunningActions(true, true);
    expect(markup).toContain('aria-label="Stop generation"');
    // Submitting a running thread queues the message, so the button advertises
    // the real disposition instead of "Send message".
    expect(markup).toContain('aria-label="Queue message"');
    expect(markup).toContain('type="submit"');
  });
});
async function renderMarkup(node: ReactNode): Promise<string> {
  await using screen = await render(node);
  return screen.container.innerHTML;
}
