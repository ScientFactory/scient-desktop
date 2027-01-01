import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { MiddleTruncate } from "./middle-truncate";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

function nameRoot() {
  return document.querySelector('[data-testid="name"]')!;
}

/** The head and tail segments of the truncated value, in DOM order. */
function segments() {
  return [...nameRoot().children].map((child) => child.getBoundingClientRect());
}

/** The horizontal centre of the value's first or last character on screen. */
function characterCenter(which: "first" | "last") {
  const walker = document.createTreeWalker(nameRoot(), NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  const text = which === "first" ? texts[0]! : texts.at(-1)!;
  const offset = which === "first" ? 0 : text.length - 1;
  const range = document.createRange();
  range.setStart(text, offset);
  range.setEnd(text, offset + 1);
  const rect = range.getBoundingClientRect();
  return rect.left + rect.width / 2;
}

// A Latin name cut in the middle reads head then tail from left to right in both interfaces:
// right to left, "rtl-test-project" must not turn into "project-rtl-test".
it.each(["ltr", "rtl"] as const)(
  "in a %s interface, a Latin name keeps its head left of its tail",
  async (direction) => {
    using _direction = interfaceDirection(direction);
    await using _screen = await render(
      <div style={{ width: 120 }}>
        <MiddleTruncate data-testid="name" value="feature/hebrew-interface-direction" />
      </div>,
    );
    const [head, tail] = segments();
    expect(head!.left).toBeLessThan(tail!.left);
    const box = nameRoot().getBoundingClientRect();
    expect(tail!.right).toBeLessThanOrEqual(box.right + 0.5);
  },
);

// Paths, branches and commands read left to right in every interface, even with a Hebrew folder or
// file name: "~/פרויקטים/scient" starts with "~" on the left, "./שלום.sh --flag" ends on the right.
it.each([
  ["ltr", "~/פרויקטים/scient-desktop-hebrew"],
  ["rtl", "~/פרויקטים/scient-desktop-hebrew"],
  ["ltr", "./שלום.sh --flag"],
  ["rtl", "./שלום.sh --flag"],
] as const)("in a %s interface, %s reads left to right", async (direction, value) => {
  using _direction = interfaceDirection(direction);
  await using _screen = await render(
    <div style={{ width: 400 }}>
      <MiddleTruncate data-testid="name" value={value} />
    </div>,
  );
  expect(characterCenter("first")).toBeLessThan(characterCenter("last"));
});
