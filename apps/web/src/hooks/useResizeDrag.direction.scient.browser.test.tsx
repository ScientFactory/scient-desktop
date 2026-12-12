import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useResizeDrag } from "./useResizeDrag";

function Handle(props: { readonly onFinish: (width: number) => void }) {
  const { ref, onPointerDown, onPointerUp } = useResizeDrag<HTMLDivElement>(() => ({
    width: 300,
    // The handle on a left-to-right panel's right edge.
    edge: "right",
    bounds: { min: 100, max: 600 },
    resize: (width) => width,
    finish: props.onFinish,
  }));
  return (
    <div data-testid="handle" ref={ref} onPointerDown={onPointerDown} onPointerUp={onPointerUp} />
  );
}

const pointer = (type: string, clientX: number) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX });

// A mirrored panel has the handle on its left edge: dragging left widens it.
it.each([
  ["ltr", 350],
  ["rtl", 250],
] as const)(
  "in a %s layout, dragging the handle 50px right ends at width %d",
  async (dir, width) => {
    const onFinish = vi.fn();
    await using screen = await render(
      <div dir={dir}>
        <Handle onFinish={onFinish} />
      </div>,
    );
    const handle = screen.container.querySelector<HTMLElement>("[data-testid=handle]")!;
    let captured = false;
    // Synthetic pointers have no active pointer for the browser to capture.
    handle.setPointerCapture = () => {
      captured = true;
    };
    handle.hasPointerCapture = () => captured;
    handle.releasePointerCapture = () => {
      captured = false;
    };
    await act(() => {
      handle.dispatchEvent(pointer("pointerdown", 100));
      handle.dispatchEvent(pointer("pointerup", 150));
    });
    expect(onFinish).toHaveBeenCalledWith(width, true);
  },
);
