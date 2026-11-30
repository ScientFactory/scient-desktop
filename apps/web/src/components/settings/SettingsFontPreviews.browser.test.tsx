import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { GhosttyTerminalSurface } from "~/terminal/ghostty/surface";
import { TerminalFontPreview } from "./SettingsFontPreviews";

it("scrolls Settings when wheeling over the initialized terminal preview", async () => {
  using create = vi.spyOn(GhosttyTerminalSurface, "create");
  await using screen = await render(
    // SCIENT-FORK:START — Scient's CSS omits Tailwind classes used only in tests.
    <div
      data-testid="settings-scroll"
      style={{ height: "24rem", width: "40rem", overflowY: "auto" }}
    >
      <div style={{ height: "16rem" }} />
      <TerminalFontPreview family="monospace" size={13} />
      <button type="button">Next setting</button>
      <div style={{ height: "40rem" }} />
    </div>,
    // SCIENT-FORK:END
  );
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  await Promise.all(create.mock.results.map((result) => result.value));
  const preview = screen.getByLabelText("Terminal font preview").element();
  const canvas = preview.querySelector("canvas");
  if (!canvas) throw new Error("Terminal preview canvas is missing");
  const viewport = screen.getByTestId("settings-scroll").element();

  viewport.scrollTop = 220;
  await userEvent.wheel(canvas, { delta: { y: -100 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(220));

  viewport.scrollTop = 220;
  await userEvent.wheel(canvas, { delta: { y: 100 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(220));

  await userEvent.click(canvas);
  await expect.element(screen.getByRole("textbox", { name: "Terminal input" })).toHaveFocus();
  await userEvent.keyboard("preview");
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: "Next setting" })).toHaveFocus();
});
