// "1.2.0 → 1.3.0" holds no letter: right to left, the bidi algorithm would draw it
// "1.3.0 → 1.2.0", the arrow pointing back to the old version.
import { expect, it } from "vite-plus/test";

import "../../index.css";
import { otherUpdateVersionLabel } from "./otherUpdates.logic";

/** The horizontal centre of `part` inside `element`'s single text node. */
function centerOf(element: HTMLElement, part: string) {
  const text = element.firstChild as Text;
  const start = text.data.indexOf(part);
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + part.length);
  const rect = range.getBoundingClientRect();
  return rect.left + rect.width / 2;
}

it.each(["ltr", "rtl"] as const)(
  "in a %s interface, a version change reads from the old version to the new one",
  (direction) => {
    document.documentElement.dir = direction;
    const element = document.createElement("span");
    element.textContent = otherUpdateVersionLabel({
      fromVersion: "1.2.0",
      toVersion: "1.3.0",
    } as Parameters<typeof otherUpdateVersionLabel>[0]);
    document.body.append(element);
    try {
      expect(centerOf(element, "1.2.0")).toBeLessThan(centerOf(element, "1.3.0"));
    } finally {
      element.remove();
      document.documentElement.removeAttribute("dir");
    }
  },
);
