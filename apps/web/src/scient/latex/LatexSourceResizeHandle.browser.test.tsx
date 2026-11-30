import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { observeResize } from "~/lib/observeResize";

import {
  act,
  fakeTimers,
  render as _fixtureRender,
  stubGlobal as _fixtureStubGlobal,
  type Screen,
} from "../../../test/render";

import { LatexSourceResizeHandle } from "./LatexSourceResizeHandle";
import { observeLatexHeaderFit } from "./observeLatexHeaderFit";
import { observeLatexWidth } from "./observeLatexWidth";

describe("upward LaTeX source resizing", () => {
  const capture = vi.fn();
  const release = vi.fn();

  async function _setupFixture0(_fixture: _Fixture) {
    const previousViewport = { width: innerWidth, height: innerHeight };
    _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
    function Harness() {
      const target = useRef<HTMLTextAreaElement>(null);
      return (
        <>
          <LatexSourceResizeHandle
            field={target}
            onResize={(height) => {
              if (target.current) target.current.style.height = `${height}px`;
            }}
          />
          <textarea ref={target} defaultValue="x^2 + y^2" />
        </>
      );
    }
    await act(async () => await _fixture.root0.rerender(<Harness />));
    _fixture.field = _fixture.host.querySelector("textarea")!;
    _fixture.handle = _fixture.host.querySelector('[role="separator"]')!;
    _fixture.field.style.cssText =
      "position:fixed;bottom:calc(100vh - 500px);width:300px;block-size:100px;box-sizing:border-box";
    expect(_fixture.field.getBoundingClientRect().height).toBe(100);
    expect(_fixture.field.getBoundingClientRect().bottom).toBe(500);
    capture.mockReset();
    release.mockReset();
    Object.assign(_fixture.handle, {
      setPointerCapture: capture,
      hasPointerCapture: () => true,
      releasePointerCapture: release,
    });
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  const pointer = async (_fixture: _Fixture, type: string, y: number, id = 1) =>
    await act(() =>
      _fixture.handle.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: id,
          isPrimary: true,
          button: 0,
          clientY: y,
        }),
      ),
    );
  const key = async (_fixture: _Fixture, key: string) =>
    await act(() =>
      _fixture.handle.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      ),
    );

  it("grows upward while keeping the bottom and code fixed, then releases the gesture", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await pointer(_fixture, "pointerdown", 200);
    expect(capture).toHaveBeenCalledWith(1);
    await pointer(_fixture, "pointermove", 150);
    expect(_fixture.field.style.height).toBe("150px");
    expect(_fixture.field.getBoundingClientRect().bottom).toBe(500);
    expect(_fixture.field.value).toBe("x^2 + y^2");
    await pointer(_fixture, "pointerup", 140);
    expect(_fixture.field.style.height).toBe("160px");
    expect(release).toHaveBeenCalledWith(1);
    await pointer(_fixture, "pointermove", 50);
    expect(_fixture.field.style.height).toBe("160px");
  });

  it("supports keyboard resizing with minimum and maximum bounds", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(() => _fixture.handle.focus());
    expect(_fixture.handle.getAttribute("aria-valuenow")).toBe("100");
    await key(_fixture, "ArrowUp");
    expect(_fixture.field.style.height).toBe("120px");
    await key(_fixture, "ArrowDown");
    expect(_fixture.field.style.height).toBe("100px");
    await key(_fixture, "Home");
    expect(_fixture.field.style.height).toBe("64px");
    await key(_fixture, "ArrowDown");
    expect(_fixture.field.style.height).toBe("64px");
    await key(_fixture, "End");
    expect(_fixture.field.style.height).toBe("320px");
    expect(_fixture.handle.getAttribute("aria-valuenow")).toBe("320");
  });

  it("bounds growth by the visible viewport and ignores other pointers", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await page.viewport(1280, 200);
    expect(visualViewport?.height).toBe(200);
    await pointer(_fixture, "pointerdown", 200);
    await pointer(_fixture, "pointermove", 100, 2);
    expect(_fixture.field.style.height).toBe("");
    await pointer(_fixture, "pointercancel", 100, 2);
    await pointer(_fixture, "pointermove", -200);
    expect(_fixture.field.style.height).toBe("120px");
    await pointer(_fixture, "pointercancel", -200);
    await pointer(_fixture, "pointermove", 220);
    expect(_fixture.field.style.height).toBe("120px");
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement,
      field: undefined! as HTMLTextAreaElement,
      handle: undefined! as HTMLDivElement,
      stack,
      cleanup,
      root0: undefined! as Screen,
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
});

