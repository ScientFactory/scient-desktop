import { render as _fixtureRender, act } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import "../../index.css";

import {
  ScientImageControls,
  type ScientImageAction,
  type ScientImageContextMenuHandler,
  type ScientImageContextMenuOpener,
  type ScientImageControlsProps,
} from "./ScientImageControls";

async function _setupFixture0(_fixture: _Fixture) {}

function nativeImageUrl(token: string) {
  const url = new URL("/test/fixtures/assets/0001.png", window.location.href);
  url.hash = token;
  return url.href;
}

function holdNativePreviewImages() {
  const hold = (event: Event) => {
    if (
      event.isTrusted &&
      event.target instanceof HTMLImageElement &&
      event.target.closest("[data-preview-image-surface]")
    )
      event.stopImmediatePropagation();
  };
  // The viewer is portalled, outside the inline control's render container.
  document.addEventListener("load", hold, true);
  document.addEventListener("error", hold, true);
  return {
    [Symbol.dispose]() {
      document.removeEventListener("load", hold, true);
      document.removeEventListener("error", hold, true);
    },
  };
}

async function _cleanupFixture1(_fixture: _Fixture) {
  for (const cleanup of _fixture.cleanups.splice(0)) await cleanup();
  _clearOwnedDOM(_fixture);
  vi.unstubAllGlobals();
}

async function fixture(
  _fixture: _Fixture,
  actions: readonly ScientImageAction[],
  showContextMenu: ScientImageContextMenuHandler,
  initial: Partial<ScientImageControlsProps> = {},
) {
  const anchor = document.createElement("span");
  anchor.dataset.scientVisualCard = "true";
  const image = document.createElement("img");
  const caption = document.createElement("textarea");
  const controls = document.createElement("span");
  anchor.append(image, caption, controls);
  document.body.append(_ownDOM(_fixture, anchor));
  const root = _fixture.stack.use(
    await _fixtureRender(null, { container: controls, router: false }),
  );
  _fixture.cleanups.push(async () => {
    await act(async () => await root.unmount());
  });
  let overrides = initial;
  const render = async (next: Partial<ScientImageControlsProps> = {}) => {
    overrides = { ...overrides, ...next };
    await act(
      async () =>
        await root.rerender(
          <ScientImageControls
            imageURL={nativeImageUrl("figure.png")}
            alt=""
            displayName="figure.png"
            loaded
            selected
            authoring
            anchor={anchor}
            actions={actions}
            showContextMenu={showContextMenu}
            {...overrides}
          />,
        ),
    );
  };
  await render();
  return { anchor, image, caption, controls, render };
}

