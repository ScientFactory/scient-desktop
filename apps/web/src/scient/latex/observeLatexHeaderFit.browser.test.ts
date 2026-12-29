import { expect, it, vi } from "vite-plus/test";
import { observeLatexHeaderFit } from "./observeLatexHeaderFit";

// A row 200 px wide inside its padding. "a" and "b" are 60 px controls that
// can be hidden; "c" is a 220 px message that can shrink to a 20 px icon.
const STYLE = `
.fit-row { display: flex; box-sizing: border-box; width: 216px; padding: 0 8px; }
.fit-row > * { flex: none; height: 20px; }
.fit-row .a, .fit-row .b { width: 60px; }
.fit-row .c { width: 220px; }
.fit-row[data-fit~="a"] .a, .fit-row[data-fit~="b"] .b { display: none; }
.fit-row[data-fit~="c"] .c { width: 20px; }
`;

function row(_fixture: _Fixture, ...controls: string[]) {
  const style = document.createElement("style");
  style.textContent = STYLE;
  const element = document.createElement("div");
  element.className = "fit-row";
  for (const control of controls) element.append(control_(control));
  document.body.append(style, element);
  _fixture.cleanup.defer(() => {
    element.remove();
    style.remove();
  });
  const stop = observeLatexHeaderFit(element, ["a", "b", "c"]);
  _fixture.cleanup.defer(stop);
  return element;
}
function control_(name: string) {
  const element = document.createElement("span");
  element.className = name;
  return element;
}
// The fit writes data-fit in one pass, so its presence means the row is fitted.
const fitted = (element: HTMLElement) =>
  vi.waitFor(() => expect(element.dataset.fit).toBeDefined());
const overflowing = (element: HTMLElement) => {
  const end = element.getBoundingClientRect().right - 8;
  return [...element.children].filter((child) => child.getBoundingClientRect().right > end + 1)
    .length;
};

it("fits the row before the frame that shows a change is painted", async () => {
  await using _fixture = _createFixture();
  const element = row(_fixture, "a");
  await fitted(element);
  element.append(control_("b"), control_("c"));
  // The observer reports the change at the next microtask checkpoint.
  await Promise.resolve();
  // Registered after the fit's own request: runs after it, before this frame's paint.
  const beforePaint = await new Promise<number>((resolve) =>
    // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- the frame is the subject: this callback is the last point before paint, and fake timers would run the old timer in the same step.
    requestAnimationFrame(() => resolve(overflowing(element))),
  );
  expect(beforePaint).toBe(0);
});

// Giving earlier steps back would make the hidden steps depend on more than the row's width,
// so a control could reappear while the row narrows.
it("takes the steps in order and gives none back once a later step has made room", async () => {
  await using _fixture = _createFixture();
  const element = row(_fixture, "a", "b", "c");
  await fitted(element);
  // Shrinking the message to its icon would leave room for both controls; they stay hidden.
  expect(element.dataset.fit).toBe("a b c");
  expect(overflowing(element)).toBe(0);
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
