import type { LegendListRef } from "@legendapp/list/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import { useThreadFindHighlights } from "./threadFindHighlights";
import { readThreadFindPosition } from "./threadFindPosition";
import { useThreadFindNavigation } from "./useThreadFindNavigation";

describe("find highlight caching", () => {
  function Probe(props: Parameters<typeof useThreadFindHighlights>[0]) {
    useThreadFindHighlights(props);
    return null;
  }
  const activeRanges = () => [
    ...(CSS.highlights.get("t3-thread-find-active") as unknown as Set<Range>),
  ];

  function setup() {
    using stack = new DisposableStack();
    const highlights = ["t3-thread-find", "t3-thread-find-active"].map(
      (name) => [name, CSS.highlights.get(name)] as const,
    );
    stack.defer(() => {
      for (const [name, highlight] of highlights) {
        if (highlight) CSS.highlights.set(name, highlight);
        else CSS.highlights.delete(name);
      }
    });
    const container = document.createElement("div");
    container.innerHTML =
      '<div data-timeline-row-id="first"><p data-thread-find-text>COD4 and COD4</p></div>' +
      '<div data-timeline-row-id="second"><p data-thread-find-text>COD4</p></div>';
    document.body.append(container);
    stack.defer(() => container.remove());
    const environment = stack.move();
    return {
      container,
      onActiveRange: vi.fn(),
      [Symbol.dispose]: () => environment.dispose(),
    };
  }

  it("checks only the old and new occurrence when cycling thousands of cached matches", async () => {
    using find = setup();
    const { container, onActiveRange } = find;
    container.innerHTML =
      '<div data-timeline-row-id="first"><div data-thread-find-fold><p data-thread-find-text>' +
      "COD4 ".repeat(1500) +
      "</p></div></div>";
    // Scroll, resize and text changes re-place every match on a later frame; hold those
    // frames so only the cycle itself measures.
    using _frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    using bounds = vi.spyOn(Range.prototype, "getBoundingClientRect");
    container.style.width = "800px";
    const fold = container.querySelector<HTMLElement>("[data-thread-find-fold]")!;
    fold.style.cssText = "height:100px;overflow:hidden;white-space:nowrap";
    expect(fold.getBoundingClientRect().height).toBe(100);
    const props = {
      container,
      query: "COD4",
      activeRowId: "first",
      activeOccurrence: 0,
      onActiveRange,
    };
    await using screen = await render(<Probe {...props} />);
    const inactive = CSS.highlights.get("t3-thread-find");
    const first = activeRanges()[0];
    bounds.mockClear();
    await screen.rerender(<Probe {...props} activeOccurrence={1} />);
    expect(bounds).toHaveBeenCalledTimes(2);
    expect(CSS.highlights.get("t3-thread-find")).toBe(inactive);
    expect(inactive?.size).toBe(1499);
    expect(inactive?.has(first!)).toBe(true);
    expect(activeRanges()[0]?.startOffset).toBe(5);
    expect(inactive?.has(activeRanges()[0]!)).toBe(false);
  });
});

describe("reading position for find", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    await vi.restoreAllMocks();
  }
  function viewport(_fixture: _Fixture, text = "COD4 COD4") {
    const container = document.createElement("div");
    container.innerHTML = `<div data-timeline-row-id="above"><div data-thread-find-text>COD4</div></div>
    <div data-timeline-row-id="reading"><div data-thread-find-text>${text}</div></div>`;
    container.style.cssText =
      "position:fixed;left:0;top:100px;width:500px;height:400px;overflow:hidden";
    const above = container.children[0] as HTMLElement;
    above.style.cssText = "position:absolute;left:0;top:-100px;width:500px;height:80px";
    const reading = container.children[1] as HTMLElement;
    reading.style.cssText =
      "position:absolute;left:0;top:-50px;width:500px;height:300px;line-height:20px";
    if (text === "COD4 COD4")
      reading.firstElementChild!.innerHTML =
        '<span style="display:block;height:100px">COD4 </span><span style="display:block">COD4</span>';
    document.body.append(container);
    _fixture.stack.defer(() => container.remove());
    return container;
  }

  // regression: 12069eefd7 feat(web): find messages and plans in the current thread (#10439)
  it("skips earlier rows and occurrences above the viewport within the current message", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const container = viewport(_fixture);
    expect(readThreadFindPosition(container, "COD4", (id) => id, 100)).toEqual({
      entryId: "reading",
      occurrence: 1,
    });
  });
  // regression: 12069eefd7 feat(web): find messages and plans in the current thread (#10439)
  it("starts after the current message when all its occurrences are above the viewport", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const container = viewport(_fixture);
    container.querySelectorAll<HTMLElement>("span")[1]!.style.transform = "translateY(-100px)";
    expect(readThreadFindPosition(container, "COD4", (id) => id, 100)).toEqual({
      entryId: "reading",
      occurrence: 2,
    });
  });
  // regression: 12069eefd7 feat(web): find messages and plans in the current thread (#10439)
  it("anchors unmatched or folded content and excludes rows hidden behind the composer", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const container = viewport(_fixture, "nothing");
    expect(readThreadFindPosition(container, "COD4", () => "folded-message", 100)).toEqual({
      entryId: "folded-message",
      occurrence: 0,
    });
    (container.children[1] as HTMLElement).style.top = "320px";
    expect(readThreadFindPosition(container, "COD4", (id) => id, 100)).toBeUndefined();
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
});

