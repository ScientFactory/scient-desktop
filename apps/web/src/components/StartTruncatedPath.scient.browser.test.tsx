import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";
import { StartTruncatedPath } from "./StartTruncatedPath";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

// The path box is `dir="rtl"` only to put the ellipsis at the path's start; the text itself
// lines up with the interface's start side.
it.each([
  ["ltr", "left"],
  ["rtl", "right"],
] as const)("in a %s interface, lines the path up on the %s", async (direction, side) => {
  using _direction = interfaceDirection(direction);
  await using screen = await render(
    <div style={{ display: "flex", width: 400 }}>
      <StartTruncatedPath path="src/main.ts" className="flex-1" />
    </div>,
  );
  const box = screen.container.querySelector("span[dir='rtl']")!.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(screen.container.querySelector("bdi")!);
  const text = range.getBoundingClientRect();
  const gap = side === "left" ? text.left - box.left : box.right - text.right;
  expect(Math.abs(gap)).toBeLessThan(1);
});
