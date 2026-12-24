import "../../index.css";

import type { DocumentSaveIntent } from "@scientfactory/scient-document";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useComposerDraftStore } from "~/composerDraftStore";
import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";

import { act, render, render as _fixtureRender } from "../../../test/render";
import type { MarkdownCiteHandler } from "../markdownEditor/markdownCitation";
import { createTestCheckpointStore } from "../markdownEditor/persistence/markdownDraftCheckpointTestkit";
import { MarkdownPersistenceRegistry } from "../markdownEditor/persistence/markdownPersistenceRegistry";

import { SourceCaretAction } from "./SourceCaretAction";
import { staticSourceSelection } from "./sourceCitation";
import { StaticTextFileSurface } from "./StaticTextFileSurface";

describe("Ask in chat for a clicked caret", () => {
  function Surface(props: {
    readonly capture: (viewport: HTMLElement) => {
      citation: string;
      sourceAnchor: AssistantCitationSourceAnchor;
    } | null;
    readonly onCite: (citation: string, anchor: AssistantCitationSourceAnchor) => boolean;
  }) {
    const [viewport, setViewport] = useState<HTMLElement | null>(null);
    return (
      <div
        ref={setViewport}
        data-testid="surface"
        style={{ position: "relative", width: 400, height: 200, overflow: "auto" }}
      >
        {viewport === null ? null : (
          <SourceCaretAction
            viewport={viewport}
            capture={() => props.capture(viewport)}
            onCite={props.onCite}
          />
        )}
        <span id="code">value = 1</span>
        <div style={{ height: 600 }} />
      </div>
    );
  }

  function quote(viewport: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(viewport.querySelector("#code")!);
    const rows = [...range.getClientRects()];
    return {
      citation: "cell",
      sourceAnchor: { source: viewport, viewport, range, resolveRects: () => rows },
    };
  }

  /** A click as a person makes it, `x` and `y` from the surface's corner. */
  async function click(x = 20, y = 30) {
    const surface = document.querySelector<HTMLElement>('[data-testid="surface"]')!;
    const { left, top } = surface.getBoundingClientRect();
    const at = { bubbles: true, button: 0, clientX: left + x, clientY: top + y };
    await act(async () => {
      surface.dispatchEvent(new PointerEvent("pointerdown", { ...at, isPrimary: true }));
      surface.dispatchEvent(new MouseEvent("mouseup", at));
      surface.dispatchEvent(new PointerEvent("pointerup", { ...at, isPrimary: true }));
    });
  }

  const action = () =>
    [...document.querySelectorAll("button")].find((button) => button.innerText === "Ask in chat") ??
    null;

  it("cites what it offered, with only the rows in view", async () => {
    const onCite = vi.fn((_citation: string, _anchor: AssistantCitationSourceAnchor) => true);
    await using _screen = await render(<Surface capture={quote} onCite={onCite} />);
    await click();
    await vi.waitFor(() => expect(action()).not.toBeNull());
    await act(async () => action()!.click());
    expect(onCite).toHaveBeenCalledOnce();
    expect(onCite.mock.calls[0]![0]).toBe("cell");
    expect(onCite.mock.calls[0]![1].resolveRects?.().length).toBeGreaterThan(0);
    expect(action()).toBeNull();
  });
});

