// The table preview windows its columns from a left-to-right scroll offset, so it reads left to
// right in any interface direction: right to left, the first column still shows first, and
// scrolling to the end still draws the last column.
import "~/index.css";

import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import VirtualTablePreview from "./VirtualTablePreview";

const COLUMNS = 40;
const rows = Array.from({ length: 50 }, (_, row) =>
  Array.from({ length: COLUMNS }, (_, column) => `r${row}c${column}`),
);

it.each(["ltr", "rtl"] as const)(
  "shows the first and, once scrolled, the last column (%s)",
  async (dir) => {
    document.documentElement.dir = dir;
    using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
    const host = document.createElement("div");
    host.style.cssText = "width: 480px; height: 400px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <VirtualTablePreview
        name="wide.csv"
        count={rows.length}
        columns={COLUMNS}
        getRows={() => rows}
      />,
      { container: host, router: false },
    );
    const visible = (text: string) => {
      const scroller = host.querySelector<HTMLElement>(".overflow-x-auto")!.getBoundingClientRect();
      const cell = [...host.querySelectorAll<HTMLElement>("*")].find(
        (node) => node.childElementCount === 0 && node.textContent === text,
      );
      if (!cell) return false;
      const box = cell.getBoundingClientRect();
      return box.right > scroller.left && box.left < scroller.right;
    };
    await vi.waitFor(() => expect(visible("r1c0")).toBe(true));

    const scroller = host.querySelector<HTMLElement>(".overflow-x-auto")!;
    await act(() => {
      scroller.scrollLeft = scroller.matches(":dir(rtl)")
        ? -scroller.scrollWidth
        : scroller.scrollWidth;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(visible(`r1c${COLUMNS - 1}`)).toBe(true));
  },
);
