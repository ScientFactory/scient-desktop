import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { type SidebarRouteReveal, useActiveRowReveal } from "./routeReveal";

const ROW_HEIGHT_PX = 24;

function RevealList(props: {
  readonly reveal: SidebarRouteReveal;
  readonly rowKeys: ReadonlyArray<string>;
  readonly activeKey: string | null;
  readonly inPlace?: boolean;
}) {
  const revealActiveRow = useActiveRowReveal(props.reveal, props.activeKey, props.inPlace);
  return (
    <ul aria-label="Threads" style={{ height: ROW_HEIGHT_PX * 4, overflowY: "auto", margin: 0 }}>
      {props.rowKeys.map((key) => (
        <li
          key={key}
          ref={key === props.activeKey ? (row) => revealActiveRow(row, key) : undefined}
          tabIndex={-1}
          style={{ height: ROW_HEIGHT_PX }}
        >
          {key}
        </li>
      ))}
    </ul>
  );
}

const rowKeys = (count: number) => Array.from({ length: count }, (_, index) => `thread-${index}`);
const newReveal = (): SidebarRouteReveal => ({ observedKey: null, pendingKey: null });

describe("useActiveRowReveal", () => {
  it("scrolls an off-screen row into view when the route opens its thread", async () => {
    const reveal = newReveal();
    const keys = rowKeys(50);
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    const target = screen.getByText("thread-40", { exact: true });
    await expect.element(target).not.toBeInViewport();

    await screen.rerender(<RevealList reveal={reveal} rowKeys={keys} activeKey="thread-40" />);

    await expect.element(target).toBeInViewport();
  });

  it("leaves the list where it is when the user clicked the row that opened the thread", async () => {
    const reveal = newReveal();
    const keys = rowKeys(50);
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    await userEvent.hover(screen.getByText("thread-2", { exact: true }));
    // Even a no-op scroll forces a layout of the thread being opened.
    using scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");

    await screen.rerender(<RevealList reveal={reveal} rowKeys={keys} activeKey="thread-2" />);

    await vi.waitFor(() => expect(reveal.pendingKey).toBeNull());
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("reveals the active row when it mounts after the shells arrive", async () => {
    const reveal = newReveal();
    // The route already names the thread, but its environment's shells have not
    // listed it yet.
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={rowKeys(5)} activeKey="thread-40" />,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    await expect.element(screen.getByText("thread-4", { exact: true })).toBeInTheDocument();

    await screen.rerender(
      <RevealList reveal={reveal} rowKeys={rowKeys(50)} activeKey="thread-40" />,
    );

    await expect.element(screen.getByText("thread-40", { exact: true })).toBeInViewport();
  });

  it("stops watching a hidden active row once it unmounts", async () => {
    const reveal = newReveal();
    using observe = vi.spyOn(ResizeObserver.prototype, "observe");
    using unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    using disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
    await using screen = await render(
      <div hidden>
        <RevealList reveal={reveal} rowKeys={rowKeys(50)} activeKey="thread-40" />
      </div>,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    const row = screen.getByText("thread-40", { exact: true }).element();
    // SCIENT-FORK: Scient's shared observer groups targets by box, so it names the box too.
    // The reveal starts a frame after commit, so the row is watched from then.
    await vi.waitFor(() => expect(observe).toHaveBeenCalledWith(row, { box: "content-box" }));

    // A widening viewport unmounts the closed sheet before it ever opens.
    await screen.rerender(<div hidden />);

    expect(
      unobserve.mock.calls.some(([target]) => target === row) || disconnect.mock.calls.length > 0,
    ).toBe(true);
  });

  it("reveals a distant row nested inside a content-visibility:auto item, including after a hidden sheet opens", async () => {
    function SkippedContentList(props: {
      readonly reveal: SidebarRouteReveal;
      readonly rowKeys: ReadonlyArray<string>;
      readonly activeKey: string | null;
      readonly initiallyHidden?: boolean;
    }) {
      const revealActiveRow = useActiveRowReveal(props.reveal, props.activeKey);
      return (
        <div
          data-testid="sheet-wrapper"
          style={props.initiallyHidden ? { display: "none" } : undefined}
        >
          <ul
            aria-label="Threads"
            style={{ height: ROW_HEIGHT_PX * 4, overflowY: "auto", margin: 0, padding: 0 }}
          >
            {props.rowKeys.map((key) => (
              <li
                key={key}
                data-thread-item={key}
                style={{
                  listStyle: "none",
                  contentVisibility: "auto",
                  containIntrinsicSize: `auto ${ROW_HEIGHT_PX}px`,
                }}
              >
                <div
                  ref={key === props.activeKey ? (row) => revealActiveRow(row, key) : undefined}
                  style={{ height: ROW_HEIGHT_PX }}
                >
                  {key}
                </div>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener("error", onError);
    try {
      const keys = rowKeys(200);
      const reveal = newReveal();
      {
        await using screen = await render(
          <SkippedContentList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
          { router: false },
        );

        await screen.rerender(
          <SkippedContentList reveal={reveal} rowKeys={keys} activeKey="thread-180" />,
        );
        await expect.element(screen.getByText("thread-180", { exact: true })).toBeInViewport();
        expect(reveal.pendingKey).toBeNull();
      }

      // Mount a fresh list at scrollTop=0 so the distant row stays skipped by content-visibility:auto
      // when the kept-mounted narrow sheet opens without re-rendering rows.
      const sheetReveal = newReveal();
      using getClientRects = vi.spyOn(Element.prototype, "getClientRects");
      await using sheetScreen = await render(
        <SkippedContentList
          reveal={sheetReveal}
          rowKeys={keys}
          activeKey="thread-190"
          initiallyHidden
        />,
        { router: false },
      );
      await vi.waitFor(() => expect(getClientRects).toHaveBeenCalled());
      expect(sheetReveal.pendingKey).toBe("thread-190");

      const wrapper = sheetScreen.getByTestId("sheet-wrapper").element() as HTMLElement;
      wrapper.style.display = "";
      await expect.element(sheetScreen.getByText("thread-190", { exact: true })).toBeInViewport();
      expect(sheetReveal.pendingKey).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
    }
  });
});
