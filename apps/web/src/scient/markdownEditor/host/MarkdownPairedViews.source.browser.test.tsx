import { render } from "../../../../test/render";
import "../../../index.css";

import { VirtualizedFile } from "@pierre/diffs";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";

import {
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { MarkdownPairedViews, type MarkdownViewBinding } from "./MarkdownPairedViews";
import { leaseSharesHistory } from "./sharedHistoryLease";
import type {
  MarkdownViewAnchor,
  MarkdownViewParticipant,
  MarkdownViewRequestOptions,
  MarkdownViewSwitch,
} from "./markdownViewSwitch";

/**
 * The paired Source view with a real Pierre editor and a real document lease. The rendered view
 * here is a minimal participant that is always current: what Rendered does to the document is
 * done through the lease, as the rich editor does it, so these tests are about Source.
 */

function acquire(name: string, source: string) {
  const target = {
    environmentId: EnvironmentId.make(`paired-${name}`),
    cwd: `/paired-${name}`,
    relativePath: "notes.md",
  };
  let disk = { source, revision: "initial" };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
        disk = { source: intent.source, revision: disk.revision + "!" };
        return { revision: disk.revision };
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
    revision: disk.revision,
    byteLength: source.length,
    truncated: false,
  })!;
  return { target, lease };
}

/** The same lease as older code built it, before the document's shared history existed. */
function olderLease(lease: MarkdownPersistenceLease): MarkdownPersistenceLease {
  const {
    applyEdit: _applyEdit,
    undo: _undo,
    redo: _redo,
    closeHistoryGroup: _closeHistoryGroup,
    getChangesSince: _getChangesSince,
    subscribeChanges: _subscribeChanges,
    getDraftText: _getDraftText,
    ...older
  } = lease;
  return older as MarkdownPersistenceLease;
}

type StandInBehaviour = Partial<
  Pick<
    MarkdownViewParticipant,
    "holdReason" | "shownVersion" | "prepare" | "captureAnchor" | "activate"
  >
>;

function RenderedStandIn(props: {
  binding: MarkdownViewBinding;
  lease: MarkdownPersistenceLease;
  behaviour: StandInBehaviour;
  /** The view it stands in for; Rendered unless given. */
  register?: "rendered" | "source";
}) {
  const { binding, lease, behaviour, register = "rendered" } = props;
  useEffect(
    () =>
      binding.viewSwitch.register(register, {
        isComposing: () => false,
        holdReason: () => null,
        shownVersion: () => lease.getSnapshot().editVersion,
        prepare: () => true,
        captureAnchor: () => null,
        activate: () => {},
        deactivate: () => {},
        ...behaviour,
      }),
    [binding, lease, behaviour, register],
  );
  return <div data-testid={`${register}-stand-in`} />;
}

async function renderPaired(
  name: string,
  source: string,
  options: {
    readonly older?: boolean;
    readonly rendered?: StandInBehaviour;
    readonly wordWrap?: boolean;
  } = {},
): Promise<{
  lease: MarkdownPersistenceLease;
  viewSwitch: () => MarkdownViewSwitch;
  [Symbol.asyncDispose]: () => PromiseLike<void>;
}> {
  const acquired = acquire(name, source);
  const { target } = acquired;
  const lease = options.older ? olderLease(acquired.lease) : acquired.lease;
  const behaviour = options.rendered ?? {};
  let handle: MarkdownViewSwitch | null = null;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:500px";
  const screen = await render(
    <MarkdownPairedViews
      persistence={lease}
      requested="rendered"
      revealRequestId={0}
      revealLine={null}
      onActivated={() => {}}
      onSwitch={(next) => {
        handle = next;
      }}
      rendered={(binding) => (
        <RenderedStandIn binding={binding} lease={lease} behaviour={behaviour} />
      )}
      source={(binding) => (
        <MarkdownSourceSurface
          persistence={lease}
          viewBinding={binding}
          {...target}
          composerDraftTarget={{
            environmentId: target.environmentId,
            threadId: ThreadId.make(`paired-${name}`),
          }}
          resolvedTheme="light"
          revealRequestId={0}
          wordWrap={options.wordWrap ?? false}
          onPostRender={() => {}}
        />
      )}
    />,
    { container: host, router: false },
  );
  const viewSwitch = () => {
    if (handle === null) throw new Error("The paired views gave no switch.");
    return handle;
  };
  return {
    lease,
    viewSwitch,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      acquired.lease.release();
    },
  };
}

