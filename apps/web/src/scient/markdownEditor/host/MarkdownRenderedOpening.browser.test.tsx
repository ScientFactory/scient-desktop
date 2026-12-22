import { render } from "../../../../test/render";
import "../../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";

import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  sharedMarkdownLedgerParser,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { MarkdownPersistenceRegistry } from "../persistence/markdownPersistenceRegistry";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { MarkdownPairedViews } from "./MarkdownPairedViews";
import type { MarkdownViewKind, MarkdownViewSwitch } from "./markdownViewSwitch";

/**
 * The worker's whole parses, held until the test lets them finish; each still runs in the real
 * shared worker once let go.
 */
function heldParses() {
  const state = {
    sources: [] as string[],
    held: true,
    refuse: false,
    waiting: [] as Array<() => void>,
  };
  const parser: MarkdownLedgerParser = {
    usesWorker: true,
    // The shared parser it hands parses to outlives the test.
    dispose: () => {},
    parse: (source, signal) => {
      state.sources.push(source);
      return new Promise((resolve, reject) => {
        const cancelled = () => reject(new MarkdownLedgerCancelledError());
        if (signal?.aborted) return cancelled();
        signal?.addEventListener("abort", cancelled, { once: true });
        const finish = () => {
          if (signal?.aborted) return;
          if (state.refuse) reject(new MarkdownLedgerRefusedError("refused"));
          else resolve(sharedMarkdownLedgerParser().parse(source, signal));
        };
        if (state.held) state.waiting.push(finish);
        else finish();
      });
    },
  };
  return {
    parser,
    state,
    /** Lets every held parse finish, and later ones run at once. */
    release: () => {
      state.held = false;
      const waiting = state.waiting;
      state.waiting = [];
      for (const finish of waiting) finish();
    },
  };
}

type HeldParses = ReturnType<typeof heldParses>;

