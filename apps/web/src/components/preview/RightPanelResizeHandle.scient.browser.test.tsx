// The side panel's resize line sits on the panel's inner edge, half on each side of it, in both
// reading directions: right to left, the panel's inner edge is its right edge.
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { RightPanelResizeHandle } from "./RightPanelResizeHandle";

const noop = () => {};
const handlers = {
  ref: () => undefined,
  onPointerDown: noop,
  onPointerMove: noop,
  onPointerUp: noop,
  onPointerCancel: noop,
  onLostPointerCapture: noop,
};

it.each(["ltr", "rtl"] as const)(
  "centres the resize line on the panel's edge (%s)",
  async (dir) => {
    document.documentElement.dir = dir;
    using _dir = { [Symbol.dispose]: () => void (document.documentElement.dir = "") };
    await using screen = await render(
      <div data-testid="panel" style={{ position: "relative", width: 300, height: 100 }}>
        <RightPanelResizeHandle handlers={handlers} />
      </div>,
    );
    const panel = screen.container.querySelector("[data-testid=panel]")!.getBoundingClientRect();
    const line = screen.container.querySelector("[role=separator] span")!.getBoundingClientRect();
    const innerEdge = dir === "rtl" ? panel.right : panel.left;
    expect((line.left + line.right) / 2).toBeCloseTo(innerEdge, 1);
  },
);