async function show(
  viewSwitch: MarkdownViewSwitch,
  kind: "rendered" | "source",
  options?: MarkdownViewRequestOptions,
) {
  viewSwitch.request(kind, options);
  await expect
    .poll(() => viewSwitch.getState())
    .toMatchObject({
      active: kind,
      status: { kind: "idle" },
    });
}

/** What the rendered view does to the document: one step of the shared history. */
function renderedEdit(lease: MarkdownPersistenceLease, start: number, end: number, text: string) {
  const outcome = lease.applyEdit({
    basedOnVersion: lease.getSnapshot().editVersion,
    patches: [{ start, end, replacement: text }],
    origin: "rendered",
    history: "new",
  });
  expect(outcome.accepted).toBe(true);
}

function sourceEditor() {
  return page.getByRole("textbox");
}

/** The text the Source editor shows, read from the editor itself. */
function shownText() {
  return sourceEditor().element().textContent ?? "";
}

/**
 * Types `keys` as one burst, as a writer does: the history clock stands still
 * until the document has them, so a slow machine cannot split the word.
 */
async function typeInOneBurst(lease: MarkdownPersistenceLease, keys: string, expected: string) {
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  await userEvent.keyboard(keys);
  await expect.poll(() => lease.getSnapshot().draftSource).toBe(expected);
}

/** Mod+Z (Shift for redo) as a non-Latin layout sends it: the typed letter is not "z". */
function hebrewHistoryKey(shiftKey: boolean) {
  const mac = /Mac/u.test(navigator.platform);
  const target = (document.activeElement?.shadowRoot?.activeElement ??
    document.activeElement) as HTMLElement;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ז",
      code: "KeyZ",
      keyCode: 90,
      ctrlKey: !mac,
      metaKey: mac,
      shiftKey,
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
}

function historyInput(inputType: "historyUndo" | "historyRedo") {
  // What the Edit menu's Undo and Redo send to the focused editable.
  sourceEditor()
    .element()
    .dispatchEvent(
      new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true, composed: true }),
    );
}

