// A settings slider's coloured fill grows from the reading start: from the left in English, from
// the right in a right-to-left interface, where the thumb also starts.
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

/** Whether the slider's track is painted in the fill colour near its left and right ends. */
async function filledEnds(slider: HTMLElement) {
  const base64 = await page.screenshot({ element: slider, base64: true, save: false });
  const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  const y = Math.round(bitmap.height / 2);
  const darkness = (x: number) => {
    const [r, g, b] = context.getImageData(x, y, 1, 1).data;
    return 255 * 3 - r! - g! - b!;
  };
  const left = darkness(Math.round(bitmap.width * 0.05));
  const right = darkness(Math.round(bitmap.width * 0.95));
  return { left: left > right, right: right > left };
}

it.each([
  ["ltr", "left"],
  ["rtl", "right"],
] as const)("fills a %s settings slider from its %s end", async (direction, start) => {
  const host = document.createElement("div");
  host.dir = direction;
  host.style.cssText = "width:300px;padding:8px;background:white";
  host.innerHTML = `<input type="range" class="settings-slider" style="width:100%;--settings-slider-progress:25%" min="0" max="100" value="25">`;
  document.body.append(host);
  try {
    const ends = await filledEnds(host.querySelector("input")!);
    expect(ends[start]).toBe(true);
  } finally {
    host.remove();
  }
});
