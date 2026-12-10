import { expect, it } from "vite-plus/test";

import { readingArrowKey } from "./readingArrowKey";

/** An element in the given direction until disposed. */
function element(direction: "ltr" | "rtl") {
  const node = document.createElement("div");
  node.dir = direction;
  document.body.append(node);
  return { node, [Symbol.dispose]: () => node.remove() };
}

it("reads Left and Right along the element's line, and leaves other keys alone", () => {
  using ltr = element("ltr");
  using rtl = element("rtl");
  expect(
    ["ArrowLeft", "ArrowRight", "ArrowUp"].map((key) => readingArrowKey(key, ltr.node)),
  ).toEqual(["ArrowLeft", "ArrowRight", "ArrowUp"]);
  expect(
    ["ArrowLeft", "ArrowRight", "ArrowUp"].map((key) => readingArrowKey(key, rtl.node)),
  ).toEqual(["ArrowRight", "ArrowLeft", "ArrowUp"]);
  expect(readingArrowKey("ArrowLeft", null)).toBe("ArrowLeft");
});
