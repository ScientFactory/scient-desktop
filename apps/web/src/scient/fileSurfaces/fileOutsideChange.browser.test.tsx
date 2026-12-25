import { render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { EditableFileEditor } from "~/components/files/FilePreviewPanel";
import { useComposerDraftStore } from "~/composerDraftStore";
import { isMacPlatform } from "~/lib/utils";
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
      const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
      const changed = ["#", "alpha", ...after, ""];

      let screen = await render(show(original), { router: false });
      try {
        await expect.poll(() => annotation()?.textContent).toContain("Rename this");
        await userEvent.click(textbox());
        await userEvent.keyboard(`{${mod}>}{ArrowUp}{/${mod}}{Home}#{Enter}`);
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

        await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
        await expect.poll(() => rows().includes("#")).toBe(false);
        expect(annotation()).toBeNull();
        await userEvent.keyboard(`{${mod}>}{Shift>}z{/Shift}{/${mod}}`);
        await expect.poll(() => rows().includes("#")).toBe(true);
        expect(annotation()).toBeNull();
        expect(quoted()).toBe("bravo");
      } finally {
        await screen[Symbol.asyncDispose]();
      }
    },
  );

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
    const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}{ArrowUp}{/${mod}}{Home}x`);
    await expect.poll(rows).toContain("xone = 1");
    await userEvent.keyboard("y");
    await expect
      .poll(
        () => useComposerDraftStore.getState().getComposerDraft(target)?.reviewComments[0]?.diff,
      )
      .toBe("xyone = 1");
  });
});