describe("find result navigation", () => {
  const renders = vi.fn();
  function Probe(props: Parameters<typeof useThreadFindNavigation>[0]) {
    renders();
    useThreadFindNavigation(props);
    return null;
  }
  const scrollToIndex = vi.fn<LegendListRef["scrollToIndex"]>();
  const scrollToOffset = vi.fn<LegendListRef["scrollToOffset"]>();
  function setup(_fixture: _Fixture) {
    vi.clearAllMocks();
    using stack = new DisposableStack();
    const highlights = ["t3-thread-find", "t3-thread-find-active"].map(
      (name) => [name, CSS.highlights.get(name)] as const,
    );
    stack.defer(() => {
      for (const [name, highlight] of highlights) {
        if (highlight) CSS.highlights.set(name, highlight);
        else CSS.highlights.delete(name);
      }
    });
    _fixture.container = document.createElement("div");
    _fixture.container.innerHTML =
      '<div data-timeline-row-id="message"><p data-thread-find-text>COD4 and COD4</p></div>';
    _fixture.container.dataset.nativeFindFixture = "true";
    _fixture.container.style.cssText =
      "position:fixed;left:0;top:0;width:800px;height:600px;overflow:hidden";
    const style = document.createElement("style");
    style.textContent =
      "[data-native-find-fixture] [data-thread-find-text]{position:absolute;top:var(--find-text-top,0px);margin:0;font:16px/20px Arial}";
    document.body.append(style);
    stack.defer(() => style.remove());
    document.body.append(_fixture.container);
    _fixture.initializeGeometry();
    const ownContainer = _fixture.container;
    stack.defer(() => ownContainer.remove());
    scrollToIndex.mockResolvedValue();
    _fixture.props = {
      container: _fixture.container,
      query: "COD4",
      match: {
        entryId: "message",
        runId: null,
        occurrence: 0,
      },
      navigationId: 0,
      rowIndex: 0,
      entries: [
        {
          id: "message",
        },
      ],
      listRef: {
        current: {
          scrollToIndex,
          scrollToOffset,
          getState: () => ({
            scroll: 300,
          }),
        } as unknown as LegendListRef,
      },
      contentInsetEndAdjustment: 100,
      listReady: true,
    };
    return stack.move();
  }

  // regression: 12069eefd7 feat(web): find messages and plans in the current thread (#10439)
  it("moves only far enough to reveal text below the composer", async () => {
    await using _fixture = _createFixture();
    using _environment = setup(_fixture);
    await using screen = await render(<Probe {..._fixture.props} />);
    _fixture.moveText(450);
    await screen.rerender(
      <Probe
        {..._fixture.props}
        navigationId={1}
        match={{
          entryId: "message",
          runId: null,
          occurrence: 1,
        }}
      />,
    );
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
      offset: 346 + _fixture.textHeight,
      animated: false,
    });
  });
  // regression: 12069eefd7 feat(web): find messages and plans in the current thread (#10439)
  it("keeps the selected text visible when newly measured rows shift during scrolling", async () => {
    await using _fixture = _createFixture();
    using _environment = setup(_fixture);
    let scroll = 300;
    _fixture.props.listRef.current = {
      scrollToIndex,
      scrollToOffset,
      getState: () => ({
        scroll,
      }),
    } as unknown as LegendListRef;
    scrollToOffset
      .mockImplementationOnce(async ({ offset }) => {
        scroll = offset;
      })
      .mockImplementationOnce(async ({ offset }) => {
        scroll = offset;
        _fixture.moveText(200);
      });
    await using screen = await render(<Probe {..._fixture.props} />);
    _fixture.moveText(450);
    await screen.rerender(
      <Probe
        {..._fixture.props}
        navigationId={1}
        match={{
          entryId: "message",
          runId: null,
          occurrence: 1,
        }}
      />,
    );
    await vi.waitFor(() => {
      expect(_fixture.rect.top).toBe(200);
      expect(scrollToOffset.mock.calls).toEqual([
        [
          {
            offset: 346 + _fixture.textHeight,
            animated: false,
          },
        ],
        [
          {
            offset: 392 + 2 * _fixture.textHeight,
            animated: false,
          },
        ],
      ]);
      expect(renders).toHaveBeenCalledTimes(2);
    });
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    let baseline = 0;
    let textHeight = 0;
    const fixture = {
      get rect() {
        const range = document.createRange();
        range.selectNodeContents(fixture.container.querySelector("[data-thread-find-text]")!);
        return range.getBoundingClientRect();
      },
      get textHeight() {
        return textHeight;
      },
      initializeGeometry() {
        const rect = fixture.rect;
        expect(rect.height).toBeGreaterThan(0);
        baseline = rect.top;
        textHeight = rect.height;
        fixture.moveText(200);
      },
      moveText(top: number) {
        fixture.container.style.setProperty("--find-text-top", `${top - baseline}px`);
      },
      props: undefined! as ComponentProps<typeof Probe>,
      container: undefined! as HTMLDivElement,
      stack,
      async [Symbol.asyncDispose]() {
        await stack.disposeAsync();
      },
    };
    return fixture;
  }
  type _Fixture = ReturnType<typeof _createFixture>;
});