describe("shared image controls", () => {
  it("isolates fresh viewer access and retry from inline image refresh", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    using delivery = holdNativePreviewImages();
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(nativeImageUrl("fresh-1"))
      .mockResolvedValueOnce(nativeImageUrl("fresh-2"));
    const inlineRetry = vi.fn();
    const { controls } = await fixture(_fixture, [], async () => null, {
      sourceIdentity: "figure",
      resolveViewerSource: resolve,
      onRetry: inlineRetry,
    });
    await act(() =>
      controls.querySelector<HTMLButtonElement>('button[aria-label="Expand image"]')!.click(),
    );
    const preview = document.querySelector<HTMLImageElement>("[data-preview-image-surface] img")!;
    expect(preview.src).toBe(nativeImageUrl("fresh-1"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Loading figure…");
    await act(() => preview.dispatchEvent(new Event("error")));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Unable to display this image",
    );
    await act(() =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
        .find((button) => button.textContent === "Try again")!
        .click(),
    );
    const retried = document.querySelector<HTMLImageElement>("[data-preview-image-surface] img")!;
    expect(retried.src).toBe(nativeImageUrl("fresh-2"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Loading figure…");
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(inlineRetry).not.toHaveBeenCalled();
    await act(async () => {
      await retried.decode();
      expect(retried.naturalWidth).toBe(16);
      delivery[Symbol.dispose]();
      retried.dispatchEvent(new Event("load"));
    });
    const displayed = document.querySelector<HTMLImageElement>("[data-preview-image-surface] img")!;
    expect(displayed.src).toBe(nativeImageUrl("fresh-2"));
    expect(displayed.hasAttribute("aria-hidden")).toBe(false);
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Loading figure…");
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
      "Unable to display this image",
    );
  });

  it("ignores fresh viewer resolution after close or source replacement", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let resolve!: (url: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const { controls, render } = await fixture(_fixture, [], async () => null, {
      sourceIdentity: "first",
      resolveViewerSource: () => pending,
    });
    await act(() =>
      controls.querySelector<HTMLButtonElement>('button[aria-label="Expand image"]')!.click(),
    );
    await act(() =>
      document
        .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!
        .click(),
    );
    await render({ sourceIdentity: "second", imageURL: nativeImageUrl("second.png") });
    await act(() => resolve(nativeImageUrl("stale-first")));
    expect(document.querySelector('[role="dialog"][data-open]')).toBeNull();
    expect(document.querySelector(`img[src="${nativeImageUrl("stale-first")}"]`)).toBeNull();
    await render({ sourceIdentity: "first", imageURL: nativeImageUrl("figure.png") });
    expect(document.querySelector('[role="dialog"][data-open]')).toBeNull();
  });

  it("runs a picker action in the item click and closes the viewer", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let inClick = false;
    const action = vi.fn(() => {
      expect(inClick).toBe(true);
    });
    const { controls } = await fixture(
      _fixture,
      [
        {
          id: "replace-image",
          label: "Replace image",
          closeViewer: true,
          requiresUserActivation: true,
          run: action,
        },
      ],
      async () => null,
    );
    await act(() =>
      controls.querySelector<HTMLButtonElement>('button[aria-label="Expand image"]')!.click(),
    );
    await act(() =>
      document
        .querySelector('[role="dialog"]')!
        .querySelector<HTMLButtonElement>('button[aria-label="More image actions"]')!
        .click(),
    );
    const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (entry) => entry.textContent === "Replace image",
    )!;
    await act(() => {
      inClick = true;
      item.click();
      expect(action).toHaveBeenCalledOnce();
      inClick = false;
    });
    expect(document.querySelector('[role="dialog"][data-open]') !== null).toBe(false);
  });

  it("preserves native caption context menus and ignores actions after unmount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let choose!: (id: string | null) => void;
    const show = vi.fn<ScientImageContextMenuHandler>().mockImplementation(
      () =>
        new Promise((resolve) => {
          choose = resolve;
        }),
    );
    const remove = vi.fn();
    const { image, caption } = await fixture(
      _fixture,
      [{ id: "remove-image", label: "Remove from document", run: remove }],
      show,
    );
    const nativeContext = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    caption.dispatchEvent(nativeContext);
    expect(nativeContext.defaultPrevented).toBe(false);
    expect(show).not.toHaveBeenCalled();
    await act(() =>
      image.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(show).toHaveBeenCalledOnce();
    await _fixture.cleanups.pop()!();
    await act(() => choose("remove-image"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("lends a registered host its menu opener while mounted", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const show = vi.fn<ScientImageContextMenuHandler>().mockResolvedValue(null);
    const openers: ScientImageContextMenuOpener[] = [];
    const released = vi.fn();
    const registerContextMenu = vi.fn((opener: ScientImageContextMenuOpener) => {
      openers.push(opener);
      return () => released(opener);
    });
    const { anchor, render } = await fixture(
      _fixture,
      [{ id: "remove-image", label: "Remove from document", run: vi.fn() }],
      show,
      { registerContextMenu },
    );
    expect(registerContextMenu).toHaveBeenCalledOnce();
    await act(() => openers[0]!({ x: 12, y: 34 }));
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0]![1]).toEqual({ x: 12, y: 34 });

    // New props hand over a new opener and take the old one back.
    await render({ actions: [{ id: "copy-image", label: "Copy image", run: vi.fn() }] });
    expect(released).toHaveBeenCalledWith(openers[0]);
    expect(openers).toHaveLength(2);
    // A keyboard request opens below the image.
    await act(() => openers[1]!(null));
    const rect = anchor.getBoundingClientRect();
    expect(show).toHaveBeenCalledTimes(2);
    expect(show.mock.calls[1]![1]).toEqual({ x: rect.left, y: rect.bottom });

    await _fixture.cleanups.pop()!();
    expect(released).toHaveBeenLastCalledWith(openers[1]);
    expect(released).toHaveBeenCalledTimes(2);
  });

  it("reports a rejected byte action instead of reporting copy success", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const show = vi.fn<ScientImageContextMenuHandler>().mockResolvedValue("copy-image");
    const { image, controls } = await fixture(
      _fixture,
      [
        {
          id: "copy-image",
          label: "Copy image",
          run: async () => {
            throw new Error("Image host denied access");
          },
        },
      ],
      show,
    );
    await act(() =>
      image.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    expect(controls.textContent).toContain("Image host denied access");
    expect(controls.textContent).not.toContain("Copied");
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    cleanups: [] as Array<() => Promise<void>>,
    _ownedDOM: [] as Node[],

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
