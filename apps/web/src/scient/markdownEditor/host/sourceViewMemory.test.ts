import type { EditorSelection, EditorViewState } from "@pierre/diffs/edit";
import {
  applyExactSourcePatches,
  composeSourcePatches,
  SourceText,
  type DocumentSourceChangeSpan,
  type ExactSourcePatch,
} from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { pierreForm } from "./sourceLineEndings";
import { rememberSourceView, rememberedSourceView } from "./sourceViewMemory";

let documents = 0;
const documentId = () => `memory-${(documents += 1)}`;

/** A document with an exact change log, as a lease shows it. */
function documentOf(initial: string) {
  let source = initial;
  let version = 0;
  const log: { fromVersion: number; patches: ExactSourcePatch[] }[] = [];
  const unused = () => {
    throw new Error("Not used by the view memory.");
  };
  const lease = {
    ...Object.fromEntries(
      [
        "applyEdit",
        "undo",
        "redo",
        "planUndo",
        "planRedo",
        "closeHistoryGroup",
        "subscribeChanges",
      ].map((member) => [member, unused]),
    ),
    getSnapshot: () => ({ draftSource: source, editVersion: version }),
    getDraftText: () => SourceText.from(source),
    getChangesSince: (from: number): DocumentSourceChangeSpan | null => {
      const first = log.findIndex((change) => change.fromVersion === from);
      if (from !== version && first < 0) return null;
      const patches = log
        .slice(first < 0 ? log.length : first)
        .reduce<ExactSourcePatch[]>(
          (composed, change) => composeSourcePatches(composed, change.patches),
          [],
        );
      return { fromVersion: from, toVersion: version, patches };
    },
  } as unknown as MarkdownPersistenceLease;
  return {
    lease,
    source: () => source,
    /** Replaces `[start, end)` with `replacement`, one logged version. */
    edit(start: number, end: number, replacement: string) {
      const patches = [{ start, end, replacement, removed: source.slice(start, end) }];
      log.push({ fromVersion: version, patches });
      source = applyExactSourcePatches(source, patches);
      version += 1;
    },
    /** The document opened anew: a new log, counting versions from 0 again. */
    reopen(next: string) {
      source = next;
      version = 0;
      log.length = 0;
    },
  };
}

function selection(line: number, character: number, toLine = line, toCharacter = character) {
  return {
    start: { line, character },
    end: { line: toLine, character: toCharacter },
    direction: 1,
  } as EditorSelection;
}

const collapsed = (line: number, character: number) => ({
  start: { line, character },
  end: { line, character },
  direction: 0,
});