describe("paired Markdown Source view", () => {
  it("takes Rendered edits in place in a document over 256 KB after typing in Source", async () => {
    const line = "A sentence long enough to make a large document quickly.\n";
    const tail = line.repeat(Math.ceil(300_000 / line.length));
    await using screen = await renderPaired("large", `# Title\n\n${tail}`);
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    const editor = sourceEditor();
    const content = editor.element();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}");
    await userEvent.keyboard(" one");
    await expect.poll(() => lease.getSnapshot().draftSource.startsWith("# Title one\n")).toBe(true);

    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 2, 7, "Heading");
    await show(screen.viewSwitch(), "source");

    // Shown in place: the same editor, no reload, and the next keystroke lands where it is.
    expect(sourceEditor().element()).toBe(content);
    await expect.poll(shownText).toMatch(/# Heading one/);
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}!");
    await expect
      .poll(() => lease.getSnapshot().draftSource.startsWith("# Heading one!\n"))
      .toBe(true);
    expect(lease.getSnapshot().draftSource.length).toBe(`# Heading one!\n\n${tail}`.length);
  });

  it("keeps the caret between two separate Rendered edits when it catches up", async () => {
    await using screen = await renderPaired("between", "alpha\r\nbeta\ngamma\r\n");
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    const editor = sourceEditor();
    await userEvent.click(editor);
    // The caret after "be", on the second line.
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{ArrowDown}{Home}");
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");

    // Rendered changes the text before the caret and after it, two separate edits.
    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 0, 0, "X");
    renderedEdit(lease, 18, 18, "Z");
    expect(lease.getSnapshot().draftSource).toBe("Xalpha\r\nbeta\ngammaZ\r\n");
    await show(screen.viewSwitch(), "source");
    await expect.poll(shownText).toMatch(/gammaZ/);

    // No click, which would place the caret anew: the next key lands where it was, every line
    // ending kept. (A switch by a call, not a gesture, leaves focus to the test.)
    editor.element().focus();
    await userEvent.keyboard("!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("Xalpha\r\nbe!ta\ngammaZ\r\n");
  });

  it("undoes Source and Rendered edits of the same text as one history, byte for byte", async () => {
    // Mixed line endings: Source undo and redo must give them back exactly.
    const original = "alpha\r\nbeta\ngamma\r\n";
    await using screen = await renderPaired("overlap", original);
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    const editor = sourceEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}");
    await typeInOneBurst(lease, "!!", "alpha!!\r\nbeta\ngamma\r\n");

    // Rendered rewrites the very text Source just typed.
    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 0, 7, "ALPHA?");
    await show(screen.viewSwitch(), "source");
    await expect.poll(shownText).toMatch(/ALPHA\?/);

    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha!!\r\nbeta\ngamma\r\n");
    await expect.poll(shownText).toMatch(/alpha!!/);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(original);
    await expect.poll(shownText).not.toMatch(/alpha!!/);
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha!!\r\nbeta\ngamma\r\n");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("ALPHA?\r\nbeta\ngamma\r\n");
    await expect.poll(shownText).toMatch(/ALPHA\?/);

    // Typing after the history steps still keeps every line ending as it is.
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}x");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("ALPHA?\r\nbeta\ngamma\r\nx");
  });

  it("takes undo and redo keys from a Hebrew keyboard layout", async () => {
    await using screen = await renderPaired("hebrew-keys", "Alpha\n");
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    await userEvent.click(sourceEditor());
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}");
    await typeInOneBurst(lease, "XY", "AlphaXY\n");
    hebrewHistoryKey(false);
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("Alpha\n");
    await expect.poll(shownText).not.toMatch(/XY/);
    hebrewHistoryKey(true);
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("AlphaXY\n");
    await expect.poll(shownText).toMatch(/AlphaXY/);
  });

  it("takes the Edit menu's Undo and Redo into the document's history", async () => {
    await using screen = await renderPaired("menu", "first\nsecond\n");
    const { lease } = screen;
    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 0, 5, "FIRST");
    await show(screen.viewSwitch(), "source");
    const editor = sourceEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}");
    await typeInOneBurst(lease, "third", "FIRST\nsecond\nthird");

    historyInput("historyUndo");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("FIRST\nsecond\n");
    historyInput("historyUndo");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("first\nsecond\n");
    await expect.poll(shownText).toMatch(/first/);
    historyInput("historyRedo");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("FIRST\nsecond\n");
    await expect.poll(shownText).toMatch(/FIRST/);
    expect(lease.getSnapshot().canRedo).toBe(true);
  });

  it("leaves undo to Rendered while Source is dormant", async () => {
    await using screen = await renderPaired("dormant", "text\n");
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    // A dormant pane is hidden from assistive technology, so its editor is found while shown.
    const content = sourceEditor().element();
    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 0, 4, "TEXT");
    // The dormant pane is inert; a stray history input aimed at it changes nothing.
    content.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyUndo",
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(lease.getSnapshot().draftSource).toBe("TEXT\n");
    expect(lease.getSnapshot().canUndo).toBe(true);
  });
});

/** Long documents whose lines wrap in Source, one kind of Markdown each, with numbered lines. */
const WRAPPED_DOCUMENTS = {
  prose: (n: number) => `L${n} ${"words that wrap across the width of the view ".repeat(5)}`,
  Hebrew: (n: number) => `L${n} ${"שלום עולם, זו שורה ארוכה שנגלשת לרוחב התצוגה ".repeat(5)}`,
  references: (n: number) =>
    `[ref-${n}]: https://example.com/a/rather/long/path/${n} "Reference ${n}, titled at length so it wraps in the view"`,
  tables: (n: number) => `| L${n} | ${"cell text ".repeat(9)} | ${"more cell text ".repeat(6)} |`,
} as const;
type WrappedKind = keyof typeof WRAPPED_DOCUMENTS;
const WRAPPED_KINDS = Object.keys(WRAPPED_DOCUMENTS) as WrappedKind[];

function wrappedDocument(kind: WrappedKind) {
  const lines = Array.from({ length: 400 }, (_, n) => WRAPPED_DOCUMENTS[kind](n));
  if (kind === "tables") lines.splice(0, 2, "| a | b | c |", "| --- | --- | --- |");
  const lineStart = (line: number) =>
    lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, 0);
  return { source: `${lines.join("\n")}\n`, lineStart };
}

function sourceViewport(): HTMLElement {
  const viewport = document.querySelector<HTMLElement>(".file-preview-virtualizer");
  if (viewport === null) throw new Error("The Source view has no viewport.");
  return viewport;
}

