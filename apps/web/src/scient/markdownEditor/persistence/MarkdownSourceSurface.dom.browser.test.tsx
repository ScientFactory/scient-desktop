import { render as _fixtureRender, type Screen, act, stubGlobal } from "../../../../test/render";
import "../../../index.css";

import { queueRender } from "@pierre/diffs";
import { EditStateManager, type Editor } from "@pierre/diffs/edit";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vitest/browser";

type ObservedEditor = Pick<
  Editor<"file", unknown, undefined>,
  | "applyEdits"
  | "getText"
  | "getFile"
  | "canUndo"
  | "undo"
  | "redo"
  | "setSelections"
  | "prepareExternalEdits"
  | "isComposing"
>;
const mocks = vi.hoisted(() => ({
  editors: [] as ObservedEditor[],
  addReviewComment: vi.fn(),
  removeReviewComment: vi.fn(),
  attached: vi.fn(),
  lateChanges: [] as Array<(source: string) => void>,
}));

vi.mock("@pierre/diffs/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pierre/diffs/react")>();
  const { useRef } = await import("react");
  return {
    ...actual,
    File: function <LAnnotation, Caret>(
      props: React.ComponentProps<typeof actual.File<LAnnotation, Caret>>,
    ) {
      const attachedEditor = useRef<
        import("@pierre/diffs/edit").Editor<"file", LAnnotation, Caret> | undefined
      >(undefined);
      mocks.lateChanges.push((source) => {
        const editor = attachedEditor.current;
        if (editor === undefined)
          throw new Error("The native file must attach before reporting a change.");
        props.onEditChange?.({
          changes: [],
          file: { name: "source.md", contents: source },
          editor,
        });
      });
      return (
        <actual.File
          {...props}
          editorOptions={{
            ...props.editorOptions,
            onAttach: (editor, instance) => {
              attachedEditor.current = editor;
              props.editorOptions?.onAttach?.(editor, instance);
              mocks.editors.push(editor as unknown as ObservedEditor);
              mocks.attached(editor);
            },
          }}
        />
      );
    },
  };
});

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";
import {
  documentReconcileStrategy,
  MarkdownPersistenceRegistry,
} from "./markdownPersistenceRegistry";
import { createTestCheckpointStore } from "./markdownDraftCheckpointTestkit";
import { RenderedAlone } from "../host/renderedAlone.testkit";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { ScientMarkdownPersistenceNotice } from "../ui/ScientMarkdownPersistenceNotice";

/** One edit in the mounted rich view, replacing `from`–`to`. */
function typeInRich(rich: ScientMarkdownEditorView, text: string, from: number, to = from): void {
  const view = rich.view!;
  view.dispatch(view.state.tr.insertText(text, from, to));
}

