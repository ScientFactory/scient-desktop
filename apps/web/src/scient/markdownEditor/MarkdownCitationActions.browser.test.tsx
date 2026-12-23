import { mSource } from "gt-react";
import "../../index.css";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { createRef, useLayoutEffect, useRef, useState, type ComponentProps } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { EditorView as CodeMirrorView } from "@codemirror/view";
import {
  collectComposerCitations,
  expandComposerCitationsForProvider,
} from "@t3tools/shared/composerCitations";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "~/components/ComposerPromptEditorTiptap";
import { PortalContainerContext } from "~/components/ui/portal-container";
import { collapseExpandedComposerCursor, formatCitationForComposer } from "~/composer-logic";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { MarkdownCitationActions } from "./MarkdownCitationActions";
import { ScientMarkdownEditorView } from "./prosemirror/view";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  Link: ({ children, className, onClick, "aria-label": label }: ComponentProps<"a">) => (
    <a href="#source" className={className} onClick={onClick} aria-label={label}>
      {children}
    </a>
  ),
}));

const source = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread"),
  cwd: "/project",
  path: "notes.md",
};

let onUserSourceChange: ReturnType<typeof vi.fn<() => void>>;
let accepted = true;
function Fixture({
  fixture: _fixture,
  initial = "My question. ",
}: {
  fixture: _Fixture;
  initial?: string;
}) {
  const [draft, setDraft] = useState(initial);
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const [mounted, setMounted] = useState(false);
  const mountHost = (host: HTMLDivElement | null) => {
    if (!host) return;
    _fixture.controller.mount(host);
    setMounted(true);
    return () => _fixture.controller.destroy();
  };
  return (
    <>
      <div className="scient-markdown-document-shell" ref={mountHost} />
      {mounted ? (
        <MarkdownCitationActions
          controller={_fixture.controller}
          source={source}
          onCite={(citation, anchor) => {
            if (!accepted) return false;
            const previous = draftRef.current;
            const next = previous + formatCitationForComposer(citation, citation.comment);
            _fixture.editor.current!.requestCitationComment({
              previousValue: previous,
              value: next,
              citationStart: previous.length,
              sourceAnchor: anchor,
              insertedSpaces: { before: false, after: false },
            });
            draftRef.current = next;
            setDraft(next);
            return true;
          }}
        />
      ) : null}
      <ComposerPromptEditor
        value={draft}
        cursor={collapseExpandedComposerCursor(draft, draft.length)}
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder="Write a prompt"
        onChange={setDraft}
        onPaste={() => {}}
        editorRef={_fixture.editor}
      />
      <output>{draft}</output>
    </>
  );
}

