import { act, render } from "../../../test/render";
import "../../index.css";

import { queueRender } from "@pierre/diffs";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { EditableFileEditor } from "~/components/files/FilePreviewPanel";
import { useComposerDraftStore } from "~/composerDraftStore";
import { buildFileReviewComment } from "~/reviewCommentContext";

import { RetainedSourceUndoContext } from "./retainedSourceUndo";

const threadRef = {
  environmentId: EnvironmentId.make("outside-change"),
  threadId: ThreadId.make("outside-change"),
};

function rows() {
  for (const element of document.querySelectorAll("*")) {
    const list = element.shadowRoot?.querySelectorAll("[data-content] > [data-line]");
    if (list?.length) return [...list].map((row) => row.textContent?.replace(/\n$/, ""));
  }
  return [];
}

/** Your typing comes back as the file's latest text, as the app's file query does. */
function Editor(props: {
  readonly relativePath: string;
  readonly contents: string;
  readonly onContentsChange: (source: string) => void;
  readonly threadRef?: typeof threadRef;
}) {
  const [contents, setContents] = useState(props.contents);
  const [outside, setOutside] = useState(props.contents);
  if (outside !== props.contents) {
    setOutside(props.contents);
    setContents(props.contents);
  }
  return (
    <DiffWorkerPoolProvider>
      <div style={{ display: "flex", width: 800, height: 400 }}>
        <EditableFileEditor
          environmentId={threadRef.environmentId}
          cwd="/outside-change"
          composerDraftTarget={props.threadRef ?? threadRef}
          threadRef={props.threadRef ?? threadRef}
          revision="revision"
          resolvedTheme="light"
          wordWrap={false}
          revealRequestId={0}
          onPostRender={onPostRender}
          relativePath={props.relativePath}
          editingBlocked={false}
          contents={contents}
          onContentsChange={(source) => {
            setContents(source);
            props.onContentsChange(source);
          }}
        />
      </div>
    </DiffWorkerPoolProvider>
  );
}

const onPostRender = () => {};
const ORIGINAL = "one = 1\ntwo = 2\nthree = 3\n";
const textbox = () => page.getByRole("textbox").last();

