// Zooming the pages recentres them horizontally; right to left browsers count the scroll offset
// from the right, so the centre must be measured from that side.
import "~/index.css";

import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../../test/render";
import { OfficePages } from "./OfficePages";

function Pages(props: { zoom: number }) {
  return (
    <OfficePages
      pages={[{ width: 600, height: 800 }]}
      paint={async () => {}}
      kind="page"
      onError={() => {}}
      zoom={props.zoom}
    />
  );
}

it.each(["ltr", "rtl"] as const)("recentres the pages after a zoom (%s)", async (dir) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const host = document.createElement("div");
  host.style.cssText = "width: 400px; height: 500px; display: flex; flex-direction: column;";
  await using screen = await render(<Pages zoom={0.5} />, { container: host, router: false });
  const scroller = host.querySelector<HTMLElement>(".overflow-auto")!;
  await vi.waitFor(() => expect(scroller.querySelector("canvas")).not.toBeNull());
  await act(() => scroller.dispatchEvent(new Event("scroll")));

  await screen.rerender(<Pages zoom={2} />);
  await vi.waitFor(() => expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth));
  const room = scroller.scrollWidth - scroller.clientWidth;
  expect(Math.abs(scroller.scrollLeft)).toBeCloseTo(room / 2, 0);
});
