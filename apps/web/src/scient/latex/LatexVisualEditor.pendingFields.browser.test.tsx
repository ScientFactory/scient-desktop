import "../../index.css";
import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";
import { waitForTestReceipt } from "../../../test/receipt";
import type { Editor } from "@tiptap/core";
import { useImperativeHandle, type Ref } from "react";

import { describe, expect, it, vi, type TestContext } from "vite-plus/test";

vi.mock("./LatexMathField", () => ({
  LatexMathField: ({ value, ref }: { value: string; ref: Ref<unknown> }) => {
    useImperativeHandle(ref, () => ({
      flush: () => true,
      focus: () => {},
      clearSelection: () => {},
    }));
    return <span>{value}</span>;
  },
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("./visualTyping", async (original) => {
  const actual = await original<typeof import("./visualTyping")>();
  return { ...actual, rebindVisualTypingContent: vi.fn(actual.rebindVisualTypingContent) };
});
import { indexedDbDocumentInputs } from "../markdownEditor/persistence/documentInputCheckpoint";
import { LatexVisualEditor, type LatexBackgroundCommit } from "./LatexVisualEditor";
import {
  createLatexVisualTestOwner,
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  type LatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft, readTypingDraft, rebindVisualTypingContent } from "./visualTyping";
import { readStoredRecovery } from "./visualRecovery";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const KEY = "pending-field-source-owner";
const SOURCE =
  "\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\begin{theorem}[Original title]\nBody.\n\\end{theorem}\n\\end{document}\n";

describe("pending fields across outside document changes", () => {
  const writes = vi.fn();
  const pending = vi.fn();
  const attemptedWrites = new Set<() => void>();
  /** Resolves when the editor next asks to write, whether the write is accepted or refused. */
  const nextWriteAttempt = (_fixture: _Fixture, context: TestContext) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    attemptedWrites.add(resolve);
    const dispose = () => {
      attemptedWrites.delete(resolve);
    };
    _fixture.cleanup.defer(dispose);
    return () => waitForTestReceipt(context.signal, promise, dispose);
  };

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.restoreFonts = stubLatexReadingFonts();
    writes.mockReset();
    pending.mockReset();
    localStorage.clear();
    _fixture.shown = SOURCE;
    _fixture.owner = createLatexVisualTestOwner(_fixture.shown);
    _fixture.revision = "r1";
    _fixture.finish = null;
    _fixture.acceptWrites = true;
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    clearVisualDraft(KEY);
    clearTypingDraft(KEY);
    _fixture.restoreFonts();
    vi.unstubAllGlobals();
  }
  const render = async (_fixture: _Fixture) => {
    await _fixture.root0.rerender(
      <LatexVisualEditor
        draftKey={KEY}
        fileRevision={_fixture.revision}
        source={_fixture.shown}
        sourceSnapshot={_fixture.owner.observe(_fixture.shown)}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onLocalDraftChange={pending}
        registerFinishEditing={(callback) => {
          _fixture.finish = callback;
        }}
        registerBackgroundCommit={(callback) => {
          _fixture.background = callback;
        }}
        onEdit={(request) => {
          writes(request.edit.source, request.edit);
          for (const resolve of attemptedWrites) resolve();
          attemptedWrites.clear();
          const outcome = _fixture.owner.edit(
            request,
            _fixture.acceptWrites && request.edit.source === _fixture.shown,
          );
          if (outcome.accepted) {
            _fixture.shown = outcome.snapshot.source;
          }
          return outcome;
        }}
      />,
    );
    await vi.waitFor(() => {
      const mounted = readMountedLatexVisualTestEditor(_fixture.container);
      expect(mounted).not.toBeNull();
      expect(mounted!.view.dom.dataset.latexLoading).not.toBe("true");
    });
    _fixture.clock ??= _fixture.stack.use(_fixtureFakeTimers());
  };
  const advance = async (ms: number) =>
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const editor = (_fixture: _Fixture) =>
    (_fixture.container.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
  const field = (_fixture: _Fixture) =>
    _fixture.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Scientific statement title"]',
    )!;
  async function mount(_fixture: _Fixture) {
    await render(_fixture);
    await vi.waitFor(() => expect(_fixture.container.querySelector(".ProseMirror")).not.toBeNull());
    let position = -1;
    editor(_fixture).state.doc.descendants((node, offset) => {
      if (node.type.name === "latexScientific") position = offset;
    });
    expect(position).toBeGreaterThanOrEqual(0);
    await act(() => editor(_fixture).commands.setNodeSelection(position));
    const title = _fixture.container.querySelector<HTMLElement>(".scient-latex-statement-title");
    expect(title).not.toBeNull();
    await act(() => title!.click());
    expect(field(_fixture)).not.toBeNull();
  }
  async function typeTitle(_fixture: _Fixture) {
    await act(() => {
      field(_fixture).focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field(_fixture),
        "Local unfinished title",
      );
      field(_fixture).dispatchEvent(new Event("input", { bubbles: true }));
      expect(pending).toHaveBeenLastCalledWith(true);
    });
    expect(writes).not.toHaveBeenCalled();
  }

  it.each(["save", "background"])("flushes only the changed cell during %s", async (mode) => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    fixture.shown = "\\begin{tabular}{ll}\nAlpha & Beta\\\\\nKeep & Last\\\\\n\\end{tabular}";
    await render(fixture);
    await vi.waitFor(() =>
      expect(fixture.container.querySelectorAll("[data-table-cell]")).toHaveLength(4),
    );
    const cells = fixture.container.querySelectorAll<HTMLElement & { editor: Editor }>(
      "[data-table-cell]",
    );
    const flushed: HTMLElement[] = [];
    cells.forEach((cell) =>
      cell.addEventListener("scient-latex-flush-field", () => flushed.push(cell)),
    );
    const edited = cells[1]!;
    const expected = fixture.shown.replace("Beta", "New Beta");
    await act(() => {
      const field = edited.editor;
      field.view.dispatch(field.state.tr.insertText("New ", 1));
      expect(fixture.background?.inspect()).toBe("unconverted");
      if (mode === "save") expect(fixture.finish?.()).toBe(true);
      else expect(fixture.background?.commit()).toBe("clean");
    });
    expect(fixture.shown).toBe(expected);
    await act(() => expect(fixture.finish?.()).toBe(true));
    expect(flushed).toEqual([edited]);
  });

  it("offers saved rich-cell drafts for review without installing them into a new projection", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.shown = "\\begin{tabular}{ll}\nAlpha & Text $x$\\\\\nKeep & Last\\\\\n\\end{tabular}";
    const tableNode = projectLatexVisualDocument(_fixture.shown).content.content![0]!;
    const draftKeys = [0, 1].map(
      (column) =>
        `${KEY}:${tableNode.attrs!.sourceId}:table:cell:${tableNode.attrs!.rowIds[0]}:${tableNode.attrs!.columnIds[column]}`,
    );
    for (const [column, key] of draftKeys.entries())
      localStorage.setItem(
        `scient.latex.field:${key}`,
        JSON.stringify({
          base: tableNode.attrs!.rows[0][column],
          text: `Restored ${column}`,
        }),
      );
    await render(_fixture);
    await vi.waitFor(() =>
      expect(_fixture.container.querySelector("[data-table-cell='0-0']")).not.toBeNull(),
    );
    const fields = [0, 1].map((column) =>
      _fixture.container.querySelector<HTMLElement>(`[data-table-cell="0-${column}"]`)!,
    );
    const inner = fields.map((element) => (element as HTMLElement & { editor: Editor }).editor);
    expect(inner.map((cell) => cell.state.doc.textContent)).toEqual(["Alpha", "Text "]);
    expect(readStoredRecovery(KEY)?.text).toMatch(/^Restored [01]$/u);
    expect(writes).not.toHaveBeenCalled();
    expect(draftKeys.map((key) => localStorage.getItem(`scient.latex.field:${key}`))).toEqual([
      null,
      null,
    ]);
    await act(() => expect(_fixture.finish?.()).toBe(true));
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(inner[1]!.getJSON().content![0]!.content).toContainEqual({
      type: "latexInlineMath",
      attrs: expect.objectContaining({ tex: "x" }),
    });
    await act(() => expect(_fixture.finish?.()).toBe(true));
  });

  it.each([
    ["changes the same title", SOURCE.replace("Original title", "Agent title")],
    [
      "removes the statement",
      SOURCE.replace(/\\begin\{theorem\}[\s\S]*\\end\{theorem\}/u, "Replacement paragraph."),
    ],
  ])(
    "retains the draft on its original source when an outside update %s",
    async (_name, outside) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await mount(_fixture);
      await typeTitle(_fixture);
      _fixture.shown = outside!;
      await render(_fixture);
      await advance(500);
      expect(_fixture.shown).toBe(outside);
      expect(writes.mock.calls.every(([expected]) => expected === SOURCE)).toBe(true);
      const typing = readTypingDraft(KEY);
      const recovery = readStoredRecovery(KEY);
      if (typing) {
        expect(typing.baseSource).toBe(SOURCE);
        expect(JSON.stringify(typing.content)).toContain("Local unfinished title");
      } else {
        expect(recovery?.text).toContain("Local unfinished title");
      }
    },
  );

  it("checkpoints superseded prose without rebinding it and publishes the latest text once", async (context) => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const source = "\\documentclass{article}\n\\begin{document}\nBody text.\n\\end{document}";
    fixture.shown = source;
    await render(fixture);
    const current = editor(fixture);
    await act(() => current.commands.setTextSelection(5));
    const gate = Promise.withResolvers<boolean>();
    const checkpoint = vi
      .spyOn(indexedDbDocumentInputs, "replace")
      .mockReturnValueOnce(gate.promise);
    fixture.cleanup.defer(() => {
      checkpoint.mockRestore();
      gate.resolve(false);
    });
    vi.mocked(rebindVisualTypingContent).mockClear();
    await act(() => current.commands.insertContent("x"));
    await advance(500);
    expect(checkpoint).toHaveBeenCalledTimes(1);
    expect(rebindVisualTypingContent).not.toHaveBeenCalled();
    await act(() => current.commands.insertContent("y"));
    gate.resolve(false);
    await advance(0);
    expect(JSON.stringify(readTypingDraft(KEY)?.content)).toContain("Bodyx text.");
    expect(rebindVisualTypingContent).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    const attempted = nextWriteAttempt(fixture, context);
    await advance(500);
    await attempted();
    expect(rebindVisualTypingContent).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(fixture.shown).toBe(source.replace("Body", "Bodyxy"));
    expect(current.state.selection.head).toBe(7);
  });

  it("paints ordinary typing before publication and retains it if publication is refused", async (context) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.shown = "\\documentclass{article}\n\\begin{document}\nBody text.\n\\end{document}";
    await render(_fixture);
    await act(() => editor(_fixture).commands.setTextSelection({ from: 2, to: 5 }));
    const source = _fixture.shown;
    _fixture.acceptWrites = false;
    const attempted = nextWriteAttempt(_fixture, context);
    await act(() => editor(_fixture).commands.insertContent("Unavailable"));
    expect(editor(_fixture).state.doc.textContent).toContain("Unavailable");
    expect(writes).not.toHaveBeenCalled();
    expect(_fixture.shown).toBe(source);
    await advance(500);
    // Publication follows the conversion worker's reply, which takes real time; wait for
    // the write itself, not a fixed second.
    await attempted();
    expect(writes).toHaveBeenCalledTimes(1);
    expect(_fixture.shown).toBe(source);
    expect(JSON.stringify(readTypingDraft(KEY)?.content)).toContain("Unavailable");
    expect(editor(_fixture).state.doc.textContent).toContain("Unavailable");
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  let shown: string;
  let finish: (() => boolean) | null;
  let acceptWrites: boolean;
  let owner: LatexVisualTestOwner;
  let revision: string;
  return {
    get shown() {
      return shown;
    },
    set shown(value: string) {
      shown = value;
    },
    get finish() {
      return finish;
    },
    set finish(value: (() => boolean) | null) {
      finish = value;
    },
    get acceptWrites() {
      return acceptWrites;
    },
    set acceptWrites(value: boolean) {
      acceptWrites = value;
    },
    get owner() {
      return owner;
    },
    set owner(value: LatexVisualTestOwner) {
      owner = value;
    },
    get revision() {
      return revision;
    },
    set revision(value: string) {
      revision = value;
    },

    restoreFonts: () => {},
    background: null as LatexBackgroundCommit | null,

    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    clock: undefined as Disposable | undefined,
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
