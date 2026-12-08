// A toast sits at the end edge (right left to right, left right to left), and its slide-out and
// its swipe to dismiss go toward that same edge, not toward the middle of the window. Its text keeps
// its own reading order, so an English message ends with its period in a right-to-left interface.
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { page } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ToastProvider, toastManager } from "./toast";

function toastRoot(title: string) {
  return page.getByText(title).element().closest<HTMLElement>('[data-slot="toast-viewport"] > *')!;
}

function pointer(target: HTMLElement, type: string, x: number, y: number) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    }),
  );
}

it.each(["ltr", "rtl"] as const)(
  "slides and swipes a toast out toward its own edge (%s)",
  async (dir) => {
    await page.viewport(1280, 800);
    document.documentElement.dir = dir;
    using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
    const title = `Saved (${dir})`;
    toastManager.add({ type: "info", title, timeout: 0 });
    await using _screen = await render(
      <DirectionProvider direction={dir}>
        <ToastProvider>{null}</ToastProvider>
      </DirectionProvider>,
    );
    await expect.element(page.getByText(title)).toBeVisible();
    const root = toastRoot(title);
    const box = root.getBoundingClientRect();
    const towardEdge = dir === "ltr" ? 1 : -1;
    expect(Math.sign(box.left + box.width / 2 - window.innerWidth / 2)).toBe(towardEdge);

    // The closing slide, read without its transition.
    root.style.transition = "none";
    root.setAttribute("data-ending-style", "");
    const slide = new DOMMatrix(getComputedStyle(root).transform).m41;
    root.removeAttribute("data-ending-style");
    root.style.transition = "";
    expect(Math.sign(slide)).toBe(towardEdge);

    // Dragging 120 px toward the edge dismisses it.
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    pointer(root, "pointerdown", x, y);
    for (let step = 1; step <= 6; step++)
      pointer(root, "pointermove", x + towardEdge * 20 * step, y);
    pointer(root, "pointerup", x + towardEdge * 120, y);
    await expect.element(page.getByText(title)).not.toBeInTheDocument();
  },
);

// Left edge of a text node's first and last characters, as laid out on screen.
function characterLefts(element: Element) {
  const text = element.firstChild!;
  const at = (offset: number) => {
    const range = document.createRange();
    range.setStart(text, offset);
    range.setEnd(text, offset + 1);
    return range.getBoundingClientRect().left;
  };
  return { first: at(0), last: at(text.textContent!.length - 1) };
}

it("keeps each toast line in its own reading order right to left", async () => {
  document.documentElement.dir = "rtl";
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  toastManager.add({
    type: "error",
    title: "Unable to stop batch run.",
    description: "Shutdown could not be confirmed.",
    timeout: 0,
  });
  toastManager.add({
    type: "error",
    title: "לא ניתן לעצור את ההרצה.",
    description: "לא ניתן לאשר את הכיבוי.",
    timeout: 0,
  });
  await using _screen = await render(
    <DirectionProvider direction="rtl">
      <ToastProvider>{null}</ToastProvider>
    </DirectionProvider>,
  );
  for (const line of ["Unable to stop batch run.", "Shutdown could not be confirmed."]) {
    await expect.element(page.getByText(line)).toBeVisible();
    // English: the period comes last, on the right.
    const { first, last } = characterLefts(page.getByText(line).element());
    expect(last).toBeGreaterThan(first);
  }
  for (const line of ["לא ניתן לעצור את ההרצה.", "לא ניתן לאשר את הכיבוי."]) {
    await expect.element(page.getByText(line)).toBeVisible();
    // Hebrew: the period comes last, on the left.
    const { first, last } = characterLefts(page.getByText(line).element());
    expect(last).toBeLessThan(first);
  }
});
