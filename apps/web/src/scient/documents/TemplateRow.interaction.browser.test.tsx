import "../../index.css";
import { page, userEvent } from "vitest/browser";
import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import { TemplateRow } from "./TemplateRow";
import { templatePicture } from "./templatePreviews";

describe("template preview interaction", () => {
  const choose = vi.fn();
  async function _setupFixture0(_fixture: _Fixture) {
    const previousViewport = { width: innerWidth, height: innerHeight };
    _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
    await page.viewport(640, 900);
    choose.mockReset();
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  const namedButton = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
      (button) => button.getAttribute("aria-label") === name || button.textContent === name,
    )!;
  const hoverPreview = async (name: string) => {
    using _clock = _fixtureFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await userEvent.hover(namedButton(name));
    await act(() => vi.advanceTimersByTimeAsync(180));
  };

  it("expands a personal template as the same sanitized read-only page", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const picture = templatePicture(
      null,
      '<div data-page-width="816" data-page-height="1056"><p onclick="run()" contenteditable="true">My template</p><button>Captured control</button></div>',
    );
    await act(
      async () =>
        await _fixture.root0.rerender(
          <TemplateRow
            templates={[{ id: "mine", name: "Mine", own: true, picture }]}
            selected="mine"
            defaultTemplate="mine"
            onSelect={choose}
            onSetDefault={vi.fn()}
            onEdit={vi.fn()}
            onNewTemplate={vi.fn()}
            strip={{}}
          />,
        ),
    );
    await hoverPreview("Mine");
    const expand = namedButton("Expand Mine preview");
    expect(expand.querySelector("button")).toBeNull();
    expect(expand.parentElement?.querySelector("[inert] button")).not.toBeNull();
    await act(() => expand.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("My template");
    expect(dialog.querySelector("[inert] p")?.getAttribute("onclick")).toBeNull();
    expect(dialog.querySelector("[contenteditable]")).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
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