describe("Markdown source persistence integration", () => {
  it("blocks an independently open Source editor while rich input is pending and provides a return action", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const source = "# Result [@smith]\n\nTail\n";
    const write = vi.fn(async () => ({ revision: "r1" }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source, revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const richLease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: source,
      revision: "r0",
      byteLength: source.length,
      truncated: false,
    })!;
    const sourceLease = registry.acquire(target, null)!;
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const returnToRich = vi.fn();
    let attached!: () => void;
    const receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <>
            <RenderedAlone persistence={richLease} ariaLabel="Rich" />
            <ScientMarkdownPersistenceNotice
              persistence={sourceLease}
              onReturnToRich={returnToRich}
            />
            <MarkdownSourceSurface
              persistence={sourceLease}
              {...target}
              composerDraftTarget={threadRef}
              resolvedTheme="light"
              revealRequestId={0}
              wordWrap={false}
              onPostRender={() => {}}
            />
          </>,
        ),
    );
    await receipt;
    await act(() => {});
    const rich = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    )!;
    let position = -1;
    rich.view!.state.doc.descendants((node, from) => {
      if (node.type.name === "citation") position = from;
    });
    await act(async () =>
      rich.view!.dispatch(
        rich.view!.state.tr.setNodeAttribute(position, "source", "@smith\n@jones"),
      ),
    );
    const shadow = _fixture.container.querySelector("diffs-container")!.shadowRoot!;
    expect(shadow.querySelector('[data-content][contenteditable="true"]')).toBeNull();
    expect(_fixture.container.textContent).toContain("Finish your edit in Rich");
    const button = [..._fixture.container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Return to Rich",
    )!;
    await act(async () => button.click());
    expect(returnToRich).toHaveBeenCalledOnce();
    await act(async () => mocks.lateChanges.at(-1)!("Unsafe source replacement"));
    expect(sourceLease.getSnapshot().draftSource).toBe(source);
    expect(write).not.toHaveBeenCalled();
    await act(async () => rich.executeKeyboardCommand("markdown.undo"));
    expect(sourceLease.getPendingInput()).toBeNull();
    expect(_fixture.container.textContent).not.toContain("Finish your edit in Rich");
    richLease.release();
    sourceLease.release();
  });
  it.each([
    { kind: "append", clean: false },
    { kind: "replace", clean: true },
  ] as const)(
    "rebases actual source undo across an external $kind (already saved: $clean)",
    async ({ kind, clean }) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const base = "First paragraph.\n\nSecond paragraph.\n";
      let disk = { source: base, revision: "r0" };
      const registry = new MarkdownPersistenceRegistry({
        checkpointStore: createTestCheckpointStore(),
        createTransport: () => ({
          write: async (intent) => {
            if (intent.expectedRevision !== disk.revision) throw "conflict";
            disk = { source: intent.source, revision: disk.revision + "!" };
            return { revision: disk.revision };
          },
          read: async () => disk,
          classifyFailure: () => "conflict",
          subscribe: () => () => {},
          project: () => {},
        }),
      });
      const lease = registry.acquire(target, {
        relativePath: target.relativePath,
        contents: base,
        revision: "r0",
        byteLength: base.length,
        truncated: false,
      })!;
      let attached!: () => void;
      const receipt = new Promise<void>((resolve) => {
        attached = resolve;
      });
      mocks.attached.mockImplementation(() => attached());
      await act(
        async () =>
          await _fixture.root0.rerender(
            <MarkdownSourceSurface
              persistence={lease}
              {...target}
              composerDraftTarget={threadRef}
              resolvedTheme="light"
              revealRequestId={0}
              wordWrap={false}
              onPostRender={() => {}}
            />,
          ),
      );
      await receipt;
      await act(() => {});
      const editor = mocks.editors.at(-1)!;
      await act(async () => {
        const shadow = _fixture.container.querySelector("diffs-container")!.shadowRoot!;
        const content = shadow.querySelector<HTMLElement>("[contenteditable=true]")!;
        const text = document
          .createTreeWalker(content.querySelector('[data-line="1"]')!, NodeFilter.SHOW_TEXT)
          .nextNode()!;
        const range = document.createRange();
        range.setStart(text, 0);
        range.collapse(true);
        // Chromium supplies this native range before the asynchronous
        // selectionchange has initialized Pierre's internal selection.
        vi.spyOn(document, "getSelection").mockReturnValue({
          getComposedRanges: () => [range],
        } as unknown as Selection);
        editor.setSelections([]);
        content.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "insertText",
            data: "My ",
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        vi.mocked(document.getSelection).mockRestore();
      });
      expect(editor.getText()).toBe("My " + base);
      // Keep a redo branch open while the external update arrives.
      await act(async () => {
        editor.applyEdits([
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: "Extra ",
          },
        ]);
        editor.undo();
      });
      expect(editor.getText()).toBe("My " + base);
      const remote = (source: string) =>
        kind === "append"
          ? source + "\nAgent appendix\n"
          : source.replace("Second", "Agent second");
      if (clean)
        await act(async () => {
          await lease.flushNow();
        });
      disk = { source: remote(clean ? "My " + base : base), revision: "external" };
      await act(async () => {
        lease.noteFreshnessHint("changed");
        expect(await lease.flushNow()).toBe(true);
      });
      expect(editor.getText()).toBe(remote("My " + base));
      expect(mocks.editors.at(-1)).toBe(editor);
      expect(lease.getSnapshot().conflict).toBeNull();
      await act(async () => editor.redo());
      expect(editor.getText()).toBe(remote("Extra My " + base));
      await act(async () => editor.undo());
      expect(editor.getText()).toBe(remote("My " + base));
      await act(async () => editor.undo());
      expect(editor.getText()).toBe(remote(base));
      await act(async () => {
        expect(await lease.flushNow()).toBe(true);
      });
      expect(disk.source).toBe(remote(base));
      await act(async () => editor.redo());
      expect(editor.getText()).toBe(remote("My " + base));
      await act(async () => {
        await lease.flushNow();
      });
      lease.release();
    },
  );

  const environmentId = EnvironmentId.make("source-synthetic");
  const target = { environmentId, cwd: "/synthetic-source", relativePath: "source.md" };
  const threadRef = { environmentId, threadId: ThreadId.make("synthetic-thread") };
  async function _setupFixture0(_fixture: _Fixture) {
    EditStateManager.clearAll();

    _fixture.container = document.createElement("div");
    Object.assign(_fixture.container.style, {
      width: "800px",
      height: "600px",
      display: "flex",
      flexDirection: "column",
    });
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
    mocks.editors.length = 0;
    mocks.lateChanges.length = 0;
    mocks.attached.mockReset();
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    mocks.editors.length = 0;
    mocks.lateChanges.length = 0;
    mocks.attached.mockReset();
    EditStateManager.clearAll();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }

  it("preserves the real source editor and undo timeline when save metadata changes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const write = vi.fn(async (intent: { source: string }) => ({
      revision: `revision:${intent.source}`,
    }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source: "A", revision: "rA" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: "A",
      revision: "rA",
      byteLength: 1,
      truncated: false,
    })!;
    let rendered!: () => void;
    const receipt = new Promise<void>((resolve) => {
      rendered = resolve;
    });
    mocks.attached.mockImplementation(() => rendered());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={threadRef}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />,
        ),
    );
    await receipt;
    await act(() => {});
    expect(mocks.editors.length).toBeGreaterThan(0);
    const editor = mocks.editors.at(-1)!;
    expect(editor.getText()).toBe("A");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    expect(lease.getSnapshot().draftSource).toBe("AB");
    await act(async () => {
      await lease.flushNow();
    });
    expect(mocks.editors.at(-1)).toBe(editor);
    expect(editor.canUndo).toBe(true);
    await act(async () => editor.undo());
    expect(lease.getSnapshot().draftSource).toBe("A");
    await act(async () => {
      await lease.flushNow();
    });
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "A", expectedRevision: "revision:AB" }),
    );
    lease.release();
  });

  async function attachNativeHistoryFixture(_fixture: _Fixture, source: string) {
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write: async (intent) => ({ revision: `revision:${intent.source}` }),
        read: async () => ({ source, revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: source,
      revision: "r0",
      byteLength: new TextEncoder().encode(source).byteLength,
      truncated: false,
    })!;
    let attached!: () => void;
    const receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={threadRef}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />,
        ),
    );
    await receipt;
    await act(() => {});
    return { lease, editor: mocks.editors.at(-1)! };
  }

  it.each([{ boundary: "before", offset: 1, source: "ACB" }])(
    "keeps native local insertion order with an external insertion $boundary its boundary",
    async ({ offset, source }) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const { lease, editor } = await attachNativeHistoryFixture(_fixture, "A");
      await act(async () =>
        editor.applyEdits([
          {
            range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
            newText: "B",
          },
        ]),
      );
      const prepared = editor.prepareExternalEdits("AB", [
        { start: offset, end: offset, text: "C" },
      ]);
      expect(prepared).not.toBeNull();
      await act(async () => prepared!());
      expect(editor.getText()).toBe(source);
      await act(async () => editor.undo());
      expect(editor.getText()).toBe("AC");
      expect(lease.getSnapshot().draftSource).toBe("AC");
      await act(async () => editor.redo());
      expect(editor.getText()).toBe(source);
      expect(lease.getSnapshot().draftSource).toBe(source);
      lease.release();
    },
  );

  it("keeps reciprocal offsets across multiple native local and external edits", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { lease, editor } = await attachNativeHistoryFixture(_fixture, "AD");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
        {
          range: { start: { line: 0, character: 2 }, end: { line: 0, character: 2 } },
          newText: "E",
        },
      ]),
    );
    expect(editor.getText()).toBe("ABDE");
    const prepared = editor.prepareExternalEdits("ABDE", [
      { start: 0, end: 0, text: "Z" },
      { start: 4, end: 4, text: "Y" },
    ]);
    expect(prepared).not.toBeNull();
    await act(async () => prepared!());
    expect(editor.getText()).toBe("ZABDEY");
    await act(async () => editor.undo());
    expect(editor.getText()).toBe("ZADY");
    expect(lease.getSnapshot().draftSource).toBe("ZADY");
    await act(async () => editor.redo());
    expect(editor.getText()).toBe("ZABDEY");
    expect(lease.getSnapshot().draftSource).toBe("ZABDEY");
    lease.release();
  });

  it("declines intersecting native history atomically without mutating source or undo", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { lease, editor } = await attachNativeHistoryFixture(_fixture, "A");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    const snapshot = lease.getSnapshot();
    expect(editor.prepareExternalEdits("AB", [{ start: 1, end: 2, text: "C" }])).toBeNull();
    expect(editor.getText()).toBe("AB");
    expect(lease.getSnapshot()).toBe(snapshot);
    expect(editor.canUndo).toBe(true);
    await act(async () => editor.undo());
    expect(editor.getText()).toBe("A");
    await act(async () => editor.redo());
    expect(editor.getText()).toBe("AB");
    lease.release();
  });

  it("refuses native external preparation and a captured commit while composing", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { lease, editor } = await attachNativeHistoryFixture(_fixture, "A");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    const edit = [{ start: 2, end: 2, text: "C" }];
    const prepared = editor.prepareExternalEdits("AB", edit);
    expect(prepared).not.toBeNull();
    const snapshot = lease.getSnapshot();
    const content = _fixture.container
      .querySelector("diffs-container")!
      .shadowRoot!.querySelector<HTMLElement>('[data-content][contenteditable="true"]')!;
    await act(async () => {
      content.dispatchEvent(
        new CompositionEvent("compositionstart", {
          bubbles: true,
          composed: true,
          data: "",
        }),
      );
    });
    expect(editor.isComposing).toBe(true);
    expect(editor.prepareExternalEdits("AB", edit)).toBeNull();
    expect(() => prepared!()).toThrow("External editor update became stale");
    expect(editor.getText()).toBe("AB");
    expect(lease.getSnapshot()).toBe(snapshot);
    await act(async () => {
      content.dispatchEvent(
        new CompositionEvent("compositionend", {
          bubbles: true,
          composed: true,
          data: "",
        }),
      );
    });
    expect(editor.isComposing).toBe(false);
    const resumed = editor.prepareExternalEdits("AB", edit);
    expect(resumed).not.toBeNull();
    await act(async () => resumed!());
    await act(async () => editor.undo());
    expect(editor.getText()).toBe("AC");
    await act(async () => editor.redo());
    expect(editor.getText()).toBe("ABC");
    lease.release();
  });

  it("refuses a prepared native commit after a newer local edit without disturbing its history", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { lease, editor } = await attachNativeHistoryFixture(_fixture, "A");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    const prepared = editor.prepareExternalEdits("AB", [{ start: 2, end: 2, text: "C" }]);
    expect(prepared).not.toBeNull();
    // A nonadjacent insertion starts a distinct native history group. Appending
    // X beside B would intentionally coalesce both typed insertions into one.
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
          newText: "X",
        },
      ]),
    );
    const snapshot = lease.getSnapshot();
    const document = EditStateManager.get(
      "file",
      // A document session's source state belongs to the document.
      `scient-document:${lease.documentId}`,
    )!.document;
    const history = structuredClone(document.history);
    expect(history.undoStack).toHaveLength(2);
    expect(() => prepared!()).toThrow("External editor update became stale");
    expect(editor.getText()).toBe("XAB");
    expect(lease.getSnapshot()).toBe(snapshot);
    expect(document.history).toEqual(history);
    await act(async () => editor.undo());
    expect(editor.getText()).toBe("AB");
    await act(async () => editor.redo());
    expect(editor.getText()).toBe("XAB");
    lease.release();
  });

  it("pauses a native restoration if the authoritative lease advances during preparation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const { lease, editor } = await attachNativeHistoryFixture(_fixture, "A");
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    await act(
      async () =>
        await _fixture.root0.rerender(
          <RenderedAlone persistence={lease} ariaLabel="Rich lease currentness" />,
        ),
    );
    const rich = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    )!;
    await act(async () => typeInRich(rich, "C", 3));
    const { Editor } = await import("@pierre/diffs/edit");
    const nativePrepare = Editor.prototype.prepareExternalEdits;
    let preparedReceipt = false;
    let advancedLease = false;
    vi.spyOn(Editor.prototype, "prepareExternalEdits").mockImplementation(function (
      this: InstanceType<typeof Editor>,
      source,
      edits,
    ) {
      const prepared = nativePrepare.call(this, source, edits);
      if (source === "AB") {
        preparedReceipt = prepared !== null;
        advancedLease = lease.change("ABCX", lease.getSnapshot().editVersion);
      }
      return prepared;
    });
    let attached!: () => void;
    const receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={threadRef}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />,
        ),
    );
    await receipt;
    await act(() => {});
    expect(preparedReceipt).toBe(true);
    expect(advancedLease).toBe(true);
    const snapshot = lease.getSnapshot();
    expect(snapshot.draftSource).toBe("ABCX");
    const retained = EditStateManager.get(
      "file",
      // A document session's source state belongs to the document.
      `scient-document:${lease.documentId}`,
    );
    expect(retained?.document.getText()).toBe("AB");
    expect(retained?.document.canUndo).toBe(true);
    expect(mocks.editors.at(-1)!.getFile()).toBeUndefined();
    const shadow = _fixture.container.querySelector("diffs-container")!.shadowRoot!;
    expect(shadow.querySelector('[data-content][contenteditable="true"]')).toBeNull();
    expect(_fixture.container.querySelector('[role="alert"]')?.textContent).toContain(
      "Source editing is paused",
    );
    await act(async () => mocks.lateChanges.at(-1)!("ABx"));
    expect(lease.getSnapshot()).toBe(snapshot);
    lease.release();
  });

  it("keeps one save ancestry across real source-rich-source edits and revokes an unmounted source callback", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    let finishFirst!: (result: { revision: string }) => void;
    const held = new Promise<{ revision: string }>((resolve) => {
      finishFirst = resolve;
    });
    const write = vi.fn(async (intent: { source: string; expectedRevision: string }) => ({
      revision: `revision:${intent.source}`,
    }));
    write.mockImplementationOnce(() => held);
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source: "A", revision: "rA" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: "A",
      revision: "rA",
      byteLength: 1,
      truncated: false,
    })!;
    const sourceView = () => (
      <MarkdownSourceSurface
        persistence={lease}
        {...target}
        composerDraftTarget={threadRef}
        resolvedTheme="light"
        revealRequestId={0}
        wordWrap={false}
        onPostRender={() => {}}
      />
    );
    let attached!: () => void;
    let receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(async () => await _fixture.root0.rerender(sourceView()));
    await receipt;
    await act(() => {});
    const sourceEditor = mocks.editors.at(-1)!;
    const staleChange = mocks.lateChanges.at(-1)!;
    await act(async () =>
      sourceEditor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    let saved!: Promise<boolean>;
    await act(async () => {
      saved = lease.flushNow();
    });
    await act(
      async () =>
        await _fixture.root0.rerender(
          <RenderedAlone persistence={lease} ariaLabel="Synthetic rich Markdown" />,
        ),
    );
    await act(async () => staleChange("late stale source"));
    expect(lease.getSnapshot().draftSource).toBe("AB");
    const rich = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    )!;
    expect(rich).toBeDefined();
    await act(async () => typeInRich(rich, "C", 3));
    await act(async () => {
      finishFirst({ revision: "revision:AB" });
      expect(await saved).toBe(true);
    });
    expect(write).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ source: "ABC", expectedRevision: "revision:AB" }),
    );
    expect(lease.getSnapshot().conflict).toBeNull();
    expect(lease.getSnapshot().draftSource).toBe("ABC");
    const retained = EditStateManager.get(
      "file",
      // A document session's source state belongs to the document.
      `scient-document:${lease.documentId}`,
    );
    expect(retained?.document.getText()).toBe("AB");
    receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    await act(async () => await _fixture.root0.rerender(sourceView()));
    await receipt;
    await act(() => {});
    const returnedEditor = mocks.editors.at(-1)!;
    expect(mocks.attached.mock.lastCall?.[0]).toBe(returnedEditor);
    expect(sourceEditor.getFile()).toBeUndefined();
    expect(returnedEditor.getText()).toBe("ABC");
    expect(returnedEditor.canUndo).toBe(true);
    await act(async () => returnedEditor.undo());
    expect(returnedEditor.getText()).toBe("AC");
    expect(lease.getSnapshot().draftSource).toBe("AC");
    await act(async () => returnedEditor.redo());
    expect(returnedEditor.getText()).toBe("ABC");
    expect(lease.getSnapshot().draftSource).toBe("ABC");
    await act(async () => staleChange("late stale source after return"));
    expect(lease.getSnapshot().draftSource).toBe("ABC");
    await act(async () =>
      returnedEditor.applyEdits([
        {
          range: { start: { line: 0, character: 3 }, end: { line: 0, character: 3 } },
          newText: "D",
        },
      ]),
    );
    await act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "ABCD", expectedRevision: "revision:ABC" }),
    );
    lease.release();
  });

  it.each([true])(
    "pauses a declined overlapping source restoration without losing undo or lease ancestry (saved: %s)",
    async (saved) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
      const write = vi.fn(async (intent: { source: string; expectedRevision: string }) => ({
        revision: `revision:${intent.source}`,
      }));
      const registry = new MarkdownPersistenceRegistry({
        checkpointStore: createTestCheckpointStore(),
        createTransport: () => ({
          write,
          read: async () => ({ source: "A", revision: "r0" }),
          classifyFailure: () => "terminal",
          subscribe: () => () => {},
          project: () => {},
        }),
      });
      const lease = registry.acquire(target, {
        relativePath: target.relativePath,
        contents: "A",
        revision: "r0",
        byteLength: 1,
        truncated: false,
      })!;
      const sourceView = () => (
        <MarkdownSourceSurface
          persistence={lease}
          {...target}
          composerDraftTarget={threadRef}
          resolvedTheme="light"
          revealRequestId={0}
          wordWrap={false}
          onPostRender={() => {}}
        />
      );
      let attached!: () => void;
      let receipt = new Promise<void>((resolve) => {
        attached = resolve;
      });
      mocks.attached.mockImplementation(() => attached());
      await act(async () => await _fixture.root0.rerender(sourceView()));
      await receipt;
      await act(() => {});
      await act(async () =>
        mocks.editors.at(-1)!.applyEdits([
          {
            range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
            newText: "B",
          },
        ]),
      );
      if (saved)
        await act(async () => {
          expect(await lease.flushNow()).toBe(true);
        });
      await act(
        async () =>
          await _fixture.root0.rerender(
            <RenderedAlone persistence={lease} ariaLabel="Rich overlapping source" />,
          ),
      );
      const rich = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
        (controller) => controller.view?.dom.isConnected,
      )!;
      await act(async () => typeInRich(rich, "C", 2, 3));
      if (saved)
        await act(async () => {
          expect(await lease.flushNow()).toBe(true);
        });
      const editVersion = lease.getSnapshot().editVersion;
      const written = write.mock.calls.length;
      receipt = new Promise<void>((resolve) => {
        attached = resolve;
      });
      await act(async () => await _fixture.root0.rerender(sourceView()));
      await receipt;
      await act(() => {});
      const retained = EditStateManager.get(
        "file",
        // A document session's source state belongs to the document.
        `scient-document:${lease.documentId}`,
      );
      expect(retained?.document.getText()).toBe("AB");
      expect(retained?.document.canUndo).toBe(true);
      expect(mocks.editors.at(-1)!.getFile()).toBeUndefined();
      const shadow = _fixture.container.querySelector("diffs-container")!.shadowRoot!;
      expect(shadow.querySelector('[data-content][contenteditable="true"]')).toBeNull();
      expect(shadow.querySelector('[data-content] [data-line="1"]')?.textContent).toBe("AC");
      expect(_fixture.container.querySelector('[role="alert"]')?.textContent).toContain(
        "Source editing is paused",
      );
      await act(async () => mocks.lateChanges.at(-1)!("ABx"));
      expect(lease.getSnapshot().draftSource).toBe("AC");
      expect(lease.getSnapshot().editVersion).toBe(editVersion);
      expect(write).toHaveBeenCalledTimes(written);
      await act(async () => {
        expect(await lease.flushNow()).toBe(true);
      });
      expect(write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: "AC",
          expectedRevision: saved ? "revision:AB" : "r0",
        }),
      );
      lease.release();
    },
  );

  it("rebases a dormant native source editor at whole Unicode and CRLF boundaries without losing local undo", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const initial = "A😀\r\nTail";
    const changed = "AB😁\nTail";
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const prepare = vi.spyOn(
      (await import("@pierre/diffs/edit")).Editor.prototype,
      "prepareExternalEdits",
    );
    const write = vi.fn(async (intent: { source: string; expectedRevision: string }) => ({
      revision: `revision:${intent.source}`,
    }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source: initial, revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: initial,
      revision: "r0",
      byteLength: new TextEncoder().encode(initial).byteLength,
      truncated: false,
    })!;
    const sourceView = () => (
      <MarkdownSourceSurface
        persistence={lease}
        {...target}
        composerDraftTarget={threadRef}
        resolvedTheme="light"
        revealRequestId={0}
        wordWrap={false}
        onPostRender={() => {}}
      />
    );
    let attached!: () => void;
    let receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(async () => await _fixture.root0.rerender(sourceView()));
    await receipt;
    await act(() => {});
    const sourceEditor = mocks.editors.at(-1)!;
    await act(async () =>
      sourceEditor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "B",
        },
      ]),
    );
    await act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
    await act(
      async () =>
        await _fixture.root0.rerender(
          <RenderedAlone persistence={lease} ariaLabel="Rich Unicode" />,
        ),
    );
    const rich = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    )!;
    await act(async () => {
      lease.change(changed, lease.getSnapshot().editVersion, { origin: "rendered" });
    });
    expect(rich.session.session.draftSource).toBe(changed);
    await act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
    expect(lease.getSnapshot().draftSource).toBe(changed);
    receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    await act(async () => await _fixture.root0.rerender(sourceView()));
    await receipt;
    await act(() => {});
    const returnedEditor = mocks.editors.at(-1)!;
    expect(mocks.attached.mock.lastCall?.[0]).toBe(returnedEditor);
    expect(returnedEditor.getText()).toBe(changed);
    expect(prepare).toHaveBeenLastCalledWith("AB😀\r\nTail", [{ start: 2, end: 6, text: "😁\n" }]);
    await act(async () => returnedEditor.undo());
    expect(returnedEditor.getText()).toBe("A😁\nTail");
    expect(lease.getSnapshot().draftSource).toBe("A😁\nTail");
    await act(async () => returnedEditor.redo());
    expect(lease.getSnapshot().draftSource).toBe(changed);
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: changed, expectedRevision: "revision:AB😀\r\nTail" }),
    );
    lease.release();
  });

  it("accepts the first source keystroke after an incremental external clean read", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const write = vi.fn(async () => ({ revision: "rBC" }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source: "B", revision: "rB" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: "A",
      revision: "rA",
      byteLength: 1,
      truncated: false,
    })!;
    let attached!: () => void;
    const receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={threadRef}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />,
        ),
    );
    await receipt;
    await act(() => {});
    await act(async () => {
      expect(await lease.refresh()).toBe(true);
    });
    const editor = mocks.editors.at(-1)!;
    expect(editor.getText()).toBe("B");
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await act(async () =>
      editor.applyEdits([
        {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
          newText: "C",
        },
      ]),
    );
    expect(lease.getSnapshot().draftSource).toBe("BC");
    await act(async () => {
      await lease.flushNow();
    });
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ source: "BC", expectedRevision: "rB" }),
    );
    lease.release();
  });

  /** A Source on its own session, focused; `shared` as while Visual holds the one history. */
  async function openSource(
    fixture: ReturnType<typeof _createFixture>,
    source: string,
    shared = false,
    relativePath = "paper.tex",
  ) {
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const file = { ...target, relativePath };
    let disk = { source, revision: "r0" };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      reconcile: documentReconcileStrategy,
      createTransport: () => ({
        write: async (intent) => {
          if (intent.expectedRevision !== disk.revision) throw "conflict";
          disk = { source: intent.source, revision: disk.revision + "!" };
          return { revision: disk.revision };
        },
        read: async () => disk,
        classifyFailure: () => "conflict",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(file, {
      relativePath: file.relativePath,
      contents: source,
      revision: disk.revision,
      byteLength: source.length,
      truncated: false,
    })!;
    fixture.cleanup.defer(() => lease.release());
    const sessionEdit = vi.fn();
    const show = () =>
      fixture.root0.rerender(
        <MarkdownSourceSurface
          persistence={lease}
          {...file}
          composerDraftTarget={threadRef}
          resolvedTheme="light"
          revealRequestId={0}
          wordWrap={false}
          onPostRender={() => {}}
          {...(shared ? { onSessionEdit: sessionEdit, isReplaying: () => false } : {})}
        />,
      );
    await show();
    const textbox = page.getByRole("textbox").last();
    await expect.element(textbox).toHaveAttribute("contenteditable", "true");
    await userEvent.click(textbox, { position: { x: 300, y: 5 } });
    return {
      show,
      sessionEdit,
      draft: () => lease.getSnapshot().draftSource,
      save: () =>
        act(async () => {
          expect(await lease.flushNow()).toBe(true);
        }),
      /** Another view of the document edits it. */
      elsewhere: (next: string) =>
        act(async () => expect(lease.change(next, lease.getSnapshot().editVersion)).toBe(true)),
      /** Another program writes the file, and the document takes it. */
      outside: async (next: string) => {
        disk = { source: next, revision: disk.revision + "outside" };
        await act(() => lease.noteFreshnessHint("changed"));
        await expect.poll(() => lease.getSnapshot().draftSource).toBe(next);
      },
      shown: () => fixture.container.querySelector("diffs-container")!.shadowRoot!.textContent,
    };
  }

  it.each([true, false])(
    "keeps typing before LaTeX Source attaches (shared history %s)",
    async (shared) => {
      await using fixture = _createFixture();
      await new Promise<void>((resolve) => queueRender(() => resolve()));
      const frames: FrameRequestCallback[] = [];
      const advance = () => {
        for (const frame of frames.splice(0)) frame(Number(document.timeline.currentTime ?? 0));
      };
      try {
        using _clock = stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
          frames.push(frame),
        );
        const opening = openSource(fixture, "First line.\n", shared);
        await vi.waitFor(() => {
          const content = () =>
            fixture.container
              ?.querySelector("diffs-container")
              ?.shadowRoot?.querySelector('[contenteditable="true"]');
          if (!content()) advance();
          expect(content()).toBeTruthy();
        });
        const tex = await opening;
        expect(mocks.attached).not.toHaveBeenCalled();
        await userEvent.keyboard("X");
        expect(tex.draft()).toBe("First line.X\n");
        if (shared) expect(tex.sessionEdit).toHaveBeenCalledTimes(1);
        if (shared) {
          await tex.elsewhere("First line.X\nOutside.\n");
          await userEvent.keyboard("Y");
          expect(tex.draft()).toBe("First line.XY\nOutside.\n");
        }
        await vi.waitFor(() => {
          advance();
          expect(mocks.attached).toHaveBeenCalled();
        });
        expect(tex.draft()).toBe(shared ? "First line.XY\nOutside.\n" : "First line.X\n");
        expect(tex.shown()).toContain(shared ? "First line.XY" : "First line.X");
      } finally {
        // Restore real frames before draining Pierre’s shared render queue.
        advance();
      }
    },
  );

  // regression: LaTeX took a clean outside change as a new file, whose editor opened without focus
  it("keeps the caret and the focus in a .tex Source when the file changes elsewhere", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "First line.\n\nSecond line.\n");
    await userEvent.keyboard(" ONE");
    await tex.save();
    expect(tex.draft()).toBe("First line. ONE\n\nSecond line.\n");

    await tex.outside("Added.\n\nFirst line. ONE\n\nChanged line.\n");
    await expect.poll(tex.shown).toContain("Changed line.");
    expect(document.activeElement).toBe(_fixture.container.querySelector("diffs-container"));
    await userEvent.keyboard(" TWO");
    await tex.save();
    expect(tex.draft()).toBe("Added.\n\nFirst line. ONE TWO\n\nChanged line.\n");
  });

  // regression: any change that arrived while Source had the focus was taken for its own Undo
  it("leaves the caret where it is when another program rewrites text typed before", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "First line.\n\nLast line.\n", true);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{End} X");
    await tex.save();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{Home}");
    await tex.outside("First line.\n\nLast line. Y\n");
    await userEvent.keyboard("!");
    expect(tex.draft()).toBe("!First line.\n\nLast line. Y\n");
  });

  // regression: the version moved on while the offsets were still read against the old text
  it("types at the caret after another program changed only the line endings", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "A\nBC\n", true);
    await userEvent.keyboard("{ArrowDown}{Home}{ArrowRight}");
    await tex.outside("A\r\nBC\r\n");
    await userEvent.keyboard("X");
    expect(tex.draft()).toBe("A\r\nBXC\r\n");
    await tex.save();
    // Mixed endings, which the editor cannot show as they are.
    await tex.outside("A\nBXC\r\n");
    await userEvent.keyboard("Y");
    expect(tex.draft()).toBe("A\nBXYC\r\n");
  });

  // regression: text composed while the document changed was put at a guessed place
  it("refuses text composed while another view edits the document", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "First line.\n\nLast line.\n", true);
    const input = cdp() as { send(method: string, options: object): Promise<unknown> };
    const composing = { text: "ni", selectionStart: 2, selectionEnd: 2 };
    await input.send("Input.imeSetComposition", composing);
    const newer = "Added.\n\nFirst line. MORE\n\nLast line.\n";
    await tex.elsewhere(newer);
    tex.sessionEdit.mockClear();
    await input.send("Input.imeSetComposition", { ...composing, text: "nih" });
    await input.send("Input.insertText", { text: "你" });
    await expect.poll(tex.shown).toContain("First line. MORE");
    expect(tex.shown()).not.toContain("你");
    expect(tex.draft()).toBe(newer);
    expect(tex.sessionEdit).not.toHaveBeenCalled();
    await userEvent.keyboard("!");
    expect(tex.draft()).toBe("Added.\n\nFirst line. MORE!\n\nLast line.\n");
  });

  it("keeps the text being composed when only the line endings change", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "First line.\n\nLast line.\n", true);
    const input = cdp() as { send(method: string, options: object): Promise<unknown> };
    const composing = { text: "ni", selectionStart: 2, selectionEnd: 2 };
    await input.send("Input.imeSetComposition", composing);
    await tex.elsewhere(tex.draft().replaceAll("\n", "\r\n"));
    await input.send("Input.insertText", { text: "你" });
    await expect.poll(tex.draft).toBe("First line.你\r\n\r\nLast line.\r\n");
    await userEvent.keyboard("!");
    expect(tex.draft()).toBe("First line.你!\r\n\r\nLast line.\r\n");
  });

  // regression: undo that no longer fits the file locked Source, which has no other view to edit in
  it("goes on in a .tex Source after another program replaces the word just typed", async () => {
    await using _fixture = _createFixture();
    const tex = await openSource(_fixture, "First line.\n");
    await userEvent.keyboard(" WORD");
    await tex.save();
    await tex.outside("First line. OUT\n");
    await expect.poll(tex.shown).toContain("First line. OUT");
    await userEvent.keyboard("!");
    await tex.save();
    expect(tex.draft()).toBe("First line. OUT!\n");
  });

  // regression: a paused Source has no editor, and every later version waited for one
  it("keeps taking the file's newer versions while Markdown Source editing is paused", async () => {
    await using _fixture = _createFixture();
    const source = await openSource(_fixture, "First line.\n", false, "paper.md");
    await userEvent.keyboard(" X");
    await source.save();
    await _fixture.root0.rerender(null);
    await source.outside("First line. Y\n");
    await source.show();
    const paused = () => _fixture.container.querySelector('[role="alert"]')?.textContent;
    await expect.poll(paused).toContain("Source editing is paused");
    await source.outside("Later line. Y\n");
    expect(paused()).toContain("Source editing is paused");
  });

  it("does not dismiss a detached source editor during a rename hold", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write: async () => ({ revision: "rA" }),
        read: async () => ({ source: "A", revision: "rA" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: "A",
      revision: "rA",
      byteLength: 1,
      truncated: false,
    })!;
    let attached!: () => void;
    let receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    mocks.attached.mockImplementation(() => attached());
    await act(
      async () =>
        await _fixture.root0.rerender(
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={threadRef}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />,
        ),
    );
    await receipt;
    await act(() => {});
    const editor = mocks.editors.at(-1)!;
    const failures: unknown[] = [];
    const setSelections = editor.setSelections.bind(editor);
    vi.spyOn(editor, "setSelections").mockImplementation((selections) => {
      try {
        setSelections(selections);
      } catch (error) {
        failures.push(error);
      }
    });
    let releaseHold!: () => void;
    await act(async () => {
      releaseHold = lease.holdForRename()!;
    });
    expect(releaseHold).toBeTypeOf("function");
    expect(editor.getFile()).toBeUndefined();
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(failures).toEqual([]);
    receipt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    await act(async () => releaseHold());
    await receipt;
    await act(() => {});
    const returnedEditor = mocks.editors.at(-1)!;
    expect(returnedEditor.getText()).toBe("A");
    expect(editor.getFile()).toBeUndefined();
    expect(lease.getSnapshot().draftSource).toBe("A");
    lease.release();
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
