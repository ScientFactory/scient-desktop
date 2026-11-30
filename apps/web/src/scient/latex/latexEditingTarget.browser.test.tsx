import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  act,
  fakeTimers as _fixtureFakeTimers,
  render as _fixtureRender,
  type Screen,
} from "../../../test/render";

import {
  activateLatexEditingTarget,
  clearLatexEditingTarget,
  latexEditingTarget,
  useLatexEditingPresentation,
} from "./latexEditingTarget";
import { LatexInlineField } from "./LatexInlineField";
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
  const pending = new Set<string>();
  const reportDraft = (id: string, value: boolean) => {
    if (value) pending.add(id);
    else pending.delete(id);
  };
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());
    publish.mockReset();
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
          <LatexDraftContext value={{ reportDraft, undo: () => {} }}>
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

  it("acknowledges accepted local text and starts the next draft on that base", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await type(_fixture, "First");
    await tick();
    expect(publish).toHaveBeenCalledExactlyOnceWith("First");
    await render(_fixture, "First");
    expect(pending.size).toBe(0);
    await type(_fixture, "Second");
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem("scient.latex.field:field-a")!)).toEqual({
      base: "First",
      text: "Second",
    });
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

  it("stops reporting unfinished input once a grouped edit replaces the field's text", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await type(_fixture, "Unfinished");
    // A row cleared from another cell replaces this cell's text.
    await act(() => replaceLatexFieldDraft(field(_fixture), ""));
    expect(field(_fixture).value).toBe("");
    expect(pending.size).toBe(0);
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(localStorage.getItem("scient.latex.field:field-a")).toBeNull();
  });

  it("stops reporting a restored draft once a grouped edit replaces it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    localStorage.setItem("scient.latex.field:field-a", '{"base":"Original","text":"Restored"}');
    await render(_fixture);
    expect(field(_fixture).value).toBe("Restored");
    expect(pending.size).toBe(1);
    await act(() => replaceLatexFieldDraft(field(_fixture), ""));
    expect(pending.size).toBe(0);
  });

  it("edits fields that do not have a recovery key", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(
      async () =>
        await _fixture.root0.rerender(<LatexTextField value="Original" onValueChange={publish} />),
    );
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field(_fixture),
        "Updated",
      );
      field(_fixture).dispatchEvent(new Event("input", { bubbles: true }));
    });
    await tick();
    expect(publish).toHaveBeenCalledExactlyOnceWith("Updated");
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

describe("LaTeX editing targets", () => {
  it("native typing leaves unchanged controls alone while selection, formatting and editability remain live", async () => {
    await using _fixture = _createFixture();

    const host = document.createElement("div");
    const paper = document.createElement("div");
    paper.dataset.presentationPaper = "";
    document.body.append(host, paper);
    const editor = new Editor({
      element: paper,
      extensions: [StarterKit],
      content: "<p>Original text.</p>",
    });
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    let renders = 0;
    function Toolbar() {
      const state = useLatexEditingPresentation(editor);
      useLayoutEffect(() => {
        renders += 1;
      });
      return (
        <>
          <output data-presentation="">
            {JSON.stringify(state, (key, value) => (key === "editor" ? undefined : value))}
          </output>
          <button type="button" onClick={() => latexEditingTarget(editor).commands.toggleBold()}>
            Toggle live bold
          </button>
        </>
      );
    }
    const presentation = () => JSON.parse(host.querySelector("output")!.textContent!);
    try {
      await root.rerender(<Toolbar />);
      await expect
        .poll(() => host.querySelector("output")?.textContent)
        .toContain('"formattingAvailable":true');
      editor.commands.focus("end");
      await userEvent.click(page.elementLocator(editor.view.dom));
      editor.commands.focus("end");
      const beforeTyping = renders;
      await userEvent.keyboard(" Smooth typing");
      expect(editor.state.doc.textContent).toBe("Original text. Smooth typing");
      expect(presentation().selectedWords).toBeNull();
      expect(renders).toBe(beforeTyping);
      editor.commands.setTextSelection({ from: 1, to: 14 });
      await expect.poll(() => presentation().selectedWords).toBe(2);
      await userEvent.click(page.getByRole("button", { name: "Toggle live bold" }));
      await expect.poll(() => presentation().bold).toBe(true);
      expect(
        editor.state.doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name),
      ).toContain("bold");
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      await expect.poll(() => presentation().selectedWords).toBeNull();
      editor.commands.toggleItalic();
      await expect.poll(() => presentation().italic).toBe(true);
      editor.commands.toggleCode();
      await expect.poll(() => presentation().code).toBe(true);
      const stateBeforeEditability = editor.state;
      editor.setEditable(false);
      expect(editor.state).toBe(stateBeforeEditability);
      await expect.poll(() => presentation().formattingAvailable).toBe(false);
      editor.setEditable(true);
      await expect.poll(() => presentation().formattingAvailable).toBe(true);
    } finally {
      await root.unmount();
      editor.destroy();
      host.remove();
      paper.remove();
    }
  });

  it("presentation follows inline ownership and commands without waiting for a transaction", async () => {
    await using _fixture = _createFixture();

    const host = document.createElement("div");
    const paper = document.createElement("div");
    const fieldPaper = document.createElement("div");
    document.body.append(host, paper, fieldPaper);
    const owner = new Editor({
      element: paper,
      extensions: [StarterKit],
      content: "<p>Body text.</p>",
    });
    const field = new Editor({
      element: fieldPaper,
      extensions: [StarterKit],
      content: "<p><em>Caption text.</em></p>",
    });
    field.commands.setTextSelection({ from: 1, to: 8 });
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    let renderedEditor: Editor | null = null;
    function Toolbar({ editor }: { editor: Editor | null }) {
      const state = useLatexEditingPresentation(editor);
      useLayoutEffect(() => {
        renderedEditor = state.editor;
      });
      return (
        <output>{`${state.italic}|${state.selectedWords}|${state.formattingAvailable}`}</output>
      );
    }
    try {
      await root.rerender(<Toolbar editor={null} />);
      await expect.poll(() => host.textContent).toBe("false|null|false");
      await root.rerender(<Toolbar editor={owner} />);
      await expect.poll(() => renderedEditor).toBe(owner);
      field.commands.focus();
      activateLatexEditingTarget(owner, field);
      await expect.poll(() => renderedEditor).toBe(field);
      expect(host.textContent).toBe("true|1|true");
      latexEditingTarget(owner).commands.insertContent("Updated");
      expect(field.state.doc.textContent).toBe("Updated text.");
      expect(owner.state.doc.textContent).toBe("Body text.");
      clearLatexEditingTarget(owner, field);
      await expect.poll(() => renderedEditor).toBe(owner);
      expect(host.textContent).toBe("false|null|true");
    } finally {
      await root.unmount();
      clearLatexEditingTarget(owner);
      field.destroy();
      owner.destroy();
      host.remove();
      paper.remove();
      fieldPaper.remove();
    }
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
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
});
