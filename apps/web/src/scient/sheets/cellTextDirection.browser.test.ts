import { expect, it } from "vite-plus/test";

import { drawInReadingOrder } from "./cellTextDirection";

function drawn(text: string, direction?: CanvasDirection) {
  const context = new OffscreenCanvas(320, 40).getContext("2d")!;
  context.font = "20px sans-serif";
  context.textAlign = "left";
  if (direction) context.direction = direction;
  else drawInReadingOrder(context);
  context.fillText(text, 4, 28);
  return context.getImageData(0, 0, 320, 40).data.join();
}

it.each([
  ["ירושלים 2026 (north)", "rtl"],
  ["3.5 בדיקה mg", "rtl"],
  ["Site חיפה 2026", "ltr"],
  ["-12.50", "ltr"],
] as const)("draws %s from its own first letter", (text, direction) => {
  expect(drawn(text) === drawn(text, direction)).toBe(true);
});
