// The image viewer zooms around the pointer with a left-to-right scroll offset and centres its zoom
// hint; both must hold in a right-to-left interface.
import "~/index.css";

import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { PreviewImageSurface } from "./PreviewImageSurface";

const url = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="black"/></svg>',
)}`;

// regression: 14a7688c600 fix(web): geometry measured from the left works right to left
it.each(["ltr", "rtl"] as const)(
  "centres the zoom hint and keeps the point under the pointer while zooming (%s)",
  async (dir) => {
    document.documentElement.dir = dir;
    using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
    const host = document.createElement("div");
    host.style.cssText = "width: 600px; height: 400px; display: flex;";
    await using _screen = await render(
      <PreviewImageSurface source={{ url, alt: "Figure" }} className="size-full" />,
      // The wheel gesture is local to this viewport.
      { container: host, router: false },
    );
    const viewport = host.querySelector<HTMLElement>("[data-preview-image-surface]")!;
    await vi.waitFor(() => expect(host.querySelector("img[alt='Figure']")).not.toBeNull());
    const port = viewport.getBoundingClientRect();
    const hint = [...host.querySelectorAll<HTMLElement>("div")]
      .findLast((node) => node.textContent === "Pinch or Ctrl-scroll to zoom")!
      .getBoundingClientRect();
    expect(Math.abs(hint.left + hint.width / 2 - (port.left + port.width / 2))).toBeLessThan(1);

    const point = { clientX: port.left + 150, clientY: port.top + 100 };
    const content = () => viewport.firstElementChild!.getBoundingClientRect();
    const before = content();
    const fraction = (point.clientX - before.left) / before.width;
    await act(() =>
      viewport.dispatchEvent(
        new WheelEvent("wheel", { ...point, deltaY: -200, ctrlKey: true, cancelable: true }),
      ),
    );
    await vi.waitFor(() => expect(content().width).toBeGreaterThan(before.width * 1.2));
    const after = content();
    expect(Math.abs(after.left + fraction * after.width - point.clientX)).toBeLessThan(2);
  },
);