/** Where the 0-based `line` starts, from the top of Source's viewport; null while not drawn. */
function lineOffset(line: number): number | null {
  const viewport = sourceViewport();
  const row = viewport
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>(`[data-line="${line + 1}"]`);
  if (!row) return null;
  return Math.round(row.getBoundingClientRect().top - viewport.getBoundingClientRect().top);
}

/** The whole of the 0-based `line` is in Source's viewport. */
function lineInView(line: number): boolean {
  const viewport = sourceViewport();
  const row = viewport
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>(`[data-line="${line + 1}"]`);
  if (!row) return false;
  const bounds = viewport.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  return rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
}

/** The whole of `text`, as Source draws it, is in Source's viewport. */
function textInView(text: string): boolean {
  const viewport = sourceViewport();
  const root = viewport.querySelector("diffs-container")?.shadowRoot;
  if (!root) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(text) ?? -1;
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    const rect = range.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    return rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
  }
  return false;
}

/** Line 10 wraps far taller than the view (some 2500px), with a word at its start and middle. */
const TALL_LINE_SOURCE = [
  ...Array.from({ length: 10 }, (_, n) => `L${n}`),
  `FIRSTMARK ${"filler words ".repeat(500)}MIDMARK ${"tail words ".repeat(500)}`,
  ...Array.from({ length: 40 }, (_, n) => `L${n + 11}`),
  "",
].join("\n");

