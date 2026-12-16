import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { MicrophoneHelp } from "./PermissionHelp";

it.each(["win32", "darwin"])(
  "keeps recovery available for a failed capture with a positive device status on %s",
  async (platform) => {
    const open = vi.fn(async () => true);
    const check = vi.fn(async () => true);
    vi.stubGlobal("desktopBridge", {
      getClientPlatform: () => platform,
      openSystemSettings: open,
      checkSystemPermission: check,
    });
    try {
      await using screen = await render(<MicrophoneHelp message="Capture failed" />);
      const button = screen.getByRole("button", { name: "Open Settings" });
      await button.click();
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith("microphone"));
      expect(check).toHaveBeenCalledTimes(platform === "darwin" ? 1 : 0);
      await expect.element(button).toBeEnabled();
      await expect.element(screen.getByText("Access allowed. Try again.")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