describe("responsive LaTeX header fitting", () => {
  async function fitAfterResize(row: HTMLElement, change: () => void) {
    let deliver!: () => void;
    const delivered = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    const stop = observeResize(row, deliver);
    try {
      change();
      await delivered;
      await vi.advanceTimersByTimeAsync(300);
    } finally {
      stop();
    }
  }
  const steps = ["first", "second", "third"];

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.styles = document.createElement("style");
    _fixture.styles.textContent = `
      .test-header-fit { display:flex; white-space:nowrap; overflow:hidden; width:200px; height:28px; font:16px monospace; }
      .test-header-fit > span { flex:0 0 auto; }
      .test-header-fit .required { min-width:100px; }
      .test-header-fit .optional { width:60px; }
      .test-header-fit[data-fit~="first"] .first,
      .test-header-fit[data-fit~="second"] .second,
      .test-header-fit[data-fit~="third"] .third { display:none; }
    `;
    document.head.append(_fixture.styles);
    _fixture.row = document.createElement("div");
    _fixture.row.className = "test-header-fit";
    _fixture.required = document.createElement("span");
    _fixture.required.className = "required";
    _fixture.required.textContent = "Controls";
    _fixture.row.append(_fixture.required);
    for (const step of steps) {
      const control = document.createElement("span");
      control.className = `optional ${step}`;
      control.textContent = step;
      _fixture.row.append(control);
    }
    document.body.append(_fixture.row);
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    _fixture.dispose?.();
    _fixture.dispose = undefined;
    _fixture.row.remove();
    _fixture.styles.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }

  it("does not read geometry at installation and preserves ordered compaction on resize", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    using _clock = fakeTimers();

    const reads = vi.spyOn(_fixture.row, "scrollWidth", "get");
    const clientReads = vi.spyOn(_fixture.row, "clientWidth", "get");
    _fixture.dispose = observeLatexHeaderFit(_fixture.row, steps);
    expect(reads).not.toHaveBeenCalled();
    expect(clientReads).not.toHaveBeenCalled();
    await fitAfterResize(_fixture.row, () => {});
    expect(_fixture.row.dataset.fit).toBe("first second");
    expect(_fixture.row.scrollWidth).toBeLessThanOrEqual(_fixture.row.clientWidth + 1);
    await fitAfterResize(_fixture.row, () => {
      _fixture.row.style.width = "120px";
    });
    expect(_fixture.row.dataset.fit).toBe("first second third");
    await fitAfterResize(_fixture.row, () => {
      _fixture.row.style.width = "300px";
    });
    expect(_fixture.row.dataset.fit).toBe("");
  });

  it("coalesces content changes and restores controls when the content shrinks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    using _clock = fakeTimers();

    _fixture.dispose = observeLatexHeaderFit(_fixture.row, steps);
    await fitAfterResize(_fixture.row, () => {});
    expect(_fixture.row.dataset.fit).toBe("first second");
    const reads = vi.spyOn(_fixture.row, "scrollWidth", "get");
    for (let i = 0; i < 20; i++) _fixture.required.textContent = "Long status message " + i;
    await vi.advanceTimersByTimeAsync(300);
    expect(_fixture.row.dataset.fit).toBe("first second third");
    expect(reads).toHaveBeenCalledTimes(3);
    _fixture.required.textContent = "OK";
    await vi.advanceTimersByTimeAsync(300);
    expect(_fixture.row.dataset.fit).toBe("first second");
  });

  it("keeps the last fit while hidden and cancels queued measurements on cleanup", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    using _clock = fakeTimers();

    _fixture.dispose = observeLatexHeaderFit(_fixture.row, steps);
    await fitAfterResize(_fixture.row, () => {});
    expect(_fixture.row.dataset.fit).toBe("first second");
    await fitAfterResize(_fixture.row, () => {
      _fixture.row.style.display = "none";
    });
    expect(_fixture.row.dataset.fit).toBe("first second");
    await fitAfterResize(_fixture.row, () => {
      _fixture.row.style.width = "300px";
      _fixture.row.style.display = "flex";
    });
    expect(_fixture.row.dataset.fit).toBe("");
    const reads = vi.spyOn(_fixture.row, "scrollWidth", "get");
    _fixture.required.textContent = "Queued status update";
    await Promise.resolve();
    _fixture.dispose();
    _fixture.dispose = undefined;
    await fitAfterResize(_fixture.row, () => {
      _fixture.row.style.width = "120px";
    });
    expect(reads).not.toHaveBeenCalled();
    expect(_fixture.row.dataset.fit).toBe("");
  });

  it("finishes without animation frames and cancels a detached initial fit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    using _clock = fakeTimers();

    using _frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(2147483000);
    _fixture.dispose = observeLatexHeaderFit(_fixture.row, steps);
    await fitAfterResize(_fixture.row, () => {});
    expect(_fixture.row.dataset.fit).toBe("first second");
    _fixture.dispose();
    _fixture.dispose = undefined;
    _fixture.row.dataset.fit = "";
    const reads = vi.spyOn(_fixture.row, "scrollWidth", "get");
    observeLatexHeaderFit(_fixture.row, steps)();
    await vi.advanceTimersByTimeAsync(300);
    expect(reads).not.toHaveBeenCalled();
    expect(_fixture.row.dataset.fit).toBe("");
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      dispose: undefined! as (() => void) | undefined,

      row: undefined! as HTMLDivElement,
      required: undefined! as HTMLSpanElement,
      styles: undefined! as HTMLStyleElement,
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
});

