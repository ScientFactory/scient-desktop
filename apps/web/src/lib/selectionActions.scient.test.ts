import { describe, expect, it, vi } from "vite-plus/test";
import { observeSelectionActions, resolveSelectionToolbarPosition } from "./selectionActions";

function event(type: string, values: Record<string, unknown> = {}) {
  return Object.assign(new Event(type, { cancelable: true }), values);
}

// A trusted text surface (PDF quotes, citations) prevents pointerdown for its own
// selection handling, then still needs the selection actions once the gesture ends.
function finishPreventedGesture() {
  const frames: FrameRequestCallback[] = [];
  const view = Object.assign(new EventTarget(), {
    setTimeout: (callback: () => void) => {
      callback();
      return 1;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
    cancelAnimationFrame: () => {},
  });
  const document = Object.assign(new EventTarget(), { defaultView: view, activeElement: null });
  const element = Object.assign(new EventTarget(), {
    ownerDocument: document,
    contains: (target: unknown) => target === element,
    closest: () => null,
  });
  const onSelection = vi.fn();
  observeSelectionActions({
    element: element as unknown as HTMLElement,
    allowPreventedSelectionStart: (target: EventTarget | null) => target === element,
    onSelection,
    onDismiss: vi.fn(),
  });

  const press = event("pointerdown", { button: 0, isPrimary: true });
  Object.defineProperty(press, "target", { value: element });
  document.dispatchEvent(press);
  press.preventDefault();
  element.dispatchEvent(press);
  view.dispatchEvent(event("pointerup", { isPrimary: true, button: 0 }));
  view.dispatchEvent(event("mouseup", { clientX: 240, clientY: 160, detail: 1, button: 0 }));
  for (const frame of frames.splice(0)) frame(0);
  return onSelection;
}

describe("selection action gestures", () => {
  it("allows an explicitly trusted text surface to finish a prevented selection gesture", () => {
    expect(finishPreventedGesture()).toHaveBeenCalledExactlyOnceWith(240);
  });
});

describe("selection toolbar placement", () => {
  const place = (selection: { top: number; bottom: number }) =>
    resolveSelectionToolbarPosition({
      bounds: { left: 0, top: 0, right: 800, bottom: 600 },
      viewport: { width: 800, height: 600 },
      selection,
      anchorLeft: 300,
      size: { width: 200, height: 40 },
    });

  it("opens below the selection, where the mouse let go", () => {
    expect(place({ top: 100, bottom: 140 })).toEqual({ x: 300, y: 146 });
  });

  it("opens above the selection when there is no room below", () => {
    expect(place({ top: 500, bottom: 560 })).toEqual({ x: 300, y: 454 });
  });
});