/** Long enough that Rendered parses it in the worker: a heading and 300 paragraphs. */
function longDocument(title: string, word = "Paragraph"): string {
  const paragraphs = Array.from(
    { length: 300 },
    (_, i) => `${word} ${i} carries enough words to make the document long quickly.`,
  );
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n`;
}

async function renderPaired(
  name: string,
  source: string,
  initial: MarkdownViewKind,
  parses: HeldParses,
) {
  const target = {
    environmentId: EnvironmentId.make(`rendered-opening-${name}`),
    cwd: `/rendered-opening-${name}`,
    relativePath: "notes.md",
  };
  let disk = { source, revision: "initial" };
  const hints: Array<(reason: string) => void> = [];
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
        disk = { source: intent.source, revision: disk.revision + "!" };
        return { revision: disk.revision };
      },
      read: async () => disk,
      classifyFailure: () => "terminal",
      subscribe: ({ hint }) => {
        hints.push(hint);
        return () => hints.splice(hints.indexOf(hint), 1);
      },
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
          ledgerParser={parses.parser}
        />
      )}
      source={(binding) => (
        <MarkdownSourceSurface
          persistence={lease}
          viewBinding={binding}
          {...target}
          composerDraftTarget={{
            environmentId: target.environmentId,
            threadId: ThreadId.make(`rendered-opening-${name}`),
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
    /** The file on disk changes, as another program would change it. */
    changeOnDisk: (next: string) => {
      disk = { source: next, revision: `${disk.revision}*` };
      for (const hint of hints) hint("changed");
    },
    [Symbol.asyncDispose]: async () => {
      parses.release();
      await screen[Symbol.asyncDispose]();
      lease.release();
      mount.mockRestore();
    },
  };
}

const notice = () => document.querySelector("[data-markdown-rendered-opening]");
const announcement = () =>
  document.querySelector("[data-markdown-opening-announcement]")?.textContent ?? "";

/** Types at the end of the rich view's first line, as the writer would after it opened. */
async function typeAtFirstLineEnd(controller: ScientMarkdownEditorView, text: string) {
  const view = controller.view!;
  const end = view.state.doc.child(0).nodeSize - 1;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
  view.focus();
  await userEvent.keyboard(text);
}

describe("a paired document opened in Rendered", () => {
  it("opens a short text at once, with no parse elsewhere and nothing to say", async () => {
    const parses = heldParses();
    await using screen = await renderPaired("short", "# Short\n\nText.\n", "rendered", parses);
    expect(screen.rich()?.view?.dom.textContent).toContain("Short");
    expect(parses.state.sources).toEqual([]);
    expect(notice()).toBeNull();
  });

  it("opens a long text from the worker, saying so after a moment, with the way to Source", async () => {
    const parses = heldParses();
    const source = longDocument("Opening");
    await using screen = await renderPaired("long", source, "rendered", parses);
    expect(screen.rich()).toBeNull();
    expect(parses.state.sources).toEqual([source]);
    // Nothing shows at first: an opening this short would only flash.
    expect(notice()).toBeNull();
    await expect.poll(announcement).toBe("Opening rendered markdown…");
    await expect.element(page.getByRole("button", { name: "Show markdown source" })).toBeVisible();

    parses.release();
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    expect(view.dom.querySelector("h1")?.textContent).toBe("Opening");
    expect(view.state.doc.childCount).toBe(301);
    expect(notice()).toBeNull();
    expect(announcement()).toBe("");
    await typeAtFirstLineEnd(screen.rich()!, "!");
    await expect
      .poll(() => screen.lease.getSnapshot().draftSource)
      .toBe(`# Opening!${source.slice(9)}`);
  });

  it("opens on the newest text when the file changes on disk during the opening", async () => {
    const parses = heldParses();
    const source = longDocument("Before");
    const changed = longDocument("After");
    await using screen = await renderPaired("outside", source, "rendered", parses);
    expect(parses.state.sources).toEqual([source]);
    screen.changeOnDisk(changed);
    await expect.poll(() => screen.lease.getSnapshot().draftSource).toBe(changed);
    // The parse of the old text is given up and the new text parsed instead.
    await expect.poll(() => parses.state.sources).toEqual([source, changed]);

    parses.release();
    await expect.poll(screen.rich).not.toBeNull();
    const view = screen.rich()!.view!;
    expect(view.dom.querySelector("h1")?.textContent).toBe("After");
    // Its first edit is made on the newest text, not on the one it started opening.
    await typeAtFirstLineEnd(screen.rich()!, "?");
    await expect
      .poll(() => screen.lease.getSnapshot().draftSource)
      .toBe(`# After?${changed.slice(7)}`);
  });

  it("shows Source when asked during the opening, and Rendered catches up with its typing later", async () => {
    const parses = heldParses();
    const source = longDocument("Waiting");
    await using screen = await renderPaired("to-source", source, "rendered", parses);
    const show = page.getByRole("button", { name: "Show markdown source" });
    await expect.element(show).toBeVisible();
    await userEvent.click(show);
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "idle" } });
    expect(notice()).toBeNull();
    const editor = page.getByRole("textbox");
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}Z");
    await expect
      .poll(() => screen.lease.getSnapshot().draftSource)
      .toBe(`# WaitingZ${source.slice(9)}`);

    // Hidden now, Rendered finishes opening on what it parsed, and catches up when asked for.
    parses.release();
    await expect
      .poll(() => screen.rich()?.view?.dom.querySelector("h1")?.textContent)
      .toBe("Waiting");
    screen.viewSwitch().request("rendered");
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    expect(screen.rich()!.view!.dom.querySelector("h1")?.textContent).toBe("WaitingZ");
  });

  it("hands a long text the parser refuses to Source, which keeps it editable", async () => {
    const parses = heldParses();
    parses.state.refuse = true;
    const source = longDocument("Refused");
    await using screen = await renderPaired("refused", source, "rendered", parses);
    parses.release();
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "failed", target: "rendered" } });
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{ArrowUp}{/ControlOrMeta}{End}Y");
    await expect
      .poll(() => screen.lease.getSnapshot().draftSource)
      .toBe(`# RefusedY${source.slice(9)}`);
  });
});

describe("a switch to Rendered whose parse other work cancels", () => {
  it("never parses on the main thread: it offers Retry, keeping Source and Rendered as they were", async () => {
    const parses = heldParses();
    parses.release();
    const source = longDocument("Kept");
    await using screen = await renderPaired("cancelled", source, "source", parses);
    const { lease } = screen;
    screen.viewSwitch().prewarm("rendered");
    await expect.poll(screen.rich).not.toBeNull();
    const controller = screen.rich()!;
    // A document-wide change in Source: Rendered needs a whole parse to show it.
    const replaced = longDocument("Replaced", "Section");
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: replaced }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    parses.state.held = true;
    expect(screen.viewSwitch().request("rendered")).toBe("preparing");
    // Other work on the rich editor starts a whole parse of its own, which cancels the switch's.
    const other = controller.session.prepareSourceUpdate({
      previousSource: source,
      source: longDocument("Other", "Item"),
      patches: [{ start: 0, end: source.length, replacement: longDocument("Other", "Item") }],
      editVersion: lease.getSnapshot().editVersion,
    });
    expect(other.kind).toBe("pending");
    if (other.kind === "pending") other.cancel();
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "failed", target: "rendered" } });
    // Nothing is shown in its place: the session has no main-thread parse to make up for it.
    expect(controller.session.session.draftSource).toBe(source);
    expect(lease.getSnapshot().draftSource).toBe(replaced);

    parses.release();
    screen.viewSwitch().retry();
    await expect
      .poll(() => screen.viewSwitch().getState(), { timeout: 10_000 })
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    expect(controller.view!.dom.querySelector("h1")?.textContent).toBe("Replaced");
  });
});
