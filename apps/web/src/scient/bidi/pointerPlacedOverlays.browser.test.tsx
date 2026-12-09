// Overlays placed from pointer or screen coordinates (measured from the left) land on those
// coordinates in a right-to-left interface too.
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ThreadContextDragGhost } from "../../components/chat/ThreadContextDragGhost";
import {
  endThreadContextDrag,
  moveThreadContextDrag,
} from "../../components/chat/threadContextDrag";
import { AgentCursorMark } from "../../components/preview/AgentBrowserCursor";
import "../../index.css";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

it.each(["ltr", "rtl"] as const)(
  "shows the drag label beside the pointer (%s)",
  async (direction) => {
    await page.viewport(1280, 800);
    using _direction = interfaceDirection(direction);
    await using _screen = await render(<ThreadContextDragGhost />);
    using _drag = { [Symbol.dispose]: endThreadContextDrag };
    await act(() => moveThreadContextDrag({ x: 200, y: 300 }, { title: "Plan", count: 1 }));
    const label = document.querySelector('[aria-hidden="true"].fixed')!.getBoundingClientRect();
    // 12px right of and below the pointer.
    expect(Math.round(label.left)).toBe(212);
    expect(Math.round(label.top)).toBe(312);
  },
);

it.each(["ltr", "rtl"] as const)(
  "draws the agent's pointer at its place on the page (%s)",
  async (direction) => {
    using _direction = interfaceDirection(direction);
    await using screen = await render(
      <div style={{ position: "relative", width: 400, height: 300 }}>
        <AgentCursorMark phase="move" sequence={1} left={50} top={60} controller="agent" />
      </div>,
    );
    const frame = screen.container.firstElementChild!.getBoundingClientRect();
    const mark = screen.container
      .querySelector("[data-agent-browser-cursor]")!
      .getBoundingClientRect();
    expect(Math.round(mark.left - frame.left)).toBe(50);
  },
);