describe("where Source opens from Rendered", () => {
  it.each(["keydown", "beforeinput", "pointerdown", "wheel", "touchstart", "switch"])(
    "stops only the outstanding placement on %s",
    async (action) => {
      const { source, lineStart } = wrappedDocument("prose");
      const anchor = {
        selection: { anchor: lineStart(280), head: lineStart(280) },
        caretVisible: true,
        top: { sourceOffset: lineStart(300), pixelOffset: -8 },
      };
      await using screen = await renderPaired(`interrupt-${action}`, source, {
        wordWrap: true,
        rendered: { captureAnchor: () => anchor },
      });
      // Hold the scroll open until we deliver the input. No timing dependency on frame rate.
      using scroll = vi
        .spyOn(VirtualizedFile.prototype, "scrollToLine")
        .mockImplementation(() => {});
      using cancel = vi.spyOn(VirtualizedFile.prototype, "cancelScroll");
      await show(screen.viewSwitch(), "source");
      const request = scroll.mock.calls.find(([line]) => line === 301);
      if (!request) throw new Error("Expected an outstanding top-line placement.");
      if (action === "switch") await show(screen.viewSwitch(), "rendered");
      else {
        const event =
          action === "keydown"
            ? new KeyboardEvent("keydown", { key: "x", bubbles: true })
            : new Event(action, { bubbles: true });
        const target =
          action === "keydown" || action === "beforeinput"
            ? document.activeElement
            : sourceViewport();
        if (!target || !sourceViewport().contains(target))
          throw new Error("Expected Source focus.");
        target.dispatchEvent(event);
      }
      expect(cancel).toHaveBeenCalledWith(request[2]);
      request[2]("settled");
      expect(scroll.mock.calls.some(([line]) => line === 281)).toBe(false);
    },
  );

  it.each([
    { where: "below", pixelOffset: 0 },
    { where: "above", pixelOffset: -1800 },
  ])(
    "shows the caret Rendered showed $where the screen, on a line taller than the view",
    async ({ where, pixelOffset }) => {
      const caret = TALL_LINE_SOURCE.indexOf("MIDMARK") + 3;
      const anchor: MarkdownViewAnchor = {
        selection: { anchor: caret, head: caret },
        top: { sourceOffset: TALL_LINE_SOURCE.indexOf("FIRSTMARK"), pixelOffset },
        caretVisible: true,
      };
      await using screen = await renderPaired(`tall-${where}`, TALL_LINE_SOURCE, {
        wordWrap: true,
        rendered: { captureAnchor: () => anchor },
      });
      await show(screen.viewSwitch(), "source");
      await expect.poll(() => textInView("MIDMARK")).toBe(true);
    },
  );

  it("shows the caret Rendered showed when it had no first line, without taking focus", async () => {
    const { source, lineStart } = wrappedDocument("prose");
    const caret = lineStart(320) + 30;
    const anchor: MarkdownViewAnchor = {
      selection: { anchor: caret, head: caret },
      top: null,
      caretVisible: true,
    };
    await using screen = await renderPaired("no-top", source, {
      wordWrap: true,
      rendered: { captureAnchor: () => anchor },
    });
    await show(screen.viewSwitch(), "source", { focus: false });
    await expect.poll(() => lineInView(320)).toBe(true);
    expect(sourceViewport().contains(document.activeElement)).toBe(false);
  });

  it.each(WRAPPED_KINDS)(
    "puts Rendered's first line at the same height in wrapped %s",
    async (kind) => {
      const { source, lineStart } = wrappedDocument(kind);
      const top = { sourceOffset: lineStart(300), pixelOffset: -7 };
      await using screen = await renderPaired(`top-${kind}`, source, {
        wordWrap: true,
        rendered: { captureAnchor: () => ({ selection: null, top }) },
      });
      await show(screen.viewSwitch(), "source");
      await expect.poll(() => lineOffset(300)).toBe(-7);
    },
  );

  it("puts Rendered's first line at the same height far into a long unwrapped document", async () => {
    const lines = Array.from({ length: 6000 }, (_, n) => `L${n} dense line`);
    const lineStart = (line: number) =>
      lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, 0);
    const top = { sourceOffset: lineStart(5000), pixelOffset: 13 };
    await using screen = await renderPaired("top-dense", `${lines.join("\n")}\n`, {
      rendered: { captureAnchor: () => ({ selection: null, top }) },
    });
    await show(screen.viewSwitch(), "source");
    await expect.poll(() => lineOffset(5000)).toBe(13);
  });

  it.each(WRAPPED_KINDS.flatMap((kind) => [[kind, 315] as const, [kind, 320] as const]))(
    "shows the caret Rendered showed below its first line in wrapped %s, at line %i",
    async (kind, caretLine) => {
      const { source, lineStart } = wrappedDocument(kind);
      const caret = lineStart(caretLine) + 30;
      const anchor: MarkdownViewAnchor = {
        selection: { anchor: caret, head: caret },
        top: { sourceOffset: lineStart(300), pixelOffset: 0 },
        caretVisible: true,
      };
      await using screen = await renderPaired(`caret-${kind}-${caretLine}`, source, {
        wordWrap: true,
        rendered: { captureAnchor: () => anchor },
      });
      await show(screen.viewSwitch(), "source");
      await expect.poll(() => lineInView(caretLine)).toBe(true);
    },
  );

  it.each(WRAPPED_KINDS)(
    "leaves a caret the writer scrolled away from out of view in wrapped %s",
    async (kind) => {
      const { source, lineStart } = wrappedDocument(kind);
      // Near the start, both lines are drawn from the first frame: a reveal would move the view at once.
      const caret = lineStart(16) + 30;
      const anchor: MarkdownViewAnchor = {
        selection: { anchor: caret, head: caret },
        top: { sourceOffset: lineStart(2), pixelOffset: 0 },
        caretVisible: false,
      };
      await using screen = await renderPaired(`away-${kind}`, source, {
        wordWrap: true,
        rendered: { captureAnchor: () => anchor },
      });
      await show(screen.viewSwitch(), "source");
      await expect.poll(() => lineOffset(2)).toBe(0);
      expect(lineOffset(16)).not.toBeNull();
      expect(lineInView(16)).toBe(false);
    },
  );

  it("tells Rendered a caret below the screen on a line taller than the view was not seen", async () => {
    const caret = TALL_LINE_SOURCE.indexOf("MIDMARK") + 3;
    const anchor: MarkdownViewAnchor = {
      selection: { anchor: caret, head: caret },
      top: { sourceOffset: TALL_LINE_SOURCE.indexOf("FIRSTMARK"), pixelOffset: 0 },
      caretVisible: false,
    };
    const activate = vi.fn<MarkdownViewParticipant["activate"]>();
    await using screen = await renderPaired("tall-unseen", TALL_LINE_SOURCE, {
      wordWrap: true,
      rendered: { captureAnchor: () => anchor, activate },
    });
    await show(screen.viewSwitch(), "source");
    await expect.poll(() => textInView("FIRSTMARK")).toBe(true);
    expect(textInView("MIDMARK")).toBe(false);
    await show(screen.viewSwitch(), "rendered");
    expect(activate.mock.lastCall?.[0]).toEqual({ ...anchor, top: expect.anything() });
  });

  it("tells Rendered whether the writer could see Source's caret", async () => {
    const { source, lineStart } = wrappedDocument("prose");
    const caret = lineStart(320) + 30;
    const anchor: MarkdownViewAnchor = {
      selection: { anchor: caret, head: caret },
      top: { sourceOffset: lineStart(300), pixelOffset: 0 },
      caretVisible: true,
    };
    const activate = vi.fn<MarkdownViewParticipant["activate"]>();
    await using screen = await renderPaired("caret-visible", source, {
      wordWrap: true,
      rendered: { captureAnchor: () => anchor, activate },
    });
    await show(screen.viewSwitch(), "source");
    await expect.poll(() => lineInView(320)).toBe(true);
    await show(screen.viewSwitch(), "rendered");
    expect(activate.mock.lastCall?.[0]).toEqual({
      selection: { anchor: caret, head: caret },
      top: expect.anything(),
      caretVisible: true,
    });

    await show(screen.viewSwitch(), "source");
    await expect.poll(() => lineInView(320)).toBe(true);
    sourceViewport().scrollTop = 0;
    await expect.poll(() => lineOffset(0)).not.toBeNull();
    await show(screen.viewSwitch(), "rendered");
    expect(activate.mock.lastCall?.[0]).toEqual({
      selection: { anchor: caret, head: caret },
      top: { sourceOffset: 0, pixelOffset: lineOffset(0) },
      caretVisible: false,
    });
  });
});

