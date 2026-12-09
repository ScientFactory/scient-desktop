// The image viewer zooms around the pointer with a left-to-right scroll offset and centres its zoom
// hint; both must hold in a right-to-left interface.
import "~/index.css";

import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { PreviewImageSurface } from "./PreviewImageSurface";

const url = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="black"/></svg>',
)}`;

async function renderViewer(dir: "ltr" | "rtl") {
  document.documentElement.dir = dir;
  const host = document.createElement("div");
  host.style.cssText = "width: 600px; height: 400px; display: flex;";
  const screen = await render(
    <PreviewImageSurface source={{ url, alt: "Figure" }} className="size-full" />,
    { container: host, router: false },
  );
  const viewport = host.querySelector<HTMLElement>("[data-preview-image-surface]")!;
  await vi.waitFor(() => expect(host.querySelector("img[alt='Figure']")).not.toBeNull());
  return {
    viewport,
    hint: () =>
      [...host.querySelectorAll<HTMLElement>("div")].findLast(
        (node) => node.textContent === "Pinch or Ctrl-scroll to zoom",
      )!,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      document.documentElement.removeAttribute("dir");
    },
  };
}

it.each(["ltr", "rtl"] as const)("centres the zoom hint (%s)", async (dir) => {
  await using viewer = await renderViewer(dir);
  const port = viewer.viewport.getBoundingClientRect();
  const hint = viewer.hint().getBoundingClientRect();
  expect(Math.abs(hint.left + hint.width / 2 - (port.left + port.width / 2))).toBeLessThan(1);
});

it.each(["ltr", "rtl"] as const)(
  "keeps the point under the pointer while zooming (%s)",
  async (dir) => {
    await using viewer = await renderViewer(dir);
    const { viewport } = viewer;
    const port = viewport.getBoundingClientRect();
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
