import "../../index.css";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";

import { expect, it, vi } from "vite-plus/test";

import { ZoomableImage } from "./ZoomableImage";

async function _cleanupFixture1(_fixture: _Fixture) {
  for (const root of _fixture.root0.splice(0)) await act(async () => await root.unmount());
  _clearOwnedDOM(_fixture);
  vi.unstubAllGlobals();
}

async function mountImage(_fixture: _Fixture) {
  const host = document.createElement("div");
  document.body.append(_ownDOM(_fixture, host));
  const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
  _fixture.root0.push(root);
  await act(async () => {
    await root.rerender(
      <ZoomableImage
        src={`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000"><rect width="1000" height="1000" fill="black"/></svg>')}`}
        name="Figure"
        onError={() => {}}
      />,
    );
  });
  const viewport = host.querySelector<HTMLDivElement>('[role="region"]')!;
  const image = host.querySelector("img")!;
  await image.decode();
  await expect.poll(() => viewport.style.width).not.toBe("");
  host.style.setProperty("--media-width", viewport.style.width);
  const zoom = () => host.querySelector('[aria-live="polite"]')!.textContent;
  const key = async (value: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: value,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    await act(() => viewport.dispatchEvent(event));
    return event;
  };
  return { viewport, image, zoom, key };
}

// The viewport keeps the zoom anchor with a left-to-right scroll offset, so it scrolls left to right
// in any interface direction.
it.each(["ltr", "rtl"] as const)("zooms in around the viewport centre (%s)", async (dir) => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  document.documentElement.dir = dir;
  _fixture.cleanup.defer(() => document.documentElement.removeAttribute("dir"));

  const { viewport, image, zoom, key } = await mountImage(_fixture);
  await key("Enter");
  await expect.poll(zoom).toBe("200% zoom");
  const port = viewport.getBoundingClientRect();
  const picture = image.getBoundingClientRect();
  const offCentre = picture.left + picture.width / 2 - (port.left + viewport.clientWidth / 2);
  expect(Math.abs(offCentre)).toBeLessThan(1);
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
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

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}

function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
