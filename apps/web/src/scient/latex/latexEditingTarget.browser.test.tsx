import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  act,
  fakeTimers as _fixtureFakeTimers,
  render as _fixtureRender,
  type Screen,
} from "../../../test/render";

import { LatexInlineField } from "./LatexInlineField";
import { batch, press } from "./latexCdpInput.testkit";
import { LatexDraftContext, LatexTextField, replaceLatexFieldDraft } from "./LatexTextField";

describe("rich-cell pending input", () => {
  const publish = vi.fn(() => false);
  const pending = new Set<string>();
  const reportDraft = (id: string, value: boolean) => {
    if (value) pending.add(id);
    else pending.delete(id);
  };
  async function _setupFixture0(_fixture: _Fixture) {
    localStorage.clear();
    publish.mockClear();
    pending.clear();
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
    _fixture.owner = new Editor({ extensions: [StarterKit], content: "<p>Owner</p>" });
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.owner.destroy();
    _fixture.host.remove();
    vi.unstubAllGlobals();
  }
  const render = async (_fixture: _Fixture, source = "Original") =>
    await act(
      async () =>
        await _fixture.root0.rerender(
          <LatexDraftContext value={{ reportDraft, undo: () => {} }}>
            <LatexInlineField
              owner={_fixture.owner}
              source={source}
              draftKey="synthetic-inline-cell"
              label="Cell"
              cell="0-0"
              width="content"
              disabled={false}
              extensions={[]}
              onFocus={() => {}}
              onChange={publish}
              onTab={() => {}}
              onExit={() => {}}
            />
          </LatexDraftContext>,
        ),
    );

  it.each(["restored"])(
    "retires %s input and its journal on an accepted grouped replacement",
    async (kind) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      if (kind === "restored")
        localStorage.setItem(
          "scient.latex.field:synthetic-inline-cell",
          JSON.stringify({
            base: "Original",
            text: "Unfinished",
          }),
        );
      await render(_fixture);
      const field = _fixture.host.querySelector<HTMLElement>("[data-table-cell]")!;
      const inner = (field as HTMLElement & { editor: Editor }).editor;
      expect(inner.state.doc.textContent).toBe("Unfinished");
      expect(pending.size).toBe(1);
      expect(localStorage.getItem("scient.latex.field:synthetic-inline-cell")).not.toBeNull();
      publish.mockClear();
      await act(() => {
        replaceLatexFieldDraft(field, "");
        expect(pending.size).toBe(0);
        expect(inner.state.doc.textContent).toBe("");
      });
      await render(_fixture, "");
      expect(publish).not.toHaveBeenCalled();
      expect(localStorage.getItem("scient.latex.field:synthetic-inline-cell")).toBeNull();
      // Subsequent document Undo/source updates can replace the field again.
      await render(_fixture);
      expect(inner.state.doc.textContent).toBe("Original");
      expect(pending.size).toBe(0);
    },
  );

  it("paints typing before publication and retains a refused cell draft", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    const element = _fixture.host.querySelector<HTMLElement>("[data-table-cell]")!;
    const field = (element as HTMLElement & { editor: Editor }).editor;
    await act(() => field.commands.setTextSelection({ from: 2, to: 5 }));
    await act(() => field.commands.insertContent("Unavailable"));
    expect(field.state.doc.textContent).toContain("Unavailable");
    expect(publish).not.toHaveBeenCalled();
    await act(() => element.dispatchEvent(new Event("scient-latex-flush-field")));
    expect(publish).toHaveBeenCalled();
    expect(field.state.doc.textContent).toContain("Unavailable");
    expect(pending.size).toBe(1);
    expect(localStorage.getItem("scient.latex.field:synthetic-inline-cell")).toContain(
      "Unavailable",
    );
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement,
      owner: undefined! as Editor,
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
});