describe("an open file", () => {
  /** Paths stay apart because an editor's retained state outlives each test's mount. */
  const fileName = (test: string) => `${test}-script.py`;

  it("shows an outside change and does not save it back", async () => {
    const onContentsChange = vi.fn();
    const relativePath = fileName("shows");
    await using screen = await render(
      <Editor
        relativePath={relativePath}
        contents={ORIGINAL}
        onContentsChange={onContentsChange}
      />,
      { router: false },
    );
    await expect.poll(rows).toEqual(["one = 1", "two = 2", "three = 3", ""]);
    await screen.rerender(
      <Editor
        relativePath={relativePath}
        contents={"changed = 1\ntwo = 2\nthree = 3\n"}
        onContentsChange={onContentsChange}
      />,
    );
    await expect.poll(rows).toEqual(["changed = 1", "two = 2", "three = 3", ""]);
    expect(onContentsChange).not.toHaveBeenCalled();
  });

  it("shows a change made while its tab was closed", async () => {
    const onContentsChange = vi.fn();
    const relativePath = fileName("reopen");
    const closed = await render(
      <Editor
        relativePath={relativePath}
        contents={ORIGINAL}
        onContentsChange={onContentsChange}
      />,
      { router: false },
    );
    await expect.poll(rows).toEqual(["one = 1", "two = 2", "three = 3", ""]);
    await userEvent.click(textbox());
    await userEvent.keyboard("x");
    await expect.poll(() => rows().join("").includes("x")).toBe(true);
    await closed[Symbol.asyncDispose]();
    onContentsChange.mockClear();

    await using _reopened = await render(
      <Editor
        relativePath={relativePath}
        contents={"changed = 1\ntwo = 2\nthree = 3\n"}
        onContentsChange={onContentsChange}
      />,
      { router: false },
    );
    await expect.poll(rows).toEqual(["changed = 1", "two = 2", "three = 3", ""]);
    expect(onContentsChange).not.toHaveBeenCalled();
  });

  // regression: Pierre keeps the same annotations when no line moves, and its undo, which outlives
  // the open tab, restores old ones
  it.each([
    { change: "replaced", after: ["BRAVO", "charlie"], reopens: false },
    { change: "removed", after: ["charlie"], reopens: false },
    { change: "replaced", after: ["BRAVO", "charlie"], reopens: "after the change" },
    { change: "replaced", after: ["BRAVO", "charlie"], reopens: "with the change" },
  ])(
    "keeps a comment away once its code is $change, also after undo and redo (reopened: $reopens)",
    async ({ change, after, reopens }) => {
      // No letters in common, so removing a line removes it whole.
      const original = "alpha\nbravo\ncharlie\n";
      const relativePath = fileName(`comment-${change}-${reopens}`);
      const target = {
        environmentId: threadRef.environmentId,
        threadId: ThreadId.make(relativePath),
      };
      useComposerDraftStore.getState().addReviewComment(
        target,
        buildFileReviewComment({
          id: relativePath,
          filePath: relativePath,
          startLine: 2,
          endLine: 2,
          text: "Rename this",
          contents: original,
        }),
      );
      const quoted = () =>
        useComposerDraftStore.getState().getComposerDraft(target)?.reviewComments[0]?.diff;
      const show = (contents: string) => (
        <Editor
          relativePath={relativePath}
          contents={contents}
          onContentsChange={() => {}}
          threadRef={target}
        />
      );
      const annotation = () => document.querySelector("[data-diff-comment-annotation]");
      const changed = ["#", "alpha", ...after, ""];

      let screen = await render(show(original), { router: false });
      try {
        await expect.poll(() => annotation()?.textContent).toContain("Rename this");
        await userEvent.click(textbox());
        await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}#{Enter}");
        await expect.poll(rows).toEqual(["#", "alpha", "bravo", "charlie", ""]);
        expect(annotation()).not.toBeNull();

        if (reopens !== "with the change") {
          await screen.rerender(show(changed.join("\n")));
          await expect.poll(rows).toEqual(changed);
          await expect.poll(annotation).toBeNull();
        }
        if (reopens) {
          await screen[Symbol.asyncDispose]();
          screen = await render(show(changed.join("\n")), { router: false });
          await expect.poll(rows).toEqual(changed);
          await userEvent.click(textbox());
        }

        await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
        await expect.poll(() => rows().includes("#")).toBe(false);
        expect(annotation()).toBeNull();
        await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
        await expect.poll(() => rows().includes("#")).toBe(true);
        expect(annotation()).toBeNull();
        expect(quoted()).toBe("bravo");
      } finally {
        await screen[Symbol.asyncDispose]();
      }
    },
  );

  it("keeps a restored comment when another line changes before attach", async () => {
    const relativePath = "restored-comment.txt";
    const target = {
      environmentId: threadRef.environmentId,
      threadId: ThreadId.make(relativePath),
    };
    const original = "alpha\nbravo\ncharlie\n";
    useComposerDraftStore.getState().addReviewComment(
      target,
      buildFileReviewComment({
        id: relativePath,
        filePath: relativePath,
        startLine: 2,
        endLine: 2,
        text: "Check bravo",
        contents: original,
      }),
    );
    const show = (contents: string) => (
      <Editor
        relativePath={relativePath}
        contents={contents}
        threadRef={target}
        onContentsChange={() => {}}
      />
    );
    const annotation = () => document.querySelector("[data-diff-comment-annotation]");
    {
      await using screen = await render(show(original), { router: false });
      await expect.poll(() => annotation()?.textContent).toContain("Check bravo");
      await screen.rerender(show("alpha\nBRAVO\ncharlie\n"));
      await expect.poll(annotation).toBeNull();
      await screen.rerender(show(original));
      await expect.poll(rows).toEqual(["alpha", "bravo", "charlie", ""]);
    }
    const drained = vi.fn();
    queueRender(drained);
    await vi.waitFor(() => expect(drained).toHaveBeenCalled());
    const frames: FrameRequestCallback[] = [];
    using held = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => frames.push(callback));
    await using screen = await render(show(original), { router: false });
    await expect.element(textbox()).toBeInTheDocument();
    await screen.rerender(show("alpha\nbravo\nCHARLIE\n"));
    held.mockRestore();
    await act(() => {
      for (const callback of frames) callback(0);
    });
    await expect.poll(rows).toEqual(["alpha", "bravo", "CHARLIE", ""]);
    await expect.poll(() => annotation()?.textContent).toContain("Check bravo");
  });

  // regression: the panel behind a file dialog takes the dialog's typing as an outside change
  it("follows the code of a comment typed at in a second view", async () => {
    const relativePath = fileName("second-view");
    const target = {
      environmentId: threadRef.environmentId,
      threadId: ThreadId.make(relativePath),
    };
    useComposerDraftStore.getState().addReviewComment(
      target,
      buildFileReviewComment({
        id: relativePath,
        filePath: relativePath,
        startLine: 1,
        endLine: 1,
        text: "Rename this",
        contents: ORIGINAL,
      }),
    );
    function TwoViews() {
      const [contents, setContents] = useState(ORIGINAL);
      const view = (
        <Editor
          relativePath={relativePath}
          contents={contents}
          onContentsChange={setContents}
          threadRef={target}
        />
      );
      return (
        <>
          {view}
          <RetainedSourceUndoContext value={false}>{view}</RetainedSourceUndoContext>
        </>
      );
    }
    await using _screen = await render(<TwoViews />, { router: false });
    await expect.poll(() => page.getByRole("textbox").all().length).toBe(2);
    await userEvent.click(textbox());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}x");
    await expect.poll(rows).toContain("xone = 1");
    await userEvent.keyboard("y");
    await expect
      .poll(
        () => useComposerDraftStore.getState().getComposerDraft(target)?.reviewComments[0]?.diff,
      )
      .toBe("xyone = 1");
  });

  const undo = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");

  it("keeps a change that arrives while the editor is still attaching out of undo", async () => {
    const onContentsChange = vi.fn();
    // Plain text needs no highlighting first, so its editor is created with the first render.
    const relativePath = "attaching.txt";
    const shows = (contents: string) => (
      <Editor relativePath={relativePath} contents={contents} onContentsChange={onContentsChange} />
    );
    // The editor reports itself attached in the frame after it is created.
    const frames: FrameRequestCallback[] = [];
    const held = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => frames.push(callback));
    await using stack = new AsyncDisposableStack();
    stack.defer(() => held.mockRestore());
    const screen = stack.use(await render(shows(ORIGINAL), { router: false }));
    await expect.poll(rows).toEqual(["one = 1", "two = 2", "three = 3", ""]);
    await expect.element(textbox()).toBeInTheDocument();
    await screen.rerender(shows("changed = 1\ntwo = 2\nthree = 3\n"));
    held.mockRestore();
    await act(() => {
      for (const frame of frames) frame(0);
    });
    await expect.poll(rows).toEqual(["changed = 1", "two = 2", "three = 3", ""]);

    await userEvent.click(textbox());
    await undo();
    expect(rows()).toEqual(["changed = 1", "two = 2", "three = 3", ""]);
    expect(onContentsChange).not.toHaveBeenCalled();
  });

  it.each([
    {
      change: "elsewhere",
      outside: "one = 1x\ntwo = 2\nchanged = 3\n",
      undone: ["one = 1", "two = 2", "changed = 3", ""],
      saved: "one = 1\ntwo = 2\nchanged = 3\n",
    },
    {
      change: "elsewhere, with mixed line endings",
      outside: "one = 1x\r\ntwo = 2\nchanged = 3\n",
      undone: ["one = 1", "two = 2", "changed = 3", ""],
      saved: "one = 1\ntwo = 2\nchanged = 3\n",
    },
    {
      change: "over your edit",
      outside: "changed = 1\ntwo = 2\nthree = 3\n",
      undone: ["changed = 1", "two = 2", "three = 3", ""],
      saved: null,
    },
  ])("undoes your edit but never an outside change $change", async (test) => {
    const onContentsChange = vi.fn();
    const relativePath = fileName(`undo-${test.change}`);
    const shows = (contents: string) => (
      <Editor relativePath={relativePath} contents={contents} onContentsChange={onContentsChange} />
    );
    await using screen = await render(shows(ORIGINAL), { router: false });
    await expect.poll(rows).toEqual(["one = 1", "two = 2", "three = 3", ""]);
    await expect.element(textbox()).toHaveAttribute("contenteditable", "true");
    await userEvent.click(textbox(), { position: { x: 300, y: 5 } });
    await userEvent.keyboard("x");
    await expect.poll(() => rows()[0]).toBe("one = 1x");
    onContentsChange.mockClear();

    await screen.rerender(shows(test.outside));
    await expect.poll(rows).toEqual(test.outside.split(/\r?\n/));
    expect(onContentsChange).not.toHaveBeenCalled();
    // The second undo has nothing of yours left to take back.
    await undo();
    await undo();
    expect(rows()).toEqual(test.undone);
    expect(onContentsChange.mock.calls).toEqual(test.saved === null ? [] : [[test.saved]]);
  });

  // regression: replacing every line ending, or any in a file too large to rebase, cleared undo
  it.each([
    { file: "small", filler: 3, from: "\n", to: "\r\n" },
    { file: "small", filler: 3, from: "\r\n", to: "\n" },
    { file: "large", filler: 25_000, from: "\n", to: "\r\n" },
  ])("still undoes your edit after a $file file's line endings changed", async (test) => {
    const relativePath = fileName(`endings-${test.file}-${test.from.length}`);
    const source = (first: string, ending: string) =>
      [first, ...Array.from({ length: test.filler }, () => "filler = 1"), ""].join(ending);
    const onContentsChange = vi.fn();
    const shows = (contents: string) => (
      <Editor relativePath={relativePath} contents={contents} onContentsChange={onContentsChange} />
    );
    await using screen = await render(shows(source("one = 1", test.from)), { router: false });
    await expect.poll(() => rows()[0]).toBe("one = 1");
    await expect.element(textbox()).toHaveAttribute("contenteditable", "true");
    await userEvent.click(textbox(), { position: { x: 300, y: 5 } });
    await userEvent.keyboard("x");
    await expect.poll(() => rows()[0]).toBe("one = 1x");
    await screen.rerender(shows(source("one = 1x", test.to)));
    onContentsChange.mockClear();
    await undo();
    await expect.poll(() => rows()[0]).toBe("one = 1");
    // The file keeps the endings it was given.
    expect(onContentsChange).toHaveBeenCalledExactlyOnceWith(source("one = 1", test.to));
  });

  // regression: the converted endings counted as changes to every line, your own included
  it("still undoes your edit after a converted file changed elsewhere", async () => {
    const onContentsChange = vi.fn();
    const relativePath = fileName("converted-then-changed");
    const crlf = (contents: string) => contents.replaceAll("\n", "\r\n");
    const shows = (contents: string) => (
      <Editor relativePath={relativePath} contents={contents} onContentsChange={onContentsChange} />
    );
    await using screen = await render(shows(ORIGINAL), { router: false });
    await expect.element(textbox()).toHaveAttribute("contenteditable", "true");
    await screen.rerender(shows(crlf(ORIGINAL)));
    await userEvent.click(textbox(), { position: { x: 300, y: 30 } });
    await userEvent.keyboard("x");
    await expect.poll(() => rows()[1]).toBe("two = 2x");
    await screen.rerender(shows(crlf("one = 1\ntwo = 2x\nchanged = 3\n")));
    await expect.poll(() => rows()[2]).toBe("changed = 3");
    onContentsChange.mockClear();
    await undo();
    await expect.poll(() => rows()[1]).toBe("two = 2");
    expect(onContentsChange).toHaveBeenCalledExactlyOnceWith(
      crlf("one = 1\ntwo = 2\nchanged = 3\n"),
    );
  });

  // regression: an editor that already showed the new version reported nothing to take
  it.each(["before", "after"])(
    "saves an undo %s attach when the retained text comes back",
    async (when) => {
      const onContentsChange = vi.fn();
      const relativePath = `retained-${when}.txt`;
      const shows = (contents: string) => (
        <Editor
          relativePath={relativePath}
          contents={contents}
          onContentsChange={onContentsChange}
        />
      );
      const typed = ORIGINAL.replace("one = 1", "one = 1x");
      const closed = await render(shows(ORIGINAL), { router: false });
      await expect.element(textbox()).toHaveAttribute("contenteditable", "true");
      await userEvent.click(textbox(), { position: { x: 300, y: 5 } });
      await userEvent.keyboard("x");
      await expect.poll(() => rows()[0]).toBe("one = 1x");
      await closed[Symbol.asyncDispose]();
      // Pierre shares one frame between editors, so one still pending would attach this editor early.
      const drained = vi.fn();
      queueRender(drained);
      await vi.waitFor(() => expect(drained).toHaveBeenCalled());

      const frames: FrameRequestCallback[] = [];
      const held = vi
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((callback) => frames.push(callback));
      await using stack = new AsyncDisposableStack();
      stack.defer(() => held.mockRestore());
      const screen = stack.use(await render(shows(ORIGINAL), { router: false }));
      await expect.element(textbox()).toBeInTheDocument();
      await screen.rerender(shows(typed));
      onContentsChange.mockClear();
      if (when === "before") {
        (textbox().element() as HTMLElement).focus();
        await undo();
      }
      held.mockRestore();
      await act(() => {
        for (const frame of frames) frame(0);
      });
      if (when === "after") {
        await expect.poll(() => rows()[0]).toBe("one = 1x");
        await userEvent.click(textbox());
        await undo();
      }
      await expect.poll(() => rows()[0]).toBe("one = 1");
      expect(onContentsChange).toHaveBeenCalledExactlyOnceWith(ORIGINAL);
    },
  );
});
