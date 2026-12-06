import "../../index.css";
import { render } from "../../../test/render";
import { tiffFixture } from "../../../test/tiffFixture";

import { describe, expect, it, vi } from "vite-plus/test";

import PreviewImageContent from "./PreviewImageContent";

// SCIENT-FORK:START
describe("Scient TIFF preview", () => {
  const stack = () =>
    tiffFixture(
      [1, 2, 3].map((page) => ({
        width: 4,
        height: 2,
        bits: 16 as const,
        data: Array.from({ length: 8 }, (_, index) => page * 1_000 + index),
      })),
    );

  async function open(bytes: ArrayBuffer, onError = vi.fn()) {
    const src = URL.createObjectURL(new Blob([bytes], { type: "image/tiff" }));
    const screen = await render(
      <PreviewImageContent src={src} name="stack.tif" onError={onError} />,
    );
    return { screen, src, onError };
  }

  it("explains a TIFF it cannot read without asking the viewer to reload the file", async () => {
    const bytes = await stack();
    const view = new DataView(bytes);
    view.setUint16(view.getUint32(4, true) + 2 + 3 * 12 + 8, 34_712, true);
    const { screen, src, onError } = await open(bytes);
    await using _screen = screen;
    try {
      await expect.element(screen.getByText("Couldn't display this image")).toBeVisible();
      await screen.getByRole("button", { name: /details/iu }).click();
      await expect.element(screen.getByText(/compression \(JPEG 2000\)/u)).toBeVisible();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      URL.revokeObjectURL(src);
    }
  });
});
// SCIENT-FORK:END
