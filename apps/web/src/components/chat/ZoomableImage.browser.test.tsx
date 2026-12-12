import "../../index.css";
import { act, render } from "../../../test/render";

import { expect, it } from "vite-plus/test";

import { ZoomableImage } from "./ZoomableImage";

// The viewport keeps the zoom anchor with a left-to-right scroll offset, so it scrolls left to right
// in any interface direction.
it.each(["ltr", "rtl"] as const)("zooms in around the viewport centre (%s)", async (dir) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using screen = await render(
    <ZoomableImage
      src={`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000"><rect width="1000" height="1000" fill="black"/></svg>')}`}
      name="Figure"
      onError={() => {}}
    />,
    // The image handles keyboard zoom directly.
    { router: false },
  );
  const host = screen.container;
  const viewport = host.querySelector<HTMLDivElement>('[role="region"]')!;
  const image = host.querySelector("img")!;
  await image.decode();
  await expect.poll(() => viewport.style.width).not.toBe("");
  host.style.setProperty("--media-width", viewport.style.width);
  const zoom = () => host.querySelector('[aria-live="polite"]')!.textContent;
  await act(() =>
    viewport.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  await expect.poll(zoom).toBe("200% zoom");
  const port = viewport.getBoundingClientRect();
  const picture = image.getBoundingClientRect();
  const offCentre = picture.left + picture.width / 2 - (port.left + viewport.clientWidth / 2);
  expect(Math.abs(offCentre)).toBeLessThan(1);
});