function close(id: string, document: ReturnType<typeof documentOf>, state: EditorViewState) {
  rememberSourceView(id, document.lease, {
    getText: () => pierreForm(document.source()),
    getViewState: () => state,
  });
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index}\n`).join("");

describe("paired Source view memory", () => {
  it("gives back every caret and selection, and the view, on the same text", () => {
    const id = documentId();
    const document = documentOf(lines(50));
    const state = {
      selections: [selection(3, 1), selection(10, 2, 12, 4)],
      view: { scrollLeft: 3 },
    };
    expect(rememberedSourceView(id, document.lease)).toBeNull();
    close(id, document, state);
    expect(rememberedSourceView(id, document.lease)).toEqual(state);
    // Every view that opens until the next one closes.
    expect(rememberedSourceView(id, document.lease)).toEqual(state);

    // Changed and changed back is the same text.
    close(id, document, state);
    document.edit(0, 0, "x");
    document.edit(0, 1, "");
    expect(rememberedSourceView(id, document.lease)).toEqual(state);
  });

  it("moves one collapsed caret through a change on its own line, before the selection", () => {
    const id = documentId();
    const document = documentOf(lines(20));
    close(id, document, { selections: [selection(8, 2, 8, 6)], view: { scrollLeft: 9 } });
    // One character typed elsewhere just before the selection: the selected text moved.
    document.edit(document.source().indexOf("line 8"), document.source().indexOf("line 8"), "!");
    expect(rememberedSourceView(id, document.lease)).toEqual({
      selections: [collapsed(8, 7)],
      view: { scrollLeft: 9 },
    });
  });

  it("keeps a caret at a line's start with its line when lines are added above it", () => {
    const id = documentId();
    const document = documentOf(lines(20));
    close(id, document, { selections: [selection(0, 0)] });
    document.edit(0, 0, "added one\nadded two\n");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(2, 0)]);
  });

  it("restores only the primary caret, collapsed, once the text changed", () => {
    const id = documentId();
    const document = documentOf(lines(20));
    close(id, document, {
      selections: [selection(2, 1), selection(15, 4, 15, 1), selection(5, 0, 6, 3)],
    });
    const below = document.source().indexOf("line 12");
    document.edit(below, below + 4, "LINE");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(6, 3)]);

    // A backward selection's caret is its start.
    close(id, document, {
      selections: [{ ...selection(5, 0, 6, 3), direction: -1 } as EditorSelection],
    });
    document.edit(0, 0, "top\n");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(6, 0)]);
  });

  it("keeps the line and column, inside the text, when the log cannot prove the change", () => {
    const id = documentId();
    const document = documentOf(lines(20));
    close(id, document, { selections: [selection(15, 4, 15, 6)] });
    // The same version number on another text: the document was opened anew.
    document.reopen(`x\n${lines(10)}y`);
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(11, 1)]);

    // Not the old offset in the new text: the line and column the caret had.
    close(id, document, { selections: [selection(4, 2)] });
    document.reopen(`${"x".repeat(200)}\n${lines(10)}`);
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(4, 2)]);

    close(id, document, { selections: [selection(10, 1)] });
    document.reopen("");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(0, 0)]);
  });

  it("does not split an emoji under the old column when the change log is lost", () => {
    const id = documentId();
    const document = documentOf("ab");
    close(id, document, { selections: [selection(0, 0, 0, 1)] });
    document.reopen("📚");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(0, 2)]);
  });

  it("forgets the carets when the editor closed on something other than the source", () => {
    const id = documentId();
    const document = documentOf(lines(5));
    close(id, document, { selections: [selection(2, 2)] });
    rememberSourceView(id, document.lease, {
      getText: () => "something else",
      getViewState: () => ({ selections: [selection(1, 1)] }),
    });
    expect(rememberedSourceView(id, document.lease)).toBeNull();
  });

  it("counts lines as Pierre does, with CRLF, CR and LF in the source", () => {
    const id = documentId();
    const document = documentOf("a\r\nbb\rccc\nd");
    close(id, document, { selections: [selection(1, 2)] });
    document.edit(0, 0, "top\r\n");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(2, 2)]);

    // The caret's line got shorter while the log was lost: the end of that line, before its CR.
    close(id, document, { selections: [selection(2, 2)] });
    document.reopen("top\r\na\r\nb\rccc\nd");
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([collapsed(2, 1)]);
  });

  it("keeps nothing for a lease from older code, which has no change log", () => {
    const id = documentId();
    const document = documentOf(lines(5));
    const older = {
      ...document.lease,
      getChangesSince: undefined,
    } as unknown as MarkdownPersistenceLease;
    close(id, document, { selections: [selection(1, 1)] });
    expect(rememberedSourceView(id, older)).toBeNull();
    rememberSourceView(id, older, { getText: () => "", getViewState: () => ({}) });
    expect(rememberedSourceView(id, document.lease)?.selections).toEqual([selection(1, 1)]);
  });

  it("keeps a bounded number of documents", () => {
    const first = documentId();
    const document = documentOf(lines(5));
    close(first, document, { selections: [selection(1, 1)] });
    for (let index = 0; index < 100; index += 1) close(documentId(), document, { selections: [] });
    expect(rememberedSourceView(first, document.lease)).toBeNull();
  });
});