describe("the lease the paired views read", () => {
  it("reads the lease as rendered now, after it was replaced", async () => {
    const first = acquire("lease-first", "first\n");
    const second = acquire("lease-second", "second\n");
    const prepared: string[] = [];
    let handle: MarkdownViewSwitch | null = null;
    const views = (lease: MarkdownPersistenceLease) => (
      <MarkdownPairedViews
        persistence={lease}
        requested="rendered"
        revealRequestId={0}
        revealLine={null}
        onActivated={() => {}}
        onSwitch={(next) => {
          handle = next;
        }}
        rendered={(binding) => <RenderedStandIn binding={binding} lease={lease} behaviour={{}} />}
        source={(binding) => (
          <RenderedStandIn
            binding={{ ...binding, kind: "source" }}
            lease={lease}
            behaviour={{
              shownVersion: () => null,
              prepare: (target) => {
                prepared.push(target.source);
                return false;
              },
            }}
            register="source"
          />
        )}
      />
    );
    await using screen = await render(views(first.lease), { router: false });
    await screen.rerender(views(second.lease));
    const viewSwitch = handle as MarkdownViewSwitch | null;
    expect(viewSwitch).not.toBeNull();
    viewSwitch!.request("source");
    await expect.poll(() => prepared).toEqual(["second\n"]);
    first.lease.release();
    second.lease.release();
  });
});