describe("observed LaTeX layout width", () => {
  async function resizeDelivered(element: HTMLElement, change: () => void) {
    let deliver!: () => void;
    const delivered = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    const stop = observeResize(element, deliver);
    try {
      change();
      await delivered;
    } finally {
      stop();
    }
  }
  const nativeClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!.get!;

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.panel = document.createElement("div");
    _fixture.panel.style.cssText =
      "box-sizing:border-box;width:420.5px;height:80px;padding:7.25px;border:3px solid black;overflow:auto;scrollbar-gutter:stable";
    const content = document.createElement("div");
    content.style.height = "200px";
    _fixture.panel.append(content);
    document.body.append(_fixture.panel);
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    _fixture.dispose?.();
    _fixture.dispose = undefined;
    _fixture.panel.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }

  it("matches client width across padding, borders, scrolling and transforms without geometry reads", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const reads = vi.spyOn(_fixture.panel, "clientWidth", "get");
    const widths: number[] = [];
    _fixture.dispose = observeLatexWidth(_fixture.panel, (width) => widths.push(width));
    expect(widths).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    await expect.poll(() => widths.at(-1)).toBe(nativeClientWidth.call(_fixture.panel));
    _fixture.panel.style.width = "267.5px";
    await expect.poll(() => widths.at(-1)).toBe(nativeClientWidth.call(_fixture.panel));
    _fixture.panel.style.transform = "scale(0.6)";
    _fixture.panel.style.paddingInline = "13.5px";
    _fixture.panel.style.width = "330.5px";
    await expect.poll(() => widths.at(-1)).toBe(nativeClientWidth.call(_fixture.panel));
    expect(_fixture.panel.getBoundingClientRect().width).toBeLessThan(widths.at(-1)!);
    expect(reads).not.toHaveBeenCalled();
  });

  it("retains the last useful width while hidden and disconnects on cleanup", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const widths: number[] = [];
    _fixture.dispose = observeLatexWidth(_fixture.panel, (width) => widths.push(width));
    await expect.poll(() => widths.length).toBe(1);
    await resizeDelivered(_fixture.panel, () => {
      _fixture.panel.style.display = "none";
    });
    expect(widths.length).toBe(1);
    _fixture.panel.style.width = "275px";
    _fixture.panel.style.display = "block";
    await expect.poll(() => widths.at(-1)).toBe(nativeClientWidth.call(_fixture.panel));
    const count = widths.length;
    _fixture.dispose();
    _fixture.dispose = undefined;
    await resizeDelivered(_fixture.panel, () => {
      _fixture.panel.style.width = "350px";
    });
    expect(widths.length).toBe(count);
  });

  it("defers and cancels the compatibility measurement when ResizeObserver is unavailable", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.stack.use(_fixtureStubGlobal("ResizeObserver", undefined));
    using _timers = fakeTimers();
    const reads = vi.spyOn(_fixture.panel, "clientWidth", "get");
    const widths: number[] = [];
    _fixture.dispose = observeLatexWidth(_fixture.panel, (width) => widths.push(width));
    expect(reads).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(48);
    expect(widths.at(-1)).toBe(nativeClientWidth.call(_fixture.panel));
    expect(reads).toHaveBeenCalledTimes(1);
    const cancelled = vi.fn();
    observeLatexWidth(_fixture.panel, cancelled)();
    await vi.advanceTimersByTimeAsync(48);
    expect(cancelled).not.toHaveBeenCalled();
    expect(reads).toHaveBeenCalledTimes(1);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      dispose: undefined! as (() => void) | undefined,

      panel: undefined! as HTMLDivElement,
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
});
