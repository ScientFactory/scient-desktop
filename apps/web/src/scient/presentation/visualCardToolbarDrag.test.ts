import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { attachVisualCardToolbarDrag } from "./visualCardToolbarDrag";

const frames = new Map<number, FrameRequestCallback>();
const observers: { fire: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
const cleanups: (() => void)[] = [];

class ElementTarget extends EventTarget {
  readonly ownerDocument = { defaultView: globalThis };

  constructor(
    private readonly selectors: readonly string[] = [],
    private readonly parent: ElementTarget | null = null,
  ) {
    super();
  }

  closest(selectors: string): ElementTarget | null {
    return selectors.split(",").some((selector) => this.selectors.includes(selector.trim()))
      ? this
      : (this.parent?.closest(selectors) ?? null);
  }

  contains(target: ElementTarget): boolean {
    return target === this || (target.parent !== null && this.contains(target.parent));
  }
}

beforeEach(() => {
  vi.stubGlobal("Element", ElementTarget);
  let nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly observed = new Set<Element>();
      observe = (element: Element) => this.observed.add(element);
      unobserve = (element: Element) => this.observed.delete(element);
      disconnect = vi.fn(() => this.observed.clear());
      constructor(callback: (entries: readonly Pick<ResizeObserverEntry, "target">[]) => void) {
        observers.push({
          fire: () => callback(Array.from(this.observed, (target) => ({ target }))),
          disconnect: this.disconnect,
        });
      }
    },
  );
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  frames.clear();
  observers.length = 0;
  vi.unstubAllGlobals();
});

function event(
  target: EventTarget,
  type: string,
  fields: Record<string, unknown> = {},
  origin: EventTarget = target,
) {
  const input = Object.assign(new Event(type, { cancelable: true }), fields);
  Object.defineProperty(input, "target", { value: origin });
  target.dispatchEvent(input);
  return input;
}

function fixture(authored: { right: number; top: number } = { right: 4, top: 4 }) {
  const bounds = { left: 100, top: 100, width: 400, height: 300 };
  const size = { width: 100, height: 32 };
  const style = {
    translate: "",
    removeProperty: (name: string) => {
      if (name === "translate") style.translate = "";
    },
  };
  const position = () => (style.translate ? style.translate.split(" ").map(parseFloat) : [0, 0]);
  const card = Object.assign(new ElementTarget(["[data-scient-visual-card]"]), {
    getBoundingClientRect: () => ({
      ...bounds,
      right: bounds.left + bounds.width,
      bottom: bounds.top + bounds.height,
    }),
  });
  const toolbar = Object.assign(new ElementTarget([], card), {
    style,
    getBoundingClientRect: () => {
      const [x = 0, y = 0] = position();
      return {
        left: bounds.left + bounds.width - size.width - authored.right + x,
        top: bounds.top + authored.top + y,
        ...size,
      };
    },
  });
  const captured = new Set<number>();
  const handle = Object.assign(new ElementTarget(["button"], toolbar), {
    focus: vi.fn(),
    hasPointerCapture: (id: number) => captured.has(id),
    setPointerCapture: (id: number) => captured.add(id),
    releasePointerCapture: (id: number) => {
      captured.delete(id);
      event(handle, "lostpointercapture", { pointerId: id });
    },
  });
  // Node has EventTarget but no layout engine. These doubles exercise real
  // event/capture/cleanup transitions with deterministic card measurements.
  const attach = () =>
    attachVisualCardToolbarDrag(
      toolbar as unknown as HTMLElement,
      handle as unknown as HTMLButtonElement,
    );
  const cleanup = attach();
  cleanups.push(cleanup);
  const pointer = (type: string, x: number, y: number, fields: Record<string, unknown> = {}) =>
    event(handle, type, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: x,
      clientY: y,
      ...fields,
    });
  const backgroundDown = (origin: EventTarget = toolbar, fields: Record<string, unknown> = {}) =>
    event(
      toolbar,
      "pointerdown",
      { button: 0, isPrimary: true, pointerId: 1, clientX: 400, clientY: 120, ...fields },
      origin,
    );
  const key = (value: string, fields: Record<string, unknown> = {}) =>
    event(handle, "keydown", { key: value, ...fields });
  return {
    toolbar,
    handle,
    position,
    pointer,
    backgroundDown,
    key,
    captured,
    cleanup,
    attach,
  };
}

describe("visual-card toolbar movement", () => {
  it("keeps an authored top overhang stable when movement begins", () => {
    const f = fixture({ right: 8, top: -12 });
    f.key("ArrowLeft");
    expect(f.position()).toEqual([-10, 0]);
    f.key("ArrowDown");
    expect(f.position()).toEqual([-10, 10]);
    f.key("Home");
    expect(f.toolbar.style.translate).toBe("");
  });

  // regression: 618e73cf1e feat(web): simplify visual cards with movable toolbars (#220)
  it("does not drag from a button control or its nested icon", () => {
    const f = fixture();
    const control = new ElementTarget(["button"], f.toolbar);
    const icon = new ElementTarget([], control);
    for (const target of [control, icon]) {
      expect(f.backgroundDown(target).defaultPrevented).toBe(false);
    }
    expect(f.captured.size).toBe(0);
    expect(f.handle.focus).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    const action = vi.fn();
    control.addEventListener("click", action);
    event(control, "click");
    expect(action).toHaveBeenCalledOnce();
  });
});
