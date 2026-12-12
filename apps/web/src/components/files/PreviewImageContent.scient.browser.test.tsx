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

// SCIENT-FORK:START — an image's size reads width first, left to right, also in a right-to-left
// interface: "30 × 10", not "10 × 30".
describe("image size in a right-to-left interface", () => {
  async function png(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.fillRect(0, 0, width, height);
    return canvas.convertToBlob({ type: "image/png" });
  }

  /** Left edge of the first occurrence of `digits` in the text node that holds `text`. */
  function digitsLeft(root: Element, text: string, digits: string) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      const start = at + text.indexOf(digits);
      range.setStart(node, start);
      range.setEnd(node, start + digits.length);
      return range.getBoundingClientRect().left;
    }
    throw new Error(`no text "${text}"`);
  }

  it.each([
    ["an image", "image/png", "photo.png", () => png(30, 10), "30 × 10"],
    [
      "a TIFF image",
      "image/tiff",
      "stack.tif",
      async () =>
        new Blob([
          await tiffFixture([
            {
              width: 30,
              height: 10,
              bits: 16 as const,
              data: Array.from({ length: 300 }, (_, index) => index),
            },
          ]),
        ]),
      "30 × 10",
    ],
  ])("shows the size of %s width first", async (_, type, name, bytes, size) => {
    const src = URL.createObjectURL(new Blob([await bytes()], { type }));
    try {
      await using screen = await render(
        <div
          dir="rtl"
          style={{ width: 600, height: 400, display: "flex", flexDirection: "column" }}
        >
          <PreviewImageContent src={src} name={name} />
        </div>,
      );
      await expect.poll(() => screen.container.textContent).toContain(size);
      expect(digitsLeft(screen.container, size, "30")).toBeLessThan(
        digitsLeft(screen.container, size, "10"),
      );
    } finally {
      URL.revokeObjectURL(src);
    }
  });
});
// SCIENT-FORK:END
