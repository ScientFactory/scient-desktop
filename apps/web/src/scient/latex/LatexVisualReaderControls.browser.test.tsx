import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ComponentProps } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { DocumentReaderControls } from "../writing/DocumentReaderControls";

describe("shared PDF and Visual controls", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.host.remove();
    vi.unstubAllGlobals();
  }
  const controls = (props: Partial<ComponentProps<typeof DocumentReaderControls>> = {}) => (
    <DocumentReaderControls
      label="Document"
      ready
      page={1}
      pageCount={3}
      scale={1}
      sidebarOpen={false}
      searchOpen={false}
      onPage={vi.fn()}
      onZoom={vi.fn()}
      onActualSize={vi.fn()}
      onFitWidth={vi.fn()}
      onToggleSidebar={vi.fn()}
      onToggleSearch={vi.fn()}
      onShowSearch={vi.fn()}
      shortcutLabel={() => ""}
      focusDocument={vi.fn()}
      {...props}
    />
  );
  const render = async (
    _fixture: _Fixture,
    props: Partial<ComponentProps<typeof DocumentReaderControls>> = {},
  ) => await act(async () => await _fixture.root0.rerender(controls(props)));
  const click = async (_fixture: _Fixture, label: string) =>
    await act(() =>
      _fixture.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  const enterPage = async (_fixture: _Fixture, value: string) => {
    const field = _fixture.host.querySelector<HTMLInputElement>('input[aria-label="Page number"]')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() =>
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
  };
  it("shares PDF page navigation and validation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const onPage = vi.fn();
    await render(_fixture, { page: 2, onPage });
    await click(_fixture, "Previous page");
    expect(onPage).toHaveBeenLastCalledWith(1);
    await click(_fixture, "Next page");
    expect(onPage).toHaveBeenLastCalledWith(3);
    await enterPage(_fixture, " 3 ");
    expect(onPage).toHaveBeenLastCalledWith(3);
    onPage.mockClear();
    for (const invalid of ["0", "4", "1.5", "other"]) await enterPage(_fixture, invalid);
    expect(onPage).not.toHaveBeenCalled();
    await render(_fixture, { page: 1 });
    expect(
      _fixture.host.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]')!
        .disabled,
    ).toBe(true);
    await render(_fixture, { page: 3 });
    expect(
      _fixture.host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.disabled,
    ).toBe(true);
  });
  it("does not navigate again when a committed page display loses focus", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const onPage = vi.fn();
    await render(_fixture, { page: 4, pageCount: 8, onPage });
    const field = _fixture.host.querySelector<HTMLInputElement>('input[aria-label="Page number"]')!;
    await act(() => field.focus());
    await enterPage(_fixture, "5");
    expect(onPage).toHaveBeenCalledExactlyOnceWith(5);
    await render(_fixture, { page: 5, pageCount: 8, onPage });
    // The next sheet's leading margin can still report the preceding visible page.
    await render(_fixture, { page: 4, pageCount: 8, onPage });
    expect(field.value).toBe("4");
    await act(() => field.blur());
    expect(onPage).toHaveBeenCalledExactlyOnceWith(5);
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