describe("a dormant Source view", () => {
  /** Paired views on a Rendered stand-in and the real Source, counting Source's attachments. */
  async function renderDormant(name: string, source: string) {
    const { lease, target } = acquire(name, source);
    const attachments = { count: 0, detached: 0, onAttach: (_count: number) => {} };
    let handle: MarkdownViewSwitch | null = null;
    const host = document.createElement("div");
    host.style.cssText = "display:flex;width:800px;height:500px";
    const views = () => (
      <MarkdownPairedViews
        persistence={lease}
        requested="rendered"
        revealRequestId={0}
        revealLine={null}
        onActivated={() => {}}
        onSwitch={(next) => {
          handle = next;
        }}
        rendered={(binding) => <RenderedStandIn binding={binding} lease={lease} behaviour={{}} />}
        source={(binding) => (
          <MarkdownSourceSurface
            persistence={lease}
            viewBinding={binding}
            {...target}
            composerDraftTarget={{
              environmentId: target.environmentId,
              threadId: ThreadId.make(name),
            }}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
            onEditorChange={(editor) => {
              if (editor === null) {
                attachments.detached += 1;
                return;
              }
              attachments.count += 1;
              attachments.onAttach(attachments.count);
            }}
          />
        )}
      />
    );
    const screen = await render(views(), { container: host, router: false });
    const viewSwitch = () => {
      if (handle === null) throw new Error("The paired views gave no switch.");
      return handle;
    };
    return {
      lease,
      attachments,
      viewSwitch,
      [Symbol.asyncDispose]: async () => {
        await screen[Symbol.asyncDispose]();
        lease.release();
      },
    };
  }

  it("attaches once when the document changes while it mounts, and then opens", async () => {
    await using screen = await renderDormant("attach-once", "alpha");
    const { lease, attachments } = screen;
    // Rendered's edit is accepted while the dormant Source attaches.
    attachments.onAttach = (count) => {
      if (count === 1) renderedEdit(lease, 5, 5, " b");
    };
    screen.viewSwitch().prewarm("source");
    await expect.poll(() => attachments.count).toBeGreaterThan(0);
    // A dormant view never reloads to the text it showed before: it stays attached, and opens.
    await show(screen.viewSwitch(), "source");
    await expect.poll(shownText).toBe("alpha b");
    expect(attachments.count).toBe(1);
    await userEvent.click(sourceEditor());
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha b!");
  });

  it("stays quiet when it attaches anew after Rendered's edits, and takes the first key", async () => {
    await using screen = await renderDormant("reattach", "alpha");
    const { lease, attachments } = screen;
    // Source had input and typed, then Rendered took over and changed the text, undo included.
    await show(screen.viewSwitch(), "source");
    await userEvent.click(sourceEditor());
    await typeInOneBurst(lease, "{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}1", "alpha1");
    await show(screen.viewSwitch(), "rendered");
    renderedEdit(lease, 0, 0, "X");
    renderedEdit(lease, 6, 6, " beta");
    expect(lease.undo({ origin: "rendered" }).applied).toBe(true);
    expect(lease.getSnapshot().draftSource).toBe("Xalpha1");
    const before = attachments.count;
    // The dormant editor is attached anew: Rendered held an edit it could not save (editing
    // stops, the editor detaches), then let it go.
    const owner = {};
    expect(lease.retainPendingInput({ message: "Held.", payload: null }, owner)).toBe(true);
    await expect.poll(() => attachments.detached).toBe(1);
    expect(lease.retainPendingInput(null, owner)).toBe(true);
    await expect.poll(() => attachments.count).toBeGreaterThan(before);
    const reattached = attachments.count;
    await show(screen.viewSwitch(), "source");
    await expect.poll(shownText).toBe("Xalpha1");
    // No churn: nothing attached again while it was dormant or as it opened.
    expect(attachments.count).toBe(reattached);
    sourceEditor().element().focus();
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("Xalpha1!");
    expect(attachments.count).toBe(reattached);
  });
});

describe("a line reveal Rendered holds back", () => {
  it.each(["dismissed", "released"] as const)(
    "tells the panel Rendered kept input once the reveal is %s",
    async (ending) => {
      const { lease, target } = acquire(`held-reveal-${ending}`, "one\ntwo\n");
      let reason: string | null = "Rendered holds an edit it could not apply.";
      const behaviour: StandInBehaviour = { holdReason: () => reason };
      const activated: string[] = [];
      let handle: MarkdownViewSwitch | null = null;
      const views = (reveal: boolean) => (
        <MarkdownPairedViews
          persistence={lease}
          requested={reveal ? "source" : "rendered"}
          revealRequestId={reveal ? 1 : 0}
          revealLine={reveal ? 2 : null}
          onActivated={(kind) => activated.push(kind)}
          onSwitch={(next) => {
            handle = next;
          }}
          rendered={(binding) => (
            <RenderedStandIn binding={binding} lease={lease} behaviour={behaviour} />
          )}
          source={(binding) => (
            <MarkdownSourceSurface
              persistence={lease}
              viewBinding={binding}
              {...target}
              composerDraftTarget={{
                environmentId: target.environmentId,
                threadId: ThreadId.make(`held-reveal-${ending}`),
              }}
              resolvedTheme="light"
              revealRequestId={0}
              wordWrap={false}
              onPostRender={() => {}}
            />
          )}
        />
      );
      await using screen = await render(views(false), { router: false });
      await screen.rerender(views(true));
      const viewSwitch = handle as MarkdownViewSwitch | null;
      expect(viewSwitch?.getState()).toMatchObject({
        active: "rendered",
        status: { kind: "held", target: "source" },
      });
      expect(activated).toEqual([]);
      if (ending === "dismissed") viewSwitch!.cancel();
      else {
        reason = null;
        renderedEdit(lease, 0, 0, "zero\n");
      }
      expect(viewSwitch?.getState()).toMatchObject({
        active: "rendered",
        status: { kind: "idle" },
      });
      expect(activated).toEqual(["rendered"]);
      lease.release();
    },
  );
});

