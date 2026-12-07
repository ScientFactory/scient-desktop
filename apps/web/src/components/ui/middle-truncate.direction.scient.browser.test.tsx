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

/** The head and tail segments of the truncated value, in DOM order. */
function segments() {
  const root = document.querySelector('[data-testid="name"]')!;
  return [...root.children].map((child) => child.getBoundingClientRect());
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
    const box = document.querySelector('[data-testid="name"]')!.getBoundingClientRect();
    expect(tail!.right).toBeLessThanOrEqual(box.right + 0.5);
  },
);

// Cutting in the middle assumes left-to-right order; a name with a Hebrew letter is not split, so
// its letters keep the order the bidi algorithm gives them, and it truncates at its end.
it("keeps a name with a Hebrew letter whole", async () => {
  using _direction = interfaceDirection("rtl");
  await using _screen = await render(
    <div style={{ width: 120 }}>
      <MiddleTruncate data-testid="name" value="פרויקט-בדיקה-עם-שם-ארוך-מאוד" />
    </div>,
  );
  const root = document.querySelector('[data-testid="name"]')!;
  expect(root.children).toHaveLength(1);
  expect(root.textContent).toBe("פרויקט-בדיקה-עם-שם-ארוך-מאוד");
});
