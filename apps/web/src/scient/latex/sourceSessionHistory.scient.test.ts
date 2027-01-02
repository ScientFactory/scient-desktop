import { expect, it, vi } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { SourceSessionHistory } from "./sourceSessionHistory";

function file(path: string, initial: string) {
  let contents = initial;
  let editVersion = 0;
  const documentId = "doc:" + path;
  const lease = {
    documentId,
    target: { environmentId: "local", cwd: "paper", relativePath: path },
    getSnapshot: () => ({ draftSource: contents, editVersion }),
    getPendingInput: () => null,
  } as unknown as MarkdownPersistenceLease;
  return {
    lease,
    owner: () => ({ path, documentId, editVersion, contents }),
    type(history: SourceSessionHistory, next: string) {
      const old = lease.getSnapshot();
      contents = next;
      editVersion++;
      history.accepted(lease, old, next);
    },
  };
}

function project() {
  const root = file("main.tex", "Start.\r\n\\input{chapter}\r\nEnd.");
  const chapter = file("chapter.tex", "One.\r\n\r\nTwo.");
  const owner = () => ({ ...root.owner(), files: [root.owner(), chapter.owner()] });
  const history = new SourceSessionHistory(root.lease);
  history.setHistoryOwner(owner());
  history.registerHistory(() => true);
  return { root, chapter, owner, history };
}

it("binds coalesced multi-block Source replacements to the chapter only, exactly once", () => {
  const { root, chapter, owner, history } = project();
  const old = owner();
  const before = chapter.owner().contents;
  const after = "\\begin{equation}x=1\\end{equation}\r\n\r\nThree.";
  chapter.type(history, "");
  chapter.type(history, after);
  file("references.bib", "").type(history, "unrelated");
  const assembled = (body: string) => root.owner().contents.replace("\\input{chapter}", body);
  const take = () =>
    history.take(old, owner(), old.contents, owner().contents, assembled(before), assembled(after));
  const receipt = take();
  expect(take()).toBeNull();
  const forward = receipt?.edit?.physical?.[0];
  const reverse = receipt?.inverse?.physical?.[0];
  expect(forward).toMatchObject({ path: "chapter.tex", source: before });
  expect(reverse).toMatchObject({ path: "chapter.tex", source: after });
  expect(applyDocumentSourcePatches(before, forward!.patches)).toBe(after);
  expect(applyDocumentSourcePatches(after, reverse!.patches)).toBe(before);
});

it("does not release shared history on ordinary edits or take unrelated native undo", () => {
  const { root, chapter, owner, history } = project();
  const notify = vi.fn();
  history.subscribeHistory(notify);
  chapter.type(history, "Replacement");
  history.setHistoryOwner(owner());
  expect(notify).not.toHaveBeenCalled();
  expect(history.includesPath("references.bib")).toBe(false);
  expect(history.includesPath("chapter.tex")).toBe(true);
  history.setHistoryOwner(root.owner());
  history.setHistoryOwner(root.owner());
  expect(notify).toHaveBeenCalledOnce();
  expect(history.includesPath("chapter.tex")).toBe(false);
  expect(history.nativeGeneration("chapter.tex")).toBeGreaterThan(0);
  expect(history.nativeGeneration("main.tex")).toBe(0);
  expect(history.ownsHistory).toBe(true);
});

it("rejects an obsolete root binding even when a chapter edit is current", () => {
  const { chapter, owner, history } = project();
  const old = owner();
  chapter.type(history, "Replaced.");
  expect(
    history.take(
      old,
      { ...owner(), editVersion: 42 },
      old.contents,
      owner().contents,
      "before",
      "after",
    ),
  ).toBeNull();
});

it("guards native edits made before Visual takes over and prevents nested replay", () => {
  const history = new SourceSessionHistory(file("paper.tex", "").lease);
  const replay = vi.fn(() => {
    expect(history.isReplaying()).toBe(true);
    expect(history.replay(true)).toBe(false);
    return true;
  });
  history.registerHistory(replay, true);
  expect(history.replay(false)).toBe(false);
  expect(replay).not.toHaveBeenCalled();
  history.visualEdited();
  expect(history.replay(false)).toBe(true);
  expect(history.isReplaying()).toBe(false);
  expect(replay).toHaveBeenCalledOnce();
});
