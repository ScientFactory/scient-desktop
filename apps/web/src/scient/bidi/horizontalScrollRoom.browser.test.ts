import { expect, it } from "vite-plus/test";

import { horizontalScrollRoom } from "./horizontalScrollRoom";
import { readingArrowKey } from "./readingArrowKey";

/** A 100px strip holding 300px of content, in the given direction, until disposed. */
function strip(direction: "ltr" | "rtl") {
  const node = document.createElement("div");
  node.dir = direction;
  node.style.cssText = "width: 100px; overflow-x: auto; white-space: nowrap";
  node.innerHTML = '<span style="display: inline-block; width: 300px">tabs</span>';
  document.body.append(node);
  return { node, [Symbol.dispose]: () => node.remove() };
}

it("measures the room left and right from the start of a left-to-right strip", () => {
  using ltr = strip("ltr");
  expect(horizontalScrollRoom(ltr.node)).toEqual({ left: 0, right: 200 });
});

it("measures the room left and right from the start of a right-to-left strip", () => {
  using rtl = strip("rtl");
  expect(horizontalScrollRoom(rtl.node)).toEqual({ left: 200, right: 0 });
  rtl.node.scrollLeft = -50;
  expect(horizontalScrollRoom(rtl.node)).toEqual({ left: 150, right: 50 });
});

it("reads Left and Right along the element's line, and leaves other keys alone", () => {
  using ltr = strip("ltr");
  using rtl = strip("rtl");
  expect(
    ["ArrowLeft", "ArrowRight", "ArrowUp"].map((key) => readingArrowKey(key, ltr.node)),
  ).toEqual(["ArrowLeft", "ArrowRight", "ArrowUp"]);
  expect(
    ["ArrowLeft", "ArrowRight", "ArrowUp"].map((key) => readingArrowKey(key, rtl.node)),
  ).toEqual(["ArrowRight", "ArrowLeft", "ArrowUp"]);
  expect(readingArrowKey("ArrowLeft", null)).toBe("ArrowLeft");
});