describe("select Markdown -> Ask in chat -> real composer", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    accepted = true;

    onUserSourceChange = vi.fn();
    _fixture.controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "A selected paragraph.\n",
      revision: "fixture",
      mode: "write",
      ariaLabel: "Markdown",
      onUserSourceChange,
    });
    _fixture.host = document.createElement("div");
    Object.assign(_fixture.host.style, { width: "800px", minHeight: "600px" });
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  async function flushSelectionToolbar() {
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Ask in chat"]')).not.toBeNull(),
    );
  }
  async function selectAndShowToolbar(_fixture: _Fixture) {
    const node = _fixture.controller.view!.dom.querySelector("p")!.firstChild!;
    const selection = window.getSelection()!;
    await act(() => {
      const range = document.createRange();
      range.setStart(node, 2);
      range.setEnd(node, 10);
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await flushSelectionToolbar();
    return document.querySelector<HTMLButtonElement>('[aria-label="Ask in chat"]');
  }

  it("inserts one bound file quote, preserves the draft, opens comment, and can remove the whole citation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(async () => await _fixture.root0.rerender(<Fixture fixture={_fixture} />));
    const cite = await selectAndShowToolbar(_fixture);
    expect(cite).not.toBeNull();
    await act(() => cite!.click());
    const value = _fixture.host.querySelector("output")!.textContent!;
    expect(value.startsWith("My question. ")).toBe(true);
    const quotes = collectComposerCitations(value);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]!.citation).toMatchObject({
      kind: "file",
      path: "notes.md",
      text: "selected",
      cwd: "/project",
    });
    expect(_fixture.editor.current!.readSnapshot().value).toBe(value);
    expect(
      document.querySelector('textarea[aria-label="Comment on selected text"]'),
    ).not.toBeNull();
    expect(_fixture.host.querySelectorAll("[data-file-citation-chip]")).toHaveLength(1);
    expect(expandComposerCitationsForProvider(value)).toContain('"text": "selected"');
    expect(_fixture.controller.createSaveIntent()).toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();
    const addToChat = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.firstChild?.textContent?.trim() === "Add to chat",
    );
    expect(addToChat).toBeDefined();
    await act(() => addToChat!.click());
    expect(document.querySelector('textarea[aria-label="Comment on selected text"]')).toBeNull();
    expect(collectComposerCitations(_fixture.editor.current!.readSnapshot().value)).toHaveLength(1);
    const remove = _fixture.host.querySelector<HTMLButtonElement>(
      '[aria-label="Remove file citation"]',
    )!;
    await act(() => remove.click());
    expect(collectComposerCitations(_fixture.editor.current!.readSnapshot().value)).toHaveLength(0);
    expect(_fixture.editor.current!.readSnapshot().value.startsWith("My question.")).toBe(true);
  });

  it("offers Ask in chat for a selection in a popped-out window", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const frame = document.createElement("iframe");
    frame.style.cssText = "width:820px;height:600px;border:0";
    document.body.append(frame);
    _fixture.cleanup.defer(() => frame.remove());
    const popout = frame.contentDocument!;
    // As a thread pop-out does, so its nodes are made by this page.
    popout.createElement = document.createElement.bind(document);
    popout.body.append(_fixture.host);

    await act(
      async () =>
        await _fixture.root0.rerender(
          <OwnerWindowContext value={popout.defaultView}>
            <PortalContainerContext value={popout.body}>
              <Fixture fixture={_fixture} />
            </PortalContainerContext>
          </OwnerWindowContext>,
        ),
    );
    const node = _fixture.controller.view!.dom.querySelector("p")!.firstChild!;
    // The new window's own resize dismisses the bar until a gesture; a keyboard selection is one.
    await new Promise((resolve) => popout.defaultView!.requestAnimationFrame(resolve));
    await act(() => {
      node.parentElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Shift", bubbles: true }),
      );
      popout.getSelection()!.setBaseAndExtent(node, 2, node, 10);
      popout.dispatchEvent(new Event("selectionchange"));
    });
    const cite = await vi.waitFor(() => {
      const button = popout.querySelector<HTMLButtonElement>('[aria-label="Ask in chat"]');
      expect(button).not.toBeNull();
      return button!;
    });
    await act(() => cite.click());
    const quotes = collectComposerCitations(_fixture.host.querySelector("output")!.textContent!);
    expect(quotes.map(({ citation }) => citation)).toMatchObject([{ text: "selected" }]);
  });

  it("keeps the source selection and draft when the composer refuses insertion", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    accepted = false;
    await act(async () => await _fixture.root0.rerender(<Fixture fixture={_fixture} />));
    const cite = await selectAndShowToolbar(_fixture);
    expect(cite).not.toBeNull();
    await act(() => cite!.click());
    expect(_fixture.host.querySelector("output")!.textContent).toBe("My question. ");
    expect(window.getSelection()!.toString()).toBe("selected");
  });

  it("opens Ask in chat for a CodeMirror selection even when CodeMirror consumes the press", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    _fixture.controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "```text\nzero one two\n```\n",
      revision: "code-fixture",
      mode: "write",
      ariaLabel: "Markdown",
      onUserSourceChange,
    });
    await act(async () => await _fixture.root0.rerender(<Fixture fixture={_fixture} />));
    const codeDom = _fixture.controller.view!.dom.querySelector<HTMLElement>(".cm-editor")!;
    const code = CodeMirrorView.findFromDOM(codeDom)!;
    await act(() => {
      code.focus();
      code.dispatch({ selection: { anchor: 5, head: 8 } });
    });
    const first = code.domAtPos(5);
    const last = code.domAtPos(8);
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset);
    selection.removeAllRanges();
    selection.addRange(range);

    const press = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      isPrimary: true,
    });
    press.preventDefault();
    await act(() => {
      codeDom.dispatchEvent(press);
      window.dispatchEvent(new PointerEvent("pointerup", { button: 0, isPrimary: true }));
      window.dispatchEvent(
        new MouseEvent("mouseup", { button: 0, clientX: 240, clientY: 160, detail: 1 }),
      );
    });
    await flushSelectionToolbar();

    const cite = document.querySelector<HTMLButtonElement>('[aria-label="Ask in chat"]');
    expect(cite).not.toBeNull();
    await act(() => cite!.click());
    expect(
      collectComposerCitations(_fixture.editor.current!.readSnapshot().value)[0]?.citation,
    ).toMatchObject({
      kind: "file",
      path: "notes.md",
      text: "one",
    });
    expect(_fixture.controller.createSaveIntent()).toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });
  // Adding or removing a child of the body restyled every block of a long document on the
  // keystroke that hid the bar. It shows and hides inside one host kept while it is mounted.
  it("shows and hides Ask in chat inside one host, and removes the host on unmount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(async () => await _fixture.root0.rerender(<Fixture fixture={_fixture} />));
    const bar = () =>
      document.querySelector('[aria-label="Ask in chat"]')?.closest<HTMLElement>("[role='group']");
    const records: MutationRecord[] = [];
    const bodyChanges = new MutationObserver((batch) => records.push(...batch));
    _fixture.cleanup.defer(() => bodyChanges.disconnect());
    bodyChanges.observe(document.body, { childList: true });

    await selectAndShowToolbar(_fixture);
    const host = bar()!.parentElement!;
    expect(host).not.toBe(document.body);
    expect(host.parentElement).toBe(document.body);
    await act(() => {
      // Selecting focused the editor, and 20 ms after focus ProseMirror puts its own selection
      // back unless the writer has left.
      _fixture.controller.view!.dom.blur();
      window.getSelection()!.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    await vi.waitFor(() => expect(bar()).toBeFalsy());
    expect(host.isConnected).toBe(true);
    await selectAndShowToolbar(_fixture);
    expect(bar()!.parentElement).toBe(host);
    expect([...records, ...bodyChanges.takeRecords()]).toEqual([]);
    bodyChanges.disconnect();

    await act(async () => await _fixture.root0.rerender(null));
    expect(host.isConnected).toBe(false);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  const editor = createRef<ComposerPromptEditorHandle>();
  return {
    editor,
    controller: undefined! as ScientMarkdownEditorView,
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