describe("pending LaTeX field ownership", () => {
  const publish = vi.fn();
  const undo = vi.fn();
  const pending = new Set<string>();
  const reportDraft = (id: string, value: boolean) => {
    if (value) pending.add(id);
    else pending.delete(id);
  };
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());
    publish.mockReset();
    undo.mockReset();
    pending.clear();
    localStorage.clear();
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
    vi.unstubAllGlobals();
  }
  const render = async (
    _fixture: _Fixture,
    value = "Original",
    key = "field-a",
    commitOn: "idle" | "blur" = "idle",
  ) =>
    await act(
      async () =>
        await _fixture.root0.rerender(
          <LatexDraftContext value={{ reportDraft, undo }}>
            <LatexTextField
              value={value}
              draftKey={key}
              onValueChange={publish}
              commitOn={commitOn}
            />
          </LatexDraftContext>,
        ),
    );
  const field = (_fixture: _Fixture) => _fixture.host.querySelector("textarea")!;
  const type = async (_fixture: _Fixture, value: string, isPending = true) =>
    await act(() => {
      field(_fixture).focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field(_fixture),
        value,
      );
      field(_fixture).dispatchEvent(new Event("input", { bubbles: true }));
      expect(pending.size).toBe(isPending ? 1 : 0);
    });
  const tick = async () => await act(() => vi.advanceTimersByTime(300));

  it.each([
    ["text replaced from outside and put back", "Replaced", "field-a", "field-a"],
    ["another field of the same text", "Original", "field-b", "field-b"],
  ])("sends Redo to the document once the field shows %s", async (_case, value, key, last) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await render(_fixture, "Original", "field-a", "blur");
    const redo = () =>
      act(() => {
        field(_fixture).dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "z",
            code: "KeyZ",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    await act(() => {
      field(_fixture).focus();
      document.execCommand("insertText", false, "More");
    });
    await act(() => batch(press("F13", "F13", 124, { commands: ["undo"] })));
    expect(field(_fixture).value).toBe("Original");
    // The browser can redo it.
    await redo();
    expect(undo).not.toHaveBeenCalled();
    await render(_fixture, value, key, "blur");
    await render(_fixture, "Original", last, "blur");
    await redo();
    expect(undo).toHaveBeenLastCalledWith(true);
  });

  it("holds explicit field edits until Enter or blur and clears the acknowledged draft", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture, "Original", "field-a", "blur");
    await type(_fixture, "Renamed");
    await tick();
    expect(publish).not.toHaveBeenCalled();
    await act(() =>
      field(_fixture).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
    expect(publish).toHaveBeenLastCalledWith("Renamed", expect.any(String));
    await render(_fixture, "Renamed", "field-a", "blur");
    expect(pending.size).toBe(0);
    await type(_fixture, "Another");
    await act(() => field(_fixture).blur());
    expect(publish).toHaveBeenLastCalledWith("Another", expect.any(String));
  });

  it("keeps the original base when an outside value arrives before publication", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await type(_fixture, "Unfinished");
    await render(_fixture, "External");
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(field(_fixture).value).toBe("Unfinished");
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem("scient.latex.field:field-a")!)).toEqual({
      base: "Original",
      text: "Unfinished",
    });
  });

  it("never sends an old field draft to a replacement owner", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await type(_fixture, "Unfinished");
    await render(_fixture, "Original", "field-b");
    await tick();
    await act(() => field(_fixture).blur());
    expect(publish).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    expect(localStorage.getItem("scient.latex.field:field-b")).toBeNull();
    expect(JSON.parse(localStorage.getItem("scient.latex.field:field-a")!)).toEqual({
      base: "Original",
      text: "Unfinished",
    });
  });

  it("reports composition synchronously and does not publish unfinished IME on blur", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await act(() => {
      field(_fixture).focus();
      field(_fixture).dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      expect(pending.size).toBe(1);
    });
    await type(_fixture, "שלום");
    await act(() => field(_fixture).blur());
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(pending.size).toBe(1);
    await act(() =>
      field(_fixture).dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
    );
    await tick();
    expect(publish).toHaveBeenCalledExactlyOnceWith("שלום");
  });

  it("retires a canceled draft without publishing it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await type(_fixture, "Unfinished");
    window.dispatchEvent(new Event("pagehide"));
    await type(_fixture, "Original", false);
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(localStorage.getItem("scient.latex.field:field-a")).toBeNull();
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
});