describe("a lease from older code (kept across a hot reload)", () => {
  it("edits, switches and takes undo keys without the shared history", async () => {
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error);
    window.addEventListener("error", onError);
    try {
      await using screen = await renderPaired("older", "plain\n", { older: true });
      const { lease } = screen;
      expect(leaseSharesHistory(lease)).toBe(false);
      await show(screen.viewSwitch(), "source");
      const editor = sourceEditor();
      await userEvent.click(editor);
      // Edits go through `change`, the path older leases have.
      await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}more");
      await expect.poll(() => lease.getSnapshot().draftSource).toBe("plain\nmore");
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      historyInput("historyUndo");
      await show(screen.viewSwitch(), "rendered");
      await show(screen.viewSwitch(), "source");
      await userEvent.click(editor);
      await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}!");
      await expect.poll(() => lease.getSnapshot().draftSource).toMatch(/!$/);
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
    }
  });
});

describe("unpaired Markdown Source", () => {
  it("keeps the editor's own undo", async () => {
    const { target, lease } = acquire("unpaired", "plain\n");
    const host = document.createElement("div");
    host.style.cssText = "display:flex;width:800px;height:500px";
    await using _screen = await render(
      <MarkdownSourceSurface
        persistence={lease}
        {...target}
        composerDraftTarget={{
          environmentId: target.environmentId,
          threadId: ThreadId.make("unpaired"),
        }}
        resolvedTheme="light"
        revealRequestId={0}
        wordWrap={false}
        onPostRender={() => {}}
      />,
      { container: host, router: false },
    );
    const editor = sourceEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}more");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("plain\nmore");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("plain\n");
  });

  it("shows a slow preparation after a moment, keeps Source typing, and Stop gives it up", async () => {
    let signal: AbortSignal | null = null;
    await using screen = await renderPaired("slow", "alpha\n", {
      rendered: {
        // Rendered is behind and never finishes preparing on its own.
        shownVersion: () => null,
        prepare: (_target, abort) => {
          signal = abort;
          return new Promise<boolean>(() => {});
        },
      },
    });
    const { lease } = screen;
    await show(screen.viewSwitch(), "source");
    const editor = sourceEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowDown}{/ControlOrMeta}");
    screen.viewSwitch().request("rendered");
    expect(screen.viewSwitch().getState().status).toMatchObject({ kind: "preparing" });
    // Nothing shows at first: a preparation this short would only flash.
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    const stop = page.getByRole("button", { name: "Stop" });
    await expect.element(stop).toBeVisible();
    await expect
      .poll(() => document.querySelector("[data-markdown-switch-announcement]")?.textContent)
      .toBe("Opening rendered markdown…");
    // Source keeps taking input while Rendered prepares.
    await userEvent.keyboard("x");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha\nx");
    expect(screen.viewSwitch().getState().active).toBe("source");
    // Pressed with the pointer, Stop leaves focus and the caret in Source.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    stop.element().dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    // Reached from the keyboard, it hands focus back to Source at its caret.
    (stop.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "source",
      status: { kind: "idle" },
    });
    expect(signal!.aborted).toBe(true);
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    expect(document.querySelector("[data-markdown-switch-announcement]")?.textContent).toBe("");
    // The writer is back where they were typing.
    await userEvent.keyboard("y");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha\nxy");
  });

  it("shows nothing for a preparation that finishes quickly", async () => {
    let finish: ((ready: boolean) => void) | null = null;
    await using screen = await renderPaired("quick", "alpha\n", {
      rendered: {
        shownVersion: () => (finish === null ? null : screen.lease.getSnapshot().editVersion),
        prepare: () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      },
    });
    await show(screen.viewSwitch(), "source");
    const shown: Element[] = [];
    const observer = new MutationObserver(() => {
      const status = document.querySelector("[data-markdown-switch-status]");
      if (status) shown.push(status);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      screen.viewSwitch().request("rendered");
      await expect.poll(() => finish).not.toBeNull();
      finish!(true);
      await expect.poll(() => screen.viewSwitch().getState().active).toBe("rendered");
      await expect.poll(() => screen.viewSwitch().getState().status.kind).toBe("idle");
    } finally {
      observer.disconnect();
    }
    expect(shown).toEqual([]);
  });

  it("leaves a held switch to the document's own notice", async () => {
    await using screen = await renderPaired("held", "alpha\n", {
      rendered: { holdReason: () => "Finish the edit first." },
    });
    expect(screen.viewSwitch().request("source")).toBe("held");
    expect(screen.viewSwitch().getState().active).toBe("rendered");
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    expect(page.getByRole("alert").query()).toBeNull();
    expect(document.body.textContent).not.toContain("Finish the edit first.");
  });
});
