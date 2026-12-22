import { render } from "../../../../test/render";
import "../../../index.css";

import { EditStateManager, type Editor } from "@pierre/diffs/edit";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { StrictMode, useEffect } from "react";
import { describe, expect, it } from "vite-plus/test";

import { MarkdownSourceSurface, useFileLineReveal } from "~/components/files/FilePreviewPanel";
import { previewPositionKey } from "~/components/files/previewPosition";
import { attach } from "~/pierreEditorTestkit";

import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import {
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import { MarkdownPairedViews, type MarkdownViewBinding } from "./MarkdownPairedViews";
import type { MarkdownViewSwitch } from "./markdownViewSwitch";

/**
 * A paired Source view keeps no copy of the document once it closes, prewarmed or shown: the
 * document holds the text and its history. Reopening shows the document's latest text, with its
 * carets and scroll as they were when nothing changed, else one caret moved through the changes.
 */

type SourceEditor = Editor<"file", unknown, undefined>;

let documents = 0;

function acquire(source: string) {
  documents += 1;
  const target = {
    environmentId: EnvironmentId.make(`source-memory-${documents}`),
    cwd: `/source-memory-${documents}`,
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

function RenderedStandIn(props: { binding: MarkdownViewBinding; lease: MarkdownPersistenceLease }) {
  const { binding, lease } = props;
  useEffect(
    () =>
      binding.viewSwitch.register("rendered", {
        isComposing: () => false,
        holdReason: () => null,
        shownVersion: () => lease.getSnapshot().editVersion,
        prepare: () => true,
        captureAnchor: () => null,
        activate: () => {},
        deactivate: () => {},
      }),
    [binding, lease],
  );
  return <div data-testid="rendered-stand-in" />;
}

/** The Source surface as the panel shows it, with the panel's memory of the code view's scroll. */
function PanelSource(props: {
  binding: MarkdownViewBinding;
  markdown: ReturnType<typeof acquire>;
  onEditor: (editor: SourceEditor | null) => void;
}) {
  const { target, lease } = props.markdown;
  const scrollMemory = useFileLineReveal(target.relativePath, null, 0, undefined, true, (path) =>
    previewPositionKey(target.environmentId, "source-memory", target.cwd, path),
  );
  return (
    <MarkdownSourceSurface
      persistence={lease}
      viewBinding={props.binding}
      {...target}
      composerDraftTarget={{
        environmentId: target.environmentId,
        threadId: ThreadId.make(`source-memory-${target.cwd}`),
      }}
      resolvedTheme="light"
      revealRequestId={0}
      wordWrap={false}
      onPostRender={scrollMemory.onPostRender("virtualizer")}
      onEditorChange={(next) => props.onEditor(next as SourceEditor | null)}
    />
  );
}

/** Opens the document in paired views, Rendered shown and Source prewarmed behind it, or Source. */
async function open(
  markdown: ReturnType<typeof acquire>,
  /** `requested`: Source is the view asked for, so it mounts shown rather than prewarmed. */
  options: { readonly strict: boolean; readonly show: "rendered" | "source" | "requested" },
) {
  const { lease } = markdown;
  let editor: SourceEditor | null = null;
  let handle: MarkdownViewSwitch | null = null;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:400px";
  const views = (
    <MarkdownPairedViews
      persistence={lease}
      requested={options.show === "requested" ? "source" : "rendered"}
      revealRequestId={0}
      revealLine={null}
      onActivated={() => {}}
      onSwitch={(next) => {
        handle = next;
      }}
      rendered={(binding) => <RenderedStandIn binding={binding} lease={lease} />}
      source={(binding) => (
        <PanelSource
          binding={binding}
          markdown={markdown}
          onEditor={(next) => {
            editor = next;
          }}
        />
      )}
    />
  );
  const screen = await render(options.strict ? <StrictMode>{views}</StrictMode> : views, {
    container: host,
    router: false,
  });
  const viewSwitch = handle as MarkdownViewSwitch | null;
  if (viewSwitch === null) throw new Error("The paired views gave no switch.");
  // Prewarmed, as the panel does once the reader is idle: Source attaches behind Rendered.
  viewSwitch.prewarm("source");
  await expect.poll(() => editor?.getText() ?? null).toBe(lease.getSnapshot().draftSource);
  if (options.show === "source") {
    viewSwitch.request("source");
    await expect
      .poll(() => viewSwitch.getState())
      .toMatchObject({ active: "source", status: { kind: "idle" } });
  }
  return {
    editor: () => {
      if (editor === null) throw new Error("The Source editor is not attached.");
      return editor;
    },
    close: () => screen[Symbol.asyncDispose](),
  };
}

function retainedSource(lease: MarkdownPersistenceLease) {
  return (
    EditStateManager.get("file", `scient-document-source:${lease.documentId}`) ??
    EditStateManager.get("file", `scient-document:${lease.documentId}`)
  );
}

const LINES = Array.from({ length: 300 }, (_, index) => `line ${index} of the notes\n`).join("");

describe.each([false, true])("paired Source memory (Strict Mode %s)", (strict) => {
  it("keeps no copy of a prewarmed document once it closes, and leaves other editors' state", async () => {
    const markdown = acquire(LINES);
    const otherKey = `source-memory-other-${documents}-${strict}`;
    try {
      const opened = await open(markdown, { strict, show: "rendered" });
      // Room for one retained session: closing must not push another editor's out.
      EditStateManager.setCapacity(1);
      const other = await attach("another file", {}, otherKey);
      other.detach();
      expect(EditStateManager.get("file", otherKey)?.document.getText()).toBe("another file");
      await opened.close();
      expect(retainedSource(markdown.lease)).toBeUndefined();
      expect(EditStateManager.get("file", otherKey)?.document.getText()).toBe("another file");
    } finally {
      EditStateManager.setCapacity(100);
      EditStateManager.clear("file", otherKey);
      markdown.lease.release();
    }
  });

  it("reopens on the latest exact text with its caret moved through the changes", async () => {
    const markdown = acquire(LINES);
    const { lease } = markdown;
    try {
      const first = await open(markdown, { strict, show: "source" });
      first.editor().setSelections([
        {
          start: { line: 200, character: 5 },
          end: { line: 200, character: 8 },
          direction: "forward",
        },
      ]);
      await first.close();
      expect(retainedSource(lease)).toBeUndefined();

      // While closed, Rendered adds two lines above the caret and changes a line below it.
      const below = LINES.indexOf("line 250 of");
      for (const [start, end, replacement] of [
        [below, below + 4, "LINE"],
        [0, 0, "added one\nadded two\n"],
      ] as const) {
        const outcome = lease.applyEdit({
          basedOnVersion: lease.getSnapshot().editVersion,
          patches: [{ start, end, replacement }],
          origin: "rendered",
          history: "new",
        });
        expect(outcome.accepted).toBe(true);
      }
      const latest = lease.getSnapshot();

      const second = await open(markdown, { strict, show: "source" });
      expect(second.editor().getText()).toBe(latest.draftSource);
      expect(lease.getSnapshot().editVersion).toBe(latest.editVersion);
      // One caret, collapsed: the selection's text may have changed while the view was closed.
      expect(second.editor().getViewState().selections).toEqual([
        { start: { line: 202, character: 8 }, end: { line: 202, character: 8 }, direction: 0 },
      ]);
      // Undo still belongs to the document, through the closing and reopening.
      expect(lease.undo().applied).toBe(true);
      await expect.poll(() => second.editor().getText()).toBe(lease.getSnapshot().draftSource);
      await second.close();
      expect(retainedSource(lease)).toBeUndefined();
    } finally {
      lease.release();
    }
  });

  it("reopens an unchanged document with its carets, and the panel's scroll", async () => {
    const markdown = acquire(LINES);
    const { lease } = markdown;
    try {
      const first = await open(markdown, { strict, show: "source" });
      const caret = { line: 120, character: 2 };
      first.editor().setSelections([
        { start: caret, end: caret, direction: "none" },
        {
          start: { line: 130, character: 1 },
          end: { line: 131, character: 4 },
          direction: "forward",
        },
      ]);
      await expect
        .poll(() => first.editor().getViewState().view?.scrollTop ?? 0)
        .toBeGreaterThan(0);
      const before = first.editor().getViewState();
      await first.close();

      // Opened on Source: its carets and selections, and where the code view was scrolled.
      const second = await open(markdown, { strict, show: "requested" });
      expect(second.editor().getText()).toBe(lease.getSnapshot().draftSource);
      expect(second.editor().getViewState().selections).toEqual(before.selections);
      await expect
        .poll(() => second.editor().getViewState().view?.scrollTop)
        .toBe(before.view?.scrollTop);
      await second.close();

      // Prewarmed behind Rendered, then shown: its carets (the switch places the scroll).
      const third = await open(markdown, { strict, show: "source" });
      expect(third.editor().getViewState().selections).toEqual(before.selections);
      await third.close();
    } finally {
      lease.release();
    }
  });
});
