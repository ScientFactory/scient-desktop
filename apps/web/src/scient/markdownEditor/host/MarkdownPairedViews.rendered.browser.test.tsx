import { render } from "../../../../test/render";
import "../../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { isMacKeyboard } from "~/scient/keyboard/keys";
import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";

import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import {
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import type { MarkdownLedgerParser } from "../parsing/markdownLedgerWorker";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { scientMarkdownSchema } from "../prosemirror/schema";
import { ScientMarkdownEditorView, type ScientMarkdownUploadedImage } from "../prosemirror/view";
import { MarkdownPairedViews } from "./MarkdownPairedViews";
import type { MarkdownViewKind, MarkdownViewSwitch } from "./markdownViewSwitch";
import {
  longParagraph,
  REFUSED_MARKER,
  refusingLedgerParser,
} from "./refusingLedgerParser.testkit";
import type { UploadedImagePlacement } from "./uploadedImagePlacement";

/** Both real views of one document: the rich editor and the Pierre source editor. */

/** Errors and rejections nobody caught while the test ran. */
function watchUncaught() {
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.error);
  const onRejection = (event: PromiseRejectionEvent) => errors.push(event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return {
    errors,
    [Symbol.dispose]: () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    },
  };
}

/** Over the length the rich view parses on the main thread: a heading and 300 paragraphs. */
function longDocument(title: string, word = "Paragraph"): string {
  const paragraphs = Array.from(
    { length: 300 },
    (_, i) => `${word} ${i} carries enough words to make the document long quickly.`,
  );
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n`;
}

/** Text Rendered's whole-text parser refuses, when it is `refusingLedgerParser`'s. */
const UNRENDERABLE = `${longParagraph()} ${REFUSED_MARKER}`;

async function renderPaired(
  name: string,
  source: string,
  initial: MarkdownViewKind,
  options: {
    readonly uploadImage?: (file: File) => Promise<ScientMarkdownUploadedImage>;
    readonly onImageUploadFailure?: (error: unknown, placement?: UploadedImagePlacement) => void;
    readonly ledgerParser?: MarkdownLedgerParser;
  } = {},
) {
  const target = {
    environmentId: EnvironmentId.make(`paired-rich-${name}`),
    cwd: `/paired-rich-${name}`,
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
  const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
  let handle: MarkdownViewSwitch | null = null;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:500px";
  const screen = await render(
    <MarkdownPairedViews
      persistence={lease}
      requested={initial}
      revealRequestId={0}
      revealLine={null}
      onActivated={() => {}}
      onSwitch={(next) => {
        handle = next;
      }}
      rendered={(binding) => (
        <ScientMarkdownWorkspaceSurface
          persistence={lease}
          viewBinding={binding}
          ariaLabel="Rendered notes"
          {...(options.uploadImage ? { uploadImage: options.uploadImage } : {})}
          {...(options.onImageUploadFailure
            ? { onImageUploadFailure: options.onImageUploadFailure }
            : {})}
          {...(options.ledgerParser ? { ledgerParser: options.ledgerParser } : {})}
        />
      )}
      source={(binding) => (
        <MarkdownSourceSurface
          persistence={lease}
          viewBinding={binding}
          {...target}
          composerDraftTarget={{
            environmentId: target.environmentId,
            threadId: ThreadId.make(`paired-rich-${name}`),
          }}
          resolvedTheme="light"
          revealRequestId={0}
          wordWrap={false}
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
  const rich = () =>
    (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    ) ?? null;
  return {
    lease,
    viewSwitch,
    rich,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      lease.release();
      mount.mockRestore();
    },
  };
}

/** One more open document, its own registry and lease, for views outside the pair. */
function openDocument(name: string, source: string) {
  const target = {
    environmentId: EnvironmentId.make(`other-rich-${name}`),
    cwd: `/other-rich-${name}`,
    relativePath: "other.md",
  };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async () => ({ revision: "written" }),
      read: async () => ({ source, revision: "initial" }),
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  return registry.acquire(target, {
    relativePath: target.relativePath,
    contents: source,
    revision: "initial",
    byteLength: source.length,
    truncated: false,
  })!;
}

/** A Rendered view on its own (not paired with Source) of an open document. */
async function renderRendered(lease: MarkdownPersistenceLease, ariaLabel: string) {
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:300px";
  const screen = await render(
    <ScientMarkdownWorkspaceSurface persistence={lease} ariaLabel={ariaLabel} />,
    { container: host, router: false },
  );
  const editor = () => screen.container.querySelector<HTMLElement>(".ProseMirror");
  await expect.poll(editor).not.toBeNull();
  return { editor: () => editor()!, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

async function show(viewSwitch: MarkdownViewSwitch, kind: MarkdownViewKind) {
  viewSwitch.request(kind);
  await expect
    .poll(() => viewSwitch.getState())
    .toMatchObject({
      active: kind,
      status: { kind: "idle" },
    });
}

function scrollerOf(element: Element): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  throw new Error("The rendered view has no scroller.");
}

/** The browser's find in page (`window.find`); it leaves no selection behind. */
function findInPage(text: string): boolean {
  const found = (window as unknown as { find(text: string): boolean }).find(text);
  window.getSelection()?.removeAllRanges();
  return found;
}

/** Whether `node` is inside `container`, across shadow roots. */
function within(container: Element, node: Node): boolean {
  for (let current: Node | null = node; current;) {
    if (current === container) return true;
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
  }
  return false;
}

/** Everything hit testing finds at the middle of the views' area, topmost first. */
function hitsAtCentre(area: Element): Element[] {
  const box = area.getBoundingClientRect();
  return document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2);
}

/** Every element sequential focus navigation visits from the start of the page. */
async function tabStops(count: number): Promise<Element[]> {
  (document.activeElement as HTMLElement | null)?.blur();
  const visited: Element[] = [];
  for (let step = 0; step < count; step++) {
    await userEvent.tab();
    if (document.activeElement) visited.push(document.activeElement);
  }
  return visited;
}

describe("paired Markdown views with the rich editor", () => {
  it("keeps Source in charge when the text cannot be shown as Rendered, cold", async () => {
    using uncaught = watchUncaught();
    const refusing = refusingLedgerParser();
    await using screen = await renderPaired("cold", UNRENDERABLE, "source", {
      ledgerParser: refusing.parser,
    });
    const { lease } = screen;
    const editor = page.getByRole("textbox");
    await userEvent.click(editor);
    screen.viewSwitch().request("rendered");
    await expect
      .poll(() => screen.viewSwitch().getState().status)
      .toMatchObject({
        kind: "failed",
        target: "rendered",
      });
    expect(refusing.refused).toBe(1);
    expect(screen.viewSwitch().getState().active).toBe("source");
    expect(screen.viewSwitch().getState().mounted.has("rendered")).toBe(false);
    // Source still takes every keystroke, and nothing switches later on its own.
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}x");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(`${UNRENDERABLE}x`);
    // Failed asks nothing more of the views: Rendered stays unmounted until it is asked for.
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "source",
      status: { kind: "failed", target: "rendered" },
    });
    expect(screen.viewSwitch().getState().mounted.has("rendered")).toBe(false);
    expect(uncaught.errors).toEqual([]);
  });

  it("keeps Source in charge when edited text cannot be shown as Rendered, warm", async () => {
    using uncaught = watchUncaught();
    const refusing = refusingLedgerParser();
    await using screen = await renderPaired("warm", longParagraph(), "rendered", {
      ledgerParser: refusing.parser,
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    await show(screen.viewSwitch(), "source");
    const editor = page.getByRole("textbox");
    await userEvent.click(editor);
    // Typed into the long paragraph's end: only a whole-text parse can show it, and it refuses.
    await userEvent.keyboard(`{ControlOrMeta>}{End}{/ControlOrMeta} ${REFUSED_MARKER}`);
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(UNRENDERABLE);
    expect(refusing.refused).toBe(0);
    screen.viewSwitch().request("rendered");
    await expect.poll(() => screen.viewSwitch().getState().status.kind).toBe("failed");
    expect(refusing.refused).toBeGreaterThan(0);
    expect(screen.viewSwitch().getState().active).toBe("source");
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(`${UNRENDERABLE}!`);
    expect(screen.viewSwitch().getState().active).toBe("source");
    expect(uncaught.errors).toEqual([]);
  });

  it("takes every key typed right after switching to Source, at the caret Rendered had", async () => {
    const source = "alpha beta\n\ngamma delta\n";
    using uncaught = watchUncaught();
    await using screen = await renderPaired("keys-to-source", source, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    // Source warm and dormant, as after any earlier visit.
    await show(screen.viewSwitch(), "source");
    await show(screen.viewSwitch(), "rendered");
    const controller = screen.rich()!;
    const view = controller.view!;
    // The caret after "gam" in the second paragraph.
    const paragraph = view.state.doc.child(1);
    const start = view.state.doc.child(0).nodeSize + 1;
    expect(paragraph.textContent).toBe("gamma delta");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 3)));
    view.focus();
    expect(screen.viewSwitch().request("source")).toBe("switched");
    await userEvent.keyboard("abcdefghijklmno");
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toBe("alpha beta\n\ngamabcdefghijklmnoma delta\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("takes every key typed right after switching to Rendered, at the caret Source had", async () => {
    const source = "alpha beta\n\ngamma delta\n";
    using uncaught = watchUncaught();
    await using screen = await renderPaired("keys-to-rendered", source, "source");
    const { lease } = screen;
    const editor = page.getByRole("textbox");
    await userEvent.click(editor);
    // End of the first line.
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}");
    screen.viewSwitch().request("rendered");
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({
        active: "rendered",
        status: { kind: "idle" },
      });
    await userEvent.keyboard("abcdefghijklmno");
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toBe("alpha betaabcdefghijklmno\n\ngamma delta\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("says Rendered cannot show the text, retries it, and lets the writer dismiss it", async () => {
    using uncaught = watchUncaught();
    const refusing = refusingLedgerParser();
    await using screen = await renderPaired("failed-notice", UNRENDERABLE, "source", {
      ledgerParser: refusing.parser,
    });
    const { lease } = screen;
    const editor = page.getByRole("textbox");
    await userEvent.click(editor);
    // Nothing about the switch shows while nothing is pending.
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    screen.viewSwitch().request("rendered");
    const alert = page.getByRole("alert");
    const alertText = () => alert.query()?.textContent ?? "";
    await expect.poll(alertText).toContain("Couldn’t show rendered markdown");
    // The writer reads what happened, not the parser's message or an exception.
    expect(alertText()).not.toMatch(/error|exception|cannot show this text/i);
    expect(refusing.refused).toBe(1);
    await userEvent.click(page.getByRole("button", { name: "Retry" }));
    // Retry parses the text again, and it is refused again.
    await expect.poll(() => refusing.refused).toBe(2);
    await expect.poll(() => screen.viewSwitch().getState().status.kind).toBe("failed");
    await expect.poll(alertText).toContain("Couldn’t show rendered markdown");
    await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "source",
      status: { kind: "idle" },
    });
    // Corrected text: asking again shows Rendered, and the message is gone.
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}fixed");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("fixed");
    await show(screen.viewSwitch(), "rendered");
    expect(screen.rich()?.view?.state.doc.textContent).toBe("fixed");
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    expect(uncaught.errors).toEqual([]);
  });

  it("undoes the last edit of either view from either view, byte for byte", async () => {
    using uncaught = watchUncaught();
    const source = "alpha beta\n\ngamma delta\n";
    await using screen = await renderPaired("one-history", source, "source");
    const { lease } = screen;
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}1");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha beta1\n\ngamma delta\n");
    await show(screen.viewSwitch(), "rendered");
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    expect(document.querySelector("[data-markdown-switch-announcement]")?.textContent).toBe("");
    const view = screen.rich()!.view!;
    view.focus();
    // Rendered's undo takes back the edit made in Source, and its redo brings it back.
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(source);
    expect(view.state.doc.textContent).toBe("alpha betagamma delta");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha beta1\n\ngamma delta\n");
    expect(view.state.doc.textContent).toBe("alpha beta1gamma delta");
    // A Rendered edit, then Source's undo takes back exactly that edit, then the Source edit.
    const end = view.state.doc.child(0).nodeSize - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
    view.focus();
    await userEvent.keyboard("2");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha beta12\n\ngamma delta\n");
    await show(screen.viewSwitch(), "source");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha beta1\n\ngamma delta\n");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(source);
    expect(uncaught.errors).toEqual([]);
  });

  it("undoes and redoes across both views byte for byte, with CRLF and Hebrew", async () => {
    using uncaught = watchUncaught();
    const source = "שלום עולם\r\n\r\nalpha beta\r\n";
    const fromSource = "שלום עולם!\r\n\r\nalpha beta\r\n";
    const fromBoth = "שלום עולם!\r\n\r\nalpha betaש\r\n";
    await using screen = await renderPaired("crlf-hebrew", source, "source");
    const { lease } = screen;
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromSource);
    await show(screen.viewSwitch(), "rendered");
    const view = screen.rich()!.view!;
    expect(view.dom.textContent).toBe("שלום עולם!alpha beta");
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    view.focus();
    await userEvent.keyboard("ש");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromBoth);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromSource);
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromBoth);
    await show(screen.viewSwitch(), "source");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromSource);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(source);
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(fromBoth);
    await show(screen.viewSwitch(), "rendered");
    expect(view.dom.textContent).toBe("שלום עולם!alpha betaש");
    expect(uncaught.errors).toEqual([]);
  });

  // Long texts are parsed in the worker: Source keeps every key while Rendered is prepared.
  it("opens Rendered on a long document off the main thread while Source keeps typing", async () => {
    using uncaught = watchUncaught();
    const source = longDocument("Opening");
    await using screen = await renderPaired("cold-long", source, "source");
    const { lease } = screen;
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}");
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    await userEvent.keyboard("XY");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(`# OpeningXY${source.slice(9)}`);
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    const view = screen.rich()!.view!;
    expect(view.dom.querySelector("h1")?.textContent).toBe("OpeningXY");
    expect(view.state.doc.childCount).toBe(lease.getSnapshot().draftSource.split("\n\n").length);
    expect(uncaught.errors).toEqual([]);
  });

  it("shows a document-wide change made in Source when Rendered is asked for", async () => {
    using uncaught = watchUncaught();
    const source = longDocument("Before");
    await using screen = await renderPaired("warm-long", source, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    await show(screen.viewSwitch(), "source");
    const replaced = longDocument("After", "Section");
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: replaced }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    // Parsed in the worker: the switch waits, Source still takes input.
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    // The view on screen, not only the editor state, shows the new text.
    expect(screen.rich()!.view).toBe(view);
    expect(view.dom.querySelector("h1")?.textContent).toBe("After");
    expect(view.dom.textContent).not.toContain("Paragraph");
    expect(view.dom.textContent).toContain("Section 299");
    expect(uncaught.errors).toEqual([]);
  });

  it("shows the newest text after edits during the parse, and Stop leaves Source in charge", async () => {
    using uncaught = watchUncaught();
    const source = longDocument("Before");
    await using screen = await renderPaired("stale-long", source, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    await show(screen.viewSwitch(), "source");
    const replaceAll = (text: string) => {
      const snapshot = lease.getSnapshot();
      return lease.applyEdit({
        basedOnVersion: snapshot.editVersion,
        patches: [{ start: 0, end: snapshot.draftSource.length, replacement: text }],
        origin: "source",
        history: "new",
      }).accepted;
    };
    // Stop gives the parse up: Source stays in charge and Rendered still shows the old text.
    expect(replaceAll(longDocument("Stopped", "Stopped"))).toBe(true);
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    screen.viewSwitch().cancel();
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "source",
      status: { kind: "idle" },
    });
    expect(view.dom.querySelector("h1")?.textContent).toBe("Before");
    // An edit while the parse runs outdates it; the switch shows the newest text.
    expect(replaceAll(longDocument("First", "First"))).toBe(true);
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    expect(replaceAll(longDocument("Newest", "Newest"))).toBe(true);
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    expect(view.dom.querySelector("h1")?.textContent).toBe("Newest");
    expect(view.dom.textContent).toContain("Newest 299");
    expect(view.dom.textContent).not.toContain("First 1");
    expect(screen.viewSwitch().getState().active).toBe("rendered");
    expect(uncaught.errors).toEqual([]);
  });

  it("undo in Rendered takes back an edit Rendered refused, then the accepted ones", async () => {
    using uncaught = watchUncaught();
    const source = "Result \\(x\n+y\\).\n\nFollowing paragraph.\n";
    const edited = "Result \\(x\n+y\\).\n\nFollowing paragraph!\n";
    await using screen = await renderPaired("refused-undo", source, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const controller = screen.rich()!;
    const view = controller.view!;
    const availability = () => {
      const { canUndo, canRedo } = controller.getSnapshot();
      return { canUndo, canRedo };
    };
    // An accepted edit, then its undo: the document's one history has a redo waiting.
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end - 1, end)));
    view.focus();
    await userEvent.keyboard("!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(edited);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(source);
    await expect.poll(availability).toEqual({ canUndo: false, canRedo: true });
    // A heading cannot hold this line break, so the conversion is kept back for the writer.
    view.dispatch(
      view.state.tr.setBlockType(
        0,
        view.state.doc.firstChild!.nodeSize,
        scientMarkdownSchema.nodes.heading!,
        { level: 2 },
      ),
    );
    expect(controller.session.pendingWriteback).not.toBeNull();
    expect(lease.getPendingInput()).not.toBeNull();
    // Undo takes the kept-back edit back; nothing is redone over it.
    await expect.poll(availability).toEqual({ canUndo: true, canRedo: false });
    view.focus();
    // Some keyboards report lowercase z even with Shift held. A blocked Redo must
    // not fall through to Undo and discard the pending edit.
    const redo = new KeyboardEvent("keydown", {
      key: "z",
      code: "KeyZ",
      shiftKey: true,
      ctrlKey: !isMacKeyboard(),
      metaKey: isMacKeyboard(),
      bubbles: true,
      cancelable: true,
    });
    view.dom.dispatchEvent(redo);
    expect(controller.session.pendingWriteback).not.toBeNull();
    expect(redo.defaultPrevented).toBe(true);
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    expect(lease.getSnapshot().draftSource).toBe(source);
    expect(controller.session.pendingWriteback).not.toBeNull();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => controller.session.pendingWriteback).toBeNull();
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(lease.getPendingInput()).toBeNull();
    // Only the refused edit went: the accepted history is as it was, so redo brings "!" back.
    expect(lease.getSnapshot().draftSource).toBe(source);
    await expect.poll(availability).toEqual({ canUndo: false, canRedo: true });
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(edited);
    expect(view.state.doc.lastChild?.textContent).toBe("Following paragraph!");
    expect(uncaught.errors).toEqual([]);
  });

  it.each(["Xy9", "Ux0"])(
    "takes Source's keys after Rendered's edit was undone back to Source's text (%s)",
    async (typed) => {
      using uncaught = watchUncaught();
      const original = "First paragraph.\n\nSecond paragraph.\n";
      await using screen = await renderPaired(`aba-source-${typed}`, original, "rendered");
      const { lease } = screen;
      await expect.poll(screen.rich).not.toBeNull();
      // Source warm and dormant on the original text, as after the idle prewarm.
      await expect.poll(() => screen.viewSwitch().getState().mounted.has("source")).toBe(true);
      await expect.poll(() => page.getByRole("textbox").query()).not.toBeNull();
      const view = screen.rich()!.view!;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
      view.focus();
      await userEvent.keyboard("Ux0");
      await expect.poll(() => lease.getSnapshot().draftSource).toContain("FirstUx0 paragraph.");
      await expect.poll(() => lease.getSnapshot().baselineSource).toContain("FirstUx0");
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      await expect.poll(() => lease.getSnapshot().draftSource).toBe(original);
      await expect.poll(() => lease.getSnapshot().baselineSource).toBe(original);
      // The same text Source shows, at a newer version: nothing to prepare.
      await show(screen.viewSwitch(), "source");
      await userEvent.click(page.getByRole("textbox"));
      // Where Rendered's undone edit was, after "First".
      await userEvent.keyboard(
        `{ControlOrMeta>}{Home}{/ControlOrMeta}${"{ArrowRight}".repeat(5)}${typed}`,
      );
      const expected = `First${typed} paragraph.\n\nSecond paragraph.\n`;
      await expect.poll(() => lease.getSnapshot().draftSource).toBe(expected);
      // It stays, and it is saved.
      await expect.poll(() => lease.getSnapshot().baselineSource).toBe(expected);
      expect(page.getByRole("textbox").element().textContent).toContain(`First${typed} paragraph.`);
      expect(uncaught.errors).toEqual([]);
    },
  );

  it("takes Rendered's keys after Source's edit was undone back to Rendered's text", async () => {
    using uncaught = watchUncaught();
    const original = "First paragraph.\n\nSecond paragraph.\n";
    await using screen = await renderPaired("aba-rendered", original, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    await show(screen.viewSwitch(), "source");
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}Ux0");
    await expect.poll(() => lease.getSnapshot().baselineSource).toContain("paragraph.Ux0");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(original);
    await expect.poll(() => lease.getSnapshot().baselineSource).toBe(original);
    await show(screen.viewSwitch(), "rendered");
    // It took the accepted document's version and baseline with input, not only its text.
    const accepted = lease.getSnapshot();
    expect(screen.rich()!.session.session).toMatchObject({
      draftSource: original,
      editVersion: accepted.editVersion,
      baselineRevision: accepted.baselineRevision,
    });
    const view = screen.rich()!.view!;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 17)));
    view.focus();
    await userEvent.keyboard("Xy9");
    const expected = "First paragraph.Xy9\n\nSecond paragraph.\n";
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(expected);
    await expect.poll(() => lease.getSnapshot().baselineSource).toBe(expected);
    expect(view.dom.textContent).toContain("First paragraph.Xy9");
    expect(uncaught.errors).toEqual([]);
  });

  it("gives dormant Rendered input, on the newest bytes, when Source fails with input", async () => {
    using uncaught = watchUncaught();
    await using screen = await renderPaired("survivor-rendered", "alpha\n", "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    await show(screen.viewSwitch(), "source");
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}b");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alphab\n");
    expect(screen.viewSwitch().mountFailed("source", new Error("Source could not be built"))).toBe(
      true,
    );
    expect(screen.viewSwitch().getState().active).toBe("rendered");
    const view = screen.rich()!.view!;
    expect(view.dom.textContent).toBe("alphab");
    // It takes input and focus at once: the next key, with no click, lands in it.
    expect(view.hasFocus()).toBe(true);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    await userEvent.keyboard("c");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alphabc\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("gives dormant Source input, on the newest bytes, when Rendered fails with input", async () => {
    using uncaught = watchUncaught();
    await using screen = await renderPaired("survivor-source", "alpha\n", "source");
    const { lease } = screen;
    await show(screen.viewSwitch(), "rendered");
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    view.focus();
    await userEvent.keyboard("b");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alphab\n");
    expect(
      screen.viewSwitch().mountFailed("rendered", new Error("Rendered could not be built")),
    ).toBe(true);
    expect(screen.viewSwitch().getState().active).toBe("source");
    // Source shows the bytes Rendered took last and has focus: the next key lands there.
    await expect.poll(() => page.getByRole("textbox").element().textContent).toContain("alphab");
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}c");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alphabc\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("catches dormant Rendered up in the worker when Source fails, keeping its uploads", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    const failures: unknown[] = [];
    const source = longDocument("Before");
    await using screen = await renderPaired("survivor-worker", source, "rendered", {
      uploadImage: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onImageUploadFailure: (error) => failures.push(error),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    // An image still uploading at the end of the heading.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));
    view.focus();
    expect(screen.rich()!.uploadImageFile(new File(["p"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    await show(screen.viewSwitch(), "source");
    // A document-wide change Rendered parses in the worker, then Source fails.
    const words = longDocument("Before", "Section");
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: words }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    const session = screen.rich()!.session;
    using prepares = vi.spyOn(session, "prepareSourceUpdate");
    expect(screen.viewSwitch().mountFailed("source", new Error("Source could not be built"))).toBe(
      true,
    );
    // The same Rendered view (its blocks, undo and upload kept) shows the newest text.
    await expect
      .poll(() => view.dom.textContent, { timeout: 10_000 })
      .toContain("Section 299 carries");
    expect(screen.rich()!.view).toBe(view);
    await expect.poll(() => view.hasFocus()).toBe(true);
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "rendered",
      catchingUp: null,
      generation: { rendered: 0 },
    });
    // One whole parse: nothing else in Rendered catches up while the switch does.
    expect(prepares).toHaveBeenCalledOnce();
    finish!({ src: "assets/plot.png", alt: "Plot" });
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toContain("# Before![Plot](assets/plot.png)");
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    await userEvent.keyboard("Z");
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("quickly.Z\n");
    expect(failures).toEqual([]);
    expect(uncaught.errors).toEqual([]);
  });

  it("takes an undo Rendered cannot show in Source, then goes on undoing there", async () => {
    using uncaught = watchUncaught();
    const refusing = refusingLedgerParser();
    await using screen = await renderPaired("undo-handoff", "alpha\n", "source", {
      ledgerParser: refusing.parser,
    });
    const { lease } = screen;
    const replaceAll = (next: string) =>
      expect(
        lease.applyEdit({
          basedOnVersion: lease.getSnapshot().editVersion,
          patches: [{ start: 0, end: lease.getSnapshot().draftSource.length, replacement: next }],
          origin: "source",
          history: "new",
        }).accepted,
      ).toBe(true);
    replaceAll(UNRENDERABLE);
    replaceAll("fixed\n");
    await show(screen.viewSwitch(), "rendered");
    screen.rich()!.view!.focus();
    // The step back leads to text Rendered refuses: Source takes input and the step.
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => screen.viewSwitch().getState().active).toBe("source");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(UNRENDERABLE);
    expect(refusing.refused).toBe(1);
    expect(screen.viewSwitch().getState().status.kind).toBe("idle");
    // Taken once, and Source has the keys: the first one, with no click, lands there.
    await userEvent.keyboard("Q");
    await expect.poll(() => lease.getSnapshot().draftSource.length).toBe(UNRENDERABLE.length + 1);
    expect(lease.getSnapshot().draftSource.replace("Q", "")).toBe(UNRENDERABLE);
    expect(screen.viewSwitch().getState().active).toBe("source");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(UNRENDERABLE);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("alpha\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("keeps images Rendered is adding in view while Source is shown, each cancellable", async () => {
    using uncaught = watchUncaught();
    const finish: Array<(image: ScientMarkdownUploadedImage) => void> = [];
    await using screen = await renderPaired("uploads", "alpha\n", "rendered", {
      uploadImage: () => new Promise((resolve) => finish.push(resolve)),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const controller = screen.rich()!;
    controller.view!.focus();
    expect(controller.uploadImageFile(new File(["1"], "first.png", { type: "image/png" }))).toBe(
      true,
    );
    expect(controller.uploadImageFile(new File(["2"], "second.png", { type: "image/png" }))).toBe(
      true,
    );
    // While Rendered is shown, its document shows them; nothing appears above the views.
    expect(document.querySelector("[data-markdown-hidden-uploads]")).toBeNull();
    await show(screen.viewSwitch(), "source");
    const listed = () =>
      document.querySelector("[data-markdown-hidden-uploads]")?.textContent ?? "";
    await expect.poll(listed).toContain("Adding “first.png”…");
    expect(listed()).toContain("Adding “second.png”…");
    finish[0]!({ src: "first.png", alt: "first" });
    await expect.poll(listed).toContain("“first.png” goes in when you show rendered markdown");
    await userEvent.click(page.getByRole("button", { name: "Cancel adding second.png" }));
    await expect.poll(listed).not.toContain("second.png");
    finish[1]!({ src: "second.png", alt: "second" });
    await show(screen.viewSwitch(), "rendered");
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("](first.png)");
    expect(lease.getSnapshot().draftSource).not.toContain("second.png");
    expect(document.querySelector("[data-markdown-hidden-uploads]")).toBeNull();
    expect(uncaught.errors).toEqual([]);
  });

  it("offers to insert an image whose place was replaced in Source while it uploaded", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    const failures: Array<{ error: unknown; placement: UploadedImagePlacement | undefined }> = [];
    await using screen = await renderPaired("lost-upload", "alpha\n", "rendered", {
      uploadImage: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onImageUploadFailure: (error, placement) => failures.push({ error, placement }),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    screen.rich()!.view!.focus();
    expect(screen.rich()!.uploadImageFile(new File(["1"], "lost.png", { type: "image/png" }))).toBe(
      true,
    );
    await show(screen.viewSwitch(), "source");
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}new text");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("new text");
    finish!({ src: "lost.png", alt: "lost" });
    await show(screen.viewSwitch(), "rendered");
    await expect.poll(() => failures.length).toBe(1);
    const [failure] = failures;
    expect(failure!.placement!.markdown).toBe("![lost](lost.png)");
    expect(failure!.placement!.canInsert()).toBe(true);
    expect(failure!.placement!.insert()).toBe(true);
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("](lost.png)");
    expect(lease.getSnapshot().draftSource).toContain("new text");
    expect(uncaught.errors).toEqual([]);
  });

  it("offers a lost image to a live Rendered view of its own document only, never another", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    const failures: Array<{ error: unknown; placement: UploadedImagePlacement | undefined }> = [];
    await using screen = await renderPaired("lost-elsewhere", "alpha\n", "rendered", {
      uploadImage: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onImageUploadFailure: (error, placement) => failures.push({ error, placement }),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    screen.rich()!.view!.focus();
    expect(screen.rich()!.uploadImageFile(new File(["k"], "kept.png", { type: "image/png" }))).toBe(
      true,
    );
    // Another document, shown and writable in its own Rendered view.
    const otherLease = openDocument("lost-elsewhere", "beta\n");
    await using _other = await renderRendered(otherLease, "Other notes");
    // This document's Rendered view is taken down; the image finishes after it is gone.
    await show(screen.viewSwitch(), "source");
    expect(
      screen.viewSwitch().mountFailed("rendered", new Error("Rendered could not be built")),
    ).toBe(true);
    finish!({ src: "assets/kept.png", alt: "kept" });
    await expect.poll(() => failures.length).toBe(1);
    const placement = failures[0]!.placement!;
    expect(placement.markdown).toBe("![kept](assets/kept.png)");
    expect(placement.renderedOpen()).toBe(false);
    expect(placement.canInsert()).toBe(false);
    expect(placement.insert()).toBe(false);
    expect(lease.getSnapshot().draftSource).toBe("alpha\n");
    expect(otherLease.getSnapshot().draftSource).toBe("beta\n");

    // A Rendered view of the same open document opens again: it takes the image at its caret,
    // but not while an input method is composing there.
    await using again = await renderRendered(lease, "Notes again");
    expect(placement.renderedOpen()).toBe(true);
    again.editor().dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
    expect(placement.canInsert()).toBe(false);
    expect(placement.insert()).toBe(false);
    expect(lease.getSnapshot().draftSource).toBe("alpha\n");
    again.editor().dispatchEvent(new CompositionEvent("compositionend", { data: "" }));
    await expect.poll(() => placement.canInsert()).toBe(true);
    expect(placement.insert()).toBe(true);
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("![kept](assets/kept.png)");
    expect(lease.getSnapshot().draftSource).toContain("alpha");
    expect(otherLease.getSnapshot().draftSource).toBe("beta\n");
    otherLease.release();
    expect(uncaught.errors).toEqual([]);
  });

  it("puts an image finished during a slow switch into the caught-up document, or drops it", async () => {
    using uncaught = watchUncaught();
    const finish = new Map<string, (image: ScientMarkdownUploadedImage) => void>();
    const failures: unknown[] = [];
    const source = longDocument("Before");
    await using screen = await renderPaired("upload-during-switch", source, "rendered", {
      uploadImage: (file) => new Promise((resolve) => finish.set(file.name, resolve)),
      onImageUploadFailure: (error) => failures.push(error),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    // Both placeholders at the end of the last paragraph.
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    view.focus();
    for (const name of ["kept.png", "dropped.png"])
      expect(screen.rich()!.uploadImageFile(new File([name], name, { type: "image/png" }))).toBe(
        true,
      );
    await show(screen.viewSwitch(), "source");
    // A document-wide edit in Source before the last paragraph: Rendered parses it in the worker.
    const tail = source.lastIndexOf("Paragraph 299");
    const replacement = longDocument("After", "Section").slice(0, -1).split("\n\nSection 299")[0]!;
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: tail, replacement: `${replacement}\n\n` }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    // Cancel takes one back while Source is shown; it never goes in, even when it finishes.
    const listed = () =>
      document.querySelector("[data-markdown-hidden-uploads]")?.textContent ?? "";
    await expect.poll(listed).toContain("Adding “dropped.png”…");
    await userEvent.click(page.getByRole("button", { name: "Cancel adding dropped.png" }));
    await expect.poll(listed).not.toContain("dropped.png");
    finish.get("dropped.png")!({ src: "dropped.png", alt: "dropped" });
    const caughtUp = lease.getSnapshot().draftSource;
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    // Finished while Rendered is still parsing: it waits for the caught-up document.
    finish.get("kept.png")!({ src: "kept.png", alt: "kept" });
    await Promise.resolve();
    expect(screen.viewSwitch().getState().status.kind).toBe("preparing");
    expect(lease.getSnapshot().draftSource).toBe(caughtUp);
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    // In the caught-up text, once, where it was added: Source's edit stays whole.
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("](kept.png)");
    const final = lease.getSnapshot().draftSource;
    expect(final.split("](kept.png)")).toHaveLength(2);
    expect(final).not.toContain("dropped.png");
    expect(final.startsWith(caughtUp.slice(0, caughtUp.lastIndexOf("quickly.") + 8))).toBe(true);
    expect(view.dom.querySelector("h1")?.textContent).toBe("After");
    expect(document.querySelector("[data-markdown-hidden-uploads]")).toBeNull();
    expect(failures).toEqual([]);
    expect(uncaught.errors).toEqual([]);
  });

  it("reports images still waiting when Rendered is taken down or the document closes", async () => {
    using uncaught = watchUncaught();
    const finish = new Map<string, (image: ScientMarkdownUploadedImage) => void>();
    const failures: Array<{ error: unknown; placement: UploadedImagePlacement | undefined }> = [];
    const screen = await renderPaired("upload-on-close", "alpha\n", "rendered", {
      uploadImage: (file) => new Promise((resolve) => finish.set(file.name, resolve)),
      onImageUploadFailure: (error, placement) => failures.push({ error, placement }),
    });
    await expect.poll(screen.rich).not.toBeNull();
    screen.rich()!.view!.focus();
    for (const name of ["finished.png", "late.png"])
      expect(screen.rich()!.uploadImageFile(new File([name], name, { type: "image/png" }))).toBe(
        true,
      );
    await show(screen.viewSwitch(), "source");
    finish.get("finished.png")!({ src: "finished.png", alt: "finished" });
    await expect
      .poll(() => document.querySelector("[data-markdown-hidden-uploads]")?.textContent ?? "")
      .toContain("“finished.png” goes in");
    // Rendered taken down (it could not be built again): its list goes, its images are reported.
    expect(
      screen.viewSwitch().mountFailed("rendered", new Error("Rendered could not be built")),
    ).toBe(true);
    await expect.poll(() => document.querySelector("[data-markdown-hidden-uploads]")).toBeNull();
    await expect.poll(() => failures.length).toBe(1);
    await screen[Symbol.asyncDispose]();
    // Neither one is dropped without a word: each is reported with the uploaded image.
    finish.get("late.png")!({ src: "late.png", alt: "late" });
    await expect.poll(() => failures.length).toBe(2);
    expect(failures.map(({ error }) => (error as { fileName: string }).fileName)).toEqual([
      "finished.png",
      "late.png",
    ]);
    // Nothing can take them in a closed document: their Markdown is what is offered.
    expect(failures.map(({ placement }) => placement?.markdown)).toEqual([
      "![finished](finished.png)",
      "![late](late.png)",
    ]);
    expect(failures.every(({ placement }) => placement?.renderedOpen() === false)).toBe(true);
    expect(failures.every(({ placement }) => placement?.insert() === false)).toBe(true);
    expect(document.querySelector("[data-markdown-hidden-uploads]")).toBeNull();
    expect(uncaught.errors).toEqual([]);
  });

  it("puts Source's caret back after an image that finished while hidden goes in", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    await using screen = await renderPaired(
      "upload-caret",
      "First paragraph.\n\nSecond paragraph.\n",
      "rendered",
      {
        uploadImage: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    );
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    // The placeholder after "First".
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
    view.focus();
    expect(screen.rich()!.uploadImageFile(new File(["p"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    await show(screen.viewSwitch(), "source");
    finish!({ src: "assets/plot.png", alt: "Plot" });
    // Source's caret after "Sec".
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard(
      "{ControlOrMeta>}{Home}{/ControlOrMeta}{ArrowDown}{ArrowDown}{Home}{ArrowRight}{ArrowRight}{ArrowRight}",
    );
    expect(screen.viewSwitch().request("rendered")).toBe("switched");
    await userEvent.keyboard("XXX");
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toBe("First![Plot](assets/plot.png) paragraph.\n\nSecXXXond paragraph.\n");
    expect(uncaught.errors).toEqual([]);
  });

  it("restores Source's caret and line after a worker catch-up and an image going in above", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    const source = longDocument("Before");
    await using screen = await renderPaired("async-caret", source, "rendered", {
      uploadImage: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    // The placeholder at the end of the heading, far above where Source will be.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));
    view.focus();
    expect(screen.rich()!.uploadImageFile(new File(["p"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    await show(screen.viewSwitch(), "source");
    finish!({ src: "assets/plot.png", alt: "Plot" });
    // A document-wide edit Rendered must parse in the worker; then Source's caret at the end.
    const words = longDocument("Before", "Section");
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: words }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}{ArrowUp}{End}");
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    await userEvent.keyboard("ZZ");
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("quickly.ZZ\n");
    const final = lease.getSnapshot().draftSource;
    expect(final.startsWith("# Before![Plot](assets/plot.png)\n\nSection 0 ")).toBe(true);
    expect(
      final.endsWith("Section 299 carries enough words to make the document long quickly.ZZ\n"),
    ).toBe(true);
    // The writer sees where they were: the last paragraph is in view.
    const last = view.dom.lastElementChild!.getBoundingClientRect();
    const box = scrollerOf(view.dom).getBoundingClientRect();
    expect(last.bottom).toBeGreaterThan(box.top);
    expect(last.top).toBeLessThan(box.bottom);
    expect(uncaught.errors).toEqual([]);
  });

  it("shows the line Source showed at the top, also past an image that went in above", async () => {
    using uncaught = watchUncaught();
    let finish: ((image: ScientMarkdownUploadedImage) => void) | null = null;
    await using screen = await renderPaired("upload-top", longDocument("Before"), "rendered", {
      uploadImage: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));
    view.focus();
    expect(screen.rich()!.uploadImageFile(new File(["p"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    await show(screen.viewSwitch(), "source");
    finish!({ src: "assets/plot.png", alt: "Plot" });
    // Source scrolled to a paragraph line at the top of its viewport.
    const host = document.querySelector("[data-markdown-view=source] diffs-container")!;
    const root = host.shadowRoot!;
    const scroller = [
      ...document.querySelectorAll("[data-markdown-view=source] *"),
      ...root.querySelectorAll("*"),
    ].find(
      (element) =>
        element.scrollHeight > element.clientHeight + 100 &&
        ["auto", "scroll"].includes(getComputedStyle(element).overflowY),
    )!;
    const topLine = () => {
      const box = scroller.getBoundingClientRect();
      return root.elementFromPoint(box.left + 120, box.top + 4)?.textContent ?? "";
    };
    scroller.scrollTop = 3000;
    // Moved a little until a paragraph's line, not the blank line between two, is at the top.
    await expect
      .poll(() => {
        const line = topLine();
        if (!/^Paragraph \d+/.test(line)) scroller.scrollTop += 9;
        return line;
      })
      .toMatch(/^Paragraph \d+/);
    const paragraph = /^Paragraph \d+/.exec(topLine())![0];
    expect(screen.viewSwitch().request("rendered", { focus: false })).toBe("switched");
    await expect.poll(() => screen.lease.getSnapshot().draftSource).toContain("](assets/plot.png)");
    const topParagraph = () => {
      const box = scrollerOf(view.dom).getBoundingClientRect();
      const first = [...view.dom.children].find(
        (block) => block.getBoundingClientRect().bottom > box.top + 1,
      );
      return first?.textContent?.split(" carries")[0];
    };
    await expect.poll(topParagraph).toBe(paragraph);
    expect(uncaught.errors).toEqual([]);
  });

  // An equation field removed mid-composition never sends `compositionend`; nothing may wait on it.
  it("switches and undoes after the field being composed in is removed", async () => {
    using uncaught = watchUncaught();
    const source = "Line with $x^2$ math.\n\nSecond.\n";
    await using screen = await renderPaired("lost-composition", source, "rendered");
    const { lease } = screen;
    await expect.poll(screen.rich).not.toBeNull();
    const controller = screen.rich()!;
    const view = controller.view!;
    let math = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "inline_math") math = position;
    });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, math)));
    const field = await vi.waitFor(() => {
      const found = view.dom.querySelector<HTMLElement>(".scient-markdown-math-source");
      if (found === null) throw new Error("The equation field is not open yet.");
      return found;
    });
    field.focus();
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    expect(controller.isComposing()).toBe(true);
    expect(screen.viewSwitch().request("source")).toBe("deferred");
    // An edit replaces the paragraph, and the field with it.
    const paragraph = scientMarkdownSchema.nodes.paragraph!.create(
      null,
      scientMarkdownSchema.text("Rewritten."),
    );
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.child(0).nodeSize, paragraph));
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("Rewritten.\n\nSecond.\n");
    expect(field.isConnected).toBe(false);
    // The deferred switch goes ahead, and a new one is never held back either.
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "idle" } });
    expect(screen.viewSwitch().request("rendered")).toBe("switched");
    expect(controller.isComposing()).toBe(false);
    view.focus();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(source);
    expect(screen.viewSwitch().request("source")).toBe("switched");
    expect(uncaught.errors).toEqual([]);
  });
  // The dormant Rendered view is skipped rather than given inherited `visibility` and `inert`,
  // which restyled the whole document on every switch. Skipping must still keep it out of reach.
  it("keeps dormant Rendered out of focus, Tab, pointers, find and roles, with layout kept", async () => {
    using uncaught = watchUncaught();
    const filler = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} of the notes.`);
    filler.splice(40, 0, "A **zebra**corn sighting.");
    const source = `${filler.join("\n\n")}\n`;
    await using screen = await renderPaired("dormant-rendered", source, "rendered");
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    const pane = view.dom.closest("[data-markdown-view]")!;
    const area = pane.parentElement!;
    const scroller = scrollerOf(view.dom);
    const deep = view.dom.querySelector("strong")!;
    expect(findInPage("zebracorn")).toBe(true);
    expect(page.getByRole("textbox", { name: "Rendered notes" }).elements()).toHaveLength(1);
    scroller.scrollTop = 900;
    const layout = { top: scroller.scrollTop, height: scroller.scrollHeight };
    expect(layout.top).toBeGreaterThan(0);

    await show(screen.viewSwitch(), "source");
    const sourcePane = document.querySelector("[data-markdown-view=source]")!;
    // No focus, even programmatic.
    view.dom.focus();
    expect(pane.contains(document.activeElement)).toBe(false);
    // Tab passes it by, yet reaches Source.
    const stops = await tabStops(6);
    expect(stops.some((stop) => pane.contains(stop))).toBe(false);
    expect(stops.some((stop) => sourcePane.contains(stop))).toBe(true);
    // Pointers reach Source; nothing inside Rendered is hit at all.
    const hits = hitsAtCentre(area);
    expect(sourcePane.contains(hits[0]!)).toBe(true);
    expect(hits.some((hit) => hit !== pane && pane.contains(hit))).toBe(false);
    // Find skips its text; assistive technology does not see it (`aria-hidden` covers engines
    // that expose skipped content).
    expect(findInPage("zebracorn")).toBe(false);
    expect(page.getByRole("textbox", { name: "Rendered notes" }).elements()).toHaveLength(0);
    expect(pane.getAttribute("aria-hidden")).toBe("true");
    expect(deep.checkVisibility()).toBe(false);
    // Its layout and scroll position stay, and no inherited property changed over the document.
    expect({ top: scroller.scrollTop, height: scroller.scrollHeight }).toEqual(layout);
    expect(getComputedStyle(deep).visibility).toBe("visible");
    expect(deep.closest("[inert]")).toBeNull();

    await show(screen.viewSwitch(), "rendered");
    expect(deep.checkVisibility()).toBe(true);
    expect(pane.contains(hitsAtCentre(area)[0]!)).toBe(true);
    expect(findInPage("zebracorn")).toBe(true);
    expect(page.getByRole("textbox", { name: "Rendered notes" }).elements()).toHaveLength(1);
    // Dormant Source, hidden: no focus, pointer or role either.
    const sourceContent = sourcePane
      .querySelector("diffs-container")!
      .shadowRoot!.querySelector<HTMLElement>("[contenteditable=true]")!;
    expect(within(sourcePane, sourceContent)).toBe(true);
    sourceContent.focus();
    expect(sourcePane.contains(document.activeElement)).toBe(false);
    expect(hitsAtCentre(area).some((hit) => sourcePane.contains(hit))).toBe(false);
    const textboxes = page.getByRole("textbox").elements();
    expect(textboxes).toContain(view.dom);
    expect(textboxes.filter((textbox) => within(sourcePane, textbox))).toEqual([]);
    expect(uncaught.errors).toEqual([]);
  });
});