describe("source citation actions", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("source-citation-browser"),
    threadId: ThreadId.make("source-citation-browser"),
  };

  async function mount(_fixture: _Fixture) {
    const host = document.createElement("div");
    host.style.cssText = "display:flex;width:800px;height:500px";
    document.body.append(host);
    return {
      host,
      root: _fixture.stack.use(await _fixtureRender(null, { container: host, router: false })),
    };
  }

  function sourceRow(host: HTMLElement, line: number): HTMLElement | null {
    for (const element of host.querySelectorAll("*")) {
      const row = element.shadowRoot?.querySelector<HTMLElement>(
        `[data-content] > [data-line="${line}"]`,
      );
      if (row) return row;
    }
    return null;
  }

  it("activates a read-only shadow-DOM quote after focus moves and the native range collapses", async () => {
    await using _fixture = _createFixture();

    const { host, root } = await mount(_fixture);
    const onCite = vi.fn<MarkdownCiteHandler>(() => true);
    try {
      await root.rerender(
        <StaticTextFileSurface
          threadRef={threadRef}
          onCite={onCite}
          contents={"const alpha = 1;\r\nconst beta = 2;\r\n"}
          cwd="/source-citation-browser"
          relativePath="read-only.ts"
          resolvedTheme="light"
          wordWrap={false}
          onPostRender={() => {}}
        />,
      );
      // The initial plain-text row is replaced when highlighting finishes.
      // Start the selection gesture on its rendered token, as a user would.
      await userEvent.click(page.getByText("alpha", { exact: true }));
      const row = sourceRow(host, 1)!;
      const range = document.createRange();
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const end = offset + node.textContent!.length;
        if (offset <= 6 && 6 < end) range.setStart(node, 6 - offset);
        if (offset < 11 && 11 <= end) {
          range.setEnd(node, 11 - offset);
          break;
        }
        offset = end;
      }
      expect(range.toString()).toBe("alpha");
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      const action = page.getByRole("button", { name: "Ask in chat", exact: true });
      await expect.element(action).toBeVisible();
      (action.element() as HTMLButtonElement).focus();
      document.getSelection()!.removeAllRanges();
      // Activation uses the captured source, even when focusing the action has
      // already collapsed the native range.
      (action.element() as HTMLButtonElement).click();
      expect(onCite).toHaveBeenCalledOnce();
      expect(onCite.mock.calls[0]![0]).toMatchObject({
        path: "read-only.ts",
        text: "alpha",
        sourceStart: 6,
        sourceEnd: 11,
        startLine: 1,
        endLine: 1,
        sourceSelection: true,
        origin: "saved",
      });
    } finally {
      await root.unmount();
      document.getSelection()?.removeAllRanges();
      host.remove();
    }
  });

  it("quotes the editable model's exact draft and CRLF range through the real toolbar", async () => {
    await using _fixture = _createFixture();

    const { host, root } = await mount(_fixture);
    const target = {
      environmentId: threadRef.environmentId,
      cwd: "/source-citation-browser",
      relativePath: "editable.ts",
    };
    const source = "const alpha = 1;\r\nconst beta = 2;\r\n";
    let disk = { source, revision: "initial" };
    const writes: DocumentSaveIntent[] = [];
    let acknowledgeWrite!: (receipt: { revision: string }) => void;
    const acknowledgement = new Promise<{ revision: string }>((resolve) => {
      acknowledgeWrite = resolve;
    });
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      debounceMs: 60_000,
      createTransport: () => ({
        write: async (intent) => {
          writes.push(intent);
          const receipt = await acknowledgement;
          disk = { source: intent.source, revision: receipt.revision };
          return receipt;
        },
        read: async () => disk,
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath: target.relativePath,
      contents: source,
      revision: "initial",
      byteLength: source.length,
      truncated: false,
    })!;
    const draft = "// unsaved\r\n" + source;
    expect(lease.change(draft, lease.getSnapshot().editVersion)).toBe(true);
    // Autosave's maximum wait also applies with a long debounce. Keep the real
    // owned write unacknowledged while exercising the draft citation contract.
    const pendingSave = lease.flushNow();
    const onCite = vi.fn<MarkdownCiteHandler>(() => true);
    try {
      await expect
        .poll(() => writes)
        .toEqual([
          {
            source: draft,
            expectedRevision: "initial",
            editVersion: 1,
            mutationId: expect.any(String),
          },
        ]);
      expect(lease.getSnapshot()).toMatchObject({
        baselineSource: source,
        draftSource: draft,
        pending: true,
        inFlight: true,
      });
      await root.rerender(
        <MarkdownSourceSurface
          {...target}
          threadRef={threadRef}
          composerDraftTarget={threadRef}
          persistence={lease}
          onCite={onCite}
          resolvedTheme="light"
          wordWrap={false}
          revealRequestId={0}
          onPostRender={() => {}}
        />,
      );
      const textbox = page.getByRole("textbox");
      await userEvent.click(textbox);
      const nativeEditor = textbox.element();
      await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
      await expect
        .element(page.getByRole("button", { name: "Comment", exact: true }))
        .toBeVisible();
      await expect.element(page.getByRole("button", { name: "Quote", exact: true })).toBeVisible();
      expect(document.querySelector("[data-file-selection-toolbar]")).toBeNull();
      await userEvent.click(page.getByRole("button", { name: "Ask in chat", exact: true }));
      expect(onCite).toHaveBeenCalledOnce();
      expect(onCite.mock.calls[0]![0]).toMatchObject({
        text: draft,
        sourceStart: 0,
        sourceEnd: draft.length,
        startLine: 1,
        endLine: 3,
        sourceSelection: true,
        origin: "draft",
      });
      expect(lease.getSnapshot().draftSource).toBe(draft);
      expect(lease.getSnapshot().baselineSource).toBe(source);

      acknowledgeWrite({ revision: "saved" });
      expect(await pendingSave).toBe(true);
      expect(disk).toEqual({ source: draft, revision: "saved" });
      expect(lease.getSnapshot()).toMatchObject({
        baselineSource: draft,
        baselineRevision: "saved",
        draftSource: draft,
        pending: false,
        inFlight: false,
      });
      await userEvent.click(textbox);
      expect(textbox.element()).toBe(nativeEditor);
      await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
      await userEvent.click(page.getByRole("button", { name: "Ask in chat", exact: true }));
      expect(onCite).toHaveBeenCalledTimes(2);
      expect(onCite.mock.calls[1]![0]).toMatchObject({
        text: draft,
        sourceStart: 0,
        sourceEnd: draft.length,
        startLine: 1,
        endLine: 3,
        sourceSelection: true,
        origin: "saved",
      });

      // Pointer-down on the shared toolbar must preserve Pierre's selection until click.
      const selectAll = async () => {
        await userEvent.click(textbox);
        await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
      };
      await selectAll();
      await userEvent.click(page.getByRole("button", { name: "Quote", exact: true }));
      expect(document.querySelector("[data-file-selection-toolbar]")).toBeNull();
      expect(document.querySelector("[data-assistant-cite-action]")).toBeNull();
      const comments = useComposerDraftStore.getState().getComposerDraft(threadRef)?.reviewComments;
      expect(comments).toHaveLength(1);
      expect(comments?.[0]).toMatchObject({
        filePath: target.relativePath,
        rangeLabel: "L1 to L3",
      });
      await selectAll();
      await userEvent.click(page.getByRole("button", { name: "Comment", exact: true }));
      await vi.waitFor(() =>
        expect(host.querySelector("[data-diff-comment-annotation]")).not.toBeNull(),
      );
      expect(onCite).toHaveBeenCalledTimes(2);
    } finally {
      const store = useComposerDraftStore.getState();
      for (const comment of store.getComposerDraft(threadRef)?.reviewComments ?? []) {
        store.removeReviewComment(threadRef, comment.id);
      }
      acknowledgeWrite({ revision: "saved" });
      await pendingSave;
      await root.unmount();
      document.getSelection()?.removeAllRanges();
      host.remove();
      lease.release();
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

describe("read-only source selection in a real shadow root", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    document.getSelection()?.removeAllRanges();
    _fixture.mounted.splice(0).forEach((root) => root.remove());
  }

  function sourceRows(_fixture: _Fixture) {
    const root = document.createElement("div");
    document.body.append(root);
    _fixture.mounted.push(root);
    const host = document.createElement("div");
    root.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<div data-content>
    <div data-line="1"><span>const </span><span>alpha</span><span> = 1;</span></div>
    <div data-line="2"><span>const </span><span>beta</span><span> = 2;</span></div>
  </div>`;
    const words = shadow.querySelectorAll("[data-line] > span:nth-child(2)");
    return { root, alpha: words[0]!.firstChild!, beta: words[1]!.firstChild! };
  }

  function select(start: Node, from: number, end: Node, to: number) {
    const range = document.createRange();
    range.setStart(start, from);
    range.setEnd(end, to);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  const source = "const alpha = 1;\r\nconst beta = 2;\r\n";

  it("captures the actual source range rather than the retargeted host endpoints", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { root, alpha } = sourceRows(_fixture);
    select(alpha, 0, alpha, 5);
    expect(staticSourceSelection(root, source)).toEqual({ from: 6, to: 11 });
  });

  it("maps a cross-row selection through markup without normalizing CRLF source", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { root, alpha, beta } = sourceRows(_fixture);
    select(alpha, 0, beta, 4);
    const selected = staticSourceSelection(root, source)!;
    expect(selected).toEqual({ from: 6, to: 28 });
    expect(source.slice(selected.from, selected.to)).toBe("alpha = 1;\r\nconst beta");
  });

  it("refuses a caret, another surface's range, and rows that no longer match source", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const first = sourceRows(_fixture);
    const second = sourceRows(_fixture);
    select(first.alpha, 2, first.alpha, 2);
    expect(staticSourceSelection(first.root, source)).toBeNull();
    select(second.alpha, 0, second.alpha, 5);
    expect(staticSourceSelection(first.root, source)).toBeNull();
    select(first.alpha, 0, first.alpha, 5);
    expect(staticSourceSelection(first.root, source.replace("alpha", "gamma"))).toBeNull();
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      mounted: [] as HTMLElement[],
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
