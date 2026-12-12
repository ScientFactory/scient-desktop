// The hover corridor toward a tooltip needs its physical side; a logical side resolves against the
// tooltip's direction, so the corridor points at a tooltip placed at the end of a right-to-left line.
import { expect, it } from "vite-plus/test";

import { resolvePopupSide } from "./shared-tooltip";

function popup(direction: "ltr" | "rtl", side?: string) {
  const element = document.createElement("div");
  element.dir = direction;
  if (side) element.dataset.side = side;
  document.body.append(element);
  return Object.assign(element, { [Symbol.dispose]: () => element.remove() });
}

it.each([
  ["ltr", "inline-end", "right"],
  ["ltr", "inline-start", "left"],
  ["rtl", "inline-end", "left"],
  ["rtl", "inline-start", "right"],
  ["rtl", "top", "top"],
] as const)("resolves a %s popup's %s side to %s", (direction, side, physical) => {
  using fromAttribute = popup(direction, side);
  expect(resolvePopupSide(fromAttribute, "bottom")).toBe(physical);
  using fromFallback = popup(direction);
  expect(resolvePopupSide(fromFallback, side)).toBe(physical);
});
