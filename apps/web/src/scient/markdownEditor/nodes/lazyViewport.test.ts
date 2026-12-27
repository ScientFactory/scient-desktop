import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LazyViewport } from "./lazyViewport";

type Report = (records: object[]) => void;

describe("LazyViewport", () => {
  let reports: Report[] = [];
  let frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    reports = [];
    frames = [];
    vi.stubGlobal("window", { innerHeight: 800 });
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(report: Report) {
          reports.push(report);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function observed() {
    const element = {} as HTMLElement;
    const viewport = new LazyViewport({ isConnected: false } as HTMLElement);
    viewport.observe(element, { materialize: () => {}, release: () => true });
    const [near, far] = reports as [Report, Report];
    const records = (...seen: boolean[]) =>
      seen.map((isIntersecting) => ({ target: element, isIntersecting, rootBounds: null }));
    return {
      near: (...seen: boolean[]) => near(records(...seen)),
      far: (...seen: boolean[]) => far(records(...seen)),
      nextFrame: () => {
        for (const frame of frames.splice(0)) frame(0);
      },
      built: () => viewport.isMaterialized(element),
      setActive: (active: boolean) => viewport.setActive(active),
    };
  }

  // A slow frame delivers an element's reports together, one observer after the other.
  it("builds an element whose report from before it was placed arrives with the next one", () => {
    const { near, far, nextFrame, built } = observed();
    near(false, true);
    far(false, true);
    nextFrame();
    expect(built()).toBe(true);
  });

  it("does not build an element that left before its frame", () => {
    const { near, far, nextFrame, built } = observed();
    near(true);
    far(true);
    near(false);
    far(false);
    nextFrame();
    expect(built()).toBe(false);
  });

  it("does not build an element that left while the editor was hidden", () => {
    const { near, far, nextFrame, built, setActive } = observed();
    near(true);
    far(true);
    setActive(false);
    near(false);
    far(false);
    setActive(true);
    nextFrame();
    expect(built()).toBe(false);
  });

  it("builds an element still queued, or near again, when the editor is shown", () => {
    const { near, nextFrame, built, setActive } = observed();
    near(true);
    setActive(false);
    near(false, true);
    setActive(true);
    nextFrame();
    expect(built()).toBe(true);
  });
});
