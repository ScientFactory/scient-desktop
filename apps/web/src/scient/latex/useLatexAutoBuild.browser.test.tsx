import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import { useLatexAutoBuild } from "./useLatexAutoBuild";
import { LATEX_AUTO_COMPILE_DELAY_MS } from "./latexCompilation";

describe("PDF-visible automatic builds", () => {
  const requestBuild = vi.fn();

  function Harness({ _fixture }: { _fixture: _Fixture }) {
    useLatexAutoBuild(_fixture.input);
    return null;
  }
  const render = async (_fixture: _Fixture) => {
    await act(async () => await _fixture.root0.rerender(<Harness _fixture={_fixture} />));
  };
  const tick = async (ms: number) => {
    await act(async () => vi.advanceTimersByTime(ms));
  };
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());
    vi.setSystemTime(10_000);
    requestBuild.mockReset();
    _fixture.input = {
      visible: true,
      needsBuild: true,
      blocked: false,
      busy: false,
      toolchainReady: true,
      sourceKey: "r1",
      requestBuild,
    };
    _fixture.container = document.createElement("div");
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  it("keeps the opening request through an edit undone before the header paints", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    let pending = false;
    fixture.input.inputPending = () => pending;
    await render(fixture);
    pending = true;
    await tick(0);
    expect(requestBuild).not.toHaveBeenCalled();
    pending = false;
    await tick(LATEX_AUTO_COMPILE_DELAY_MS * 2);
    expect(requestBuild).toHaveBeenCalledTimes(1);
  });
  it("builds a stale PDF immediately on open and re-entry", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await tick(0);
    expect(requestBuild).toHaveBeenCalledTimes(1);
    _fixture.input = { ..._fixture.input, visible: false };
    await render(_fixture);
    _fixture.input = { ..._fixture.input, visible: true };
    await render(_fixture);
    await tick(0);
    expect(requestBuild).toHaveBeenCalledTimes(2);
  });
  it("does not loop on a failed source; retries after an included source changes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.input = { ..._fixture.input, mode: "auto" };
    await render(_fixture);
    await tick(LATEX_AUTO_COMPILE_DELAY_MS);
    _fixture.input = { ..._fixture.input, busy: true };
    await render(_fixture);
    _fixture.input = { ..._fixture.input, busy: false };
    await render(_fixture);
    await tick(60_000);
    expect(requestBuild).toHaveBeenCalledTimes(1);
    _fixture.input = { ..._fixture.input, sourceKey: "included-file-new-revision" };
    await render(_fixture);
    await tick(LATEX_AUTO_COMPILE_DELAY_MS);
    expect(requestBuild).toHaveBeenCalledTimes(2);
  });
  it("cancels a pending automatic build when switched to Manual", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.input = { ..._fixture.input, mode: "auto" };
    await render(_fixture);
    await tick(1_000);
    _fixture.input = { ..._fixture.input, mode: "manual" };
    await render(_fixture);
    await tick(60_000);
    _fixture.input = { ..._fixture.input, visible: false };
    await render(_fixture);
    _fixture.input = { ..._fixture.input, visible: true };
    await render(_fixture);
    await tick(60_000);
    expect(requestBuild).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    input: undefined! as Parameters<typeof useLatexAutoBuild>[0],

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
