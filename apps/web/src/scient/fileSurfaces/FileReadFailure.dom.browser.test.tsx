import { render as _fixtureRender, type Screen, act } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import { FileReadFailure } from "./FileReadFailure";

describe("files panel read failure", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    vi.unstubAllGlobals();
  }

  const button = (_fixture: _Fixture, label: string) =>
    [..._fixture.container.querySelectorAll("button")].find((candidate) =>
      candidate.textContent?.includes(label),
    );

  it("offers no choices and no settings shortcut for a denied read", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(
      async () =>
        await _fixture.root0.rerender(
          <FileReadFailure
            failure="operation_failed"
            reason="permission_denied"
            message={null}
            retrying={false}
            onRetry={vi.fn()}
            path="/Users/me/private/notes.md"
            candidates={["reviews/notes.md"]}
            onOpenCandidate={vi.fn()}
          />,
        ),
    );
    expect(_fixture.container.textContent).toContain("Access denied");
    expect(button(_fixture, "reviews/notes.md")).toBeUndefined();
    expect(button(_fixture, "Privacy")).toBeUndefined();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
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
