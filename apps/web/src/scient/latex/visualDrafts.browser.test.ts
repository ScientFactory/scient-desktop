import { describe, expect, it, vi } from "vite-plus/test";
import {
  adoptPersistedVisualDraft,
  checkpointVisualDraft,
  clearVisualDraft,
  confirmVisualDraft,
  discardFileDraft,
  discardVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft,
  readVisualDraftForSource,
} from "./scientTeX/visualDrafts";

const keys = [
  "versioned",
  "legacy",
  "v1",
  "v2",
  "invalid",
  "pending",
  "confirmed",
  "newer",
  "nonexact",
  "reloaded",
  "unchanged",
  "multiple",
  "discarded",
  "wrong-discard",
];
const before = [
  "\\documentclass{article}",
  "\\begin{document}",
  "A deliberately long surrounding paragraph contains old visual prose for recovery.",
  "",
  "A second editable paragraph remains unchanged.",
  "\\end{document}",
].join("\n");
const after = before.replace("old visual prose", "new visual prose");
const afterBoth = after.replace("remains unchanged", "is now edited too");

function retain(key: string, source: string) {
  checkpointVisualDraft(key, source, "disk-one");
}

// The copy that would be found on reopening: written out, then read from storage.
function readVisualDraft(key: string) {
  flushVisualDraft(key);
  return readPersistedVisualDraft(key);
}

function clearTestState() {
  for (const key of keys) clearVisualDraft(key);
}

describe("Visual draft recovery", () => {
  it("keeps checkpointing an edited chapter when a different chapter changes", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = "multiple";
    const chapter = (source: string) => ({ path: "chapter.tex", source, baseRevision: "r1" });
    const revision = JSON.stringify([
      ["intro.tex", "r1"],
      ["chapter.tex", "r1"],
    ]);
    checkpointVisualDraft(key, before + "one", revision, [chapter("one")]);
    expect(flushVisualDraft(key)).toBe(true);

    const edit = (intro: string, from: string, to: string) =>
      checkpointVisualDraft(key, intro + to, revision, [chapter(to)], {
        source: intro + from,
        matchesProject: (draft) =>
          draft.files.every((file) => file.path === "chapter.tex" && file.source === from),
        retainsFile: (path) => path === "chapter.tex",
      });
    edit(after, "one", "two");
    edit(afterBoth, "two", "three");
    expect(flushVisualDraft(key)).toBe(true);
    expect(readPersistedVisualDraft(key)).toMatchObject({ files: [chapter("three")] });

    edit(afterBoth, "unrelated", "four");
    expect(flushVisualDraft(key)).toBe(false);
    expect(readPersistedVisualDraft(key)).toMatchObject({ files: [chapter("three")] });
  });

  it("finds a queued checkpoint without taking an unrelated view's stored record", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const slot = "scient:latex-visual-draft:source:pending";
    const theirs = JSON.stringify({ source: before, baseRevision: "other-view" });
    localStorage.setItem(slot, theirs);
    retain("pending", after);
    expect(readVisualDraftForSource("pending", after)).toEqual({
      source: after,
      baseRevision: "disk-one",
    });
    expect(readVisualDraftForSource("pending", afterBoth)).toBeNull();
    expect(localStorage.getItem(slot)).toBe(theirs);
    expect(flushVisualDraft("pending")).toBe(false);
    expect(localStorage.getItem(slot)).toBe(theirs);
    expect(readVisualDraftForSource("pending", after)).toEqual({
      source: after,
      baseRevision: "disk-one",
    });
    expect(discardVisualDraft("pending", { source: before, baseRevision: "other-view" })).toBe(
      true,
    );
    expect(flushVisualDraft("pending")).toBe(true);
    expect(readPersistedVisualDraft("pending")).toEqual({
      source: after,
      baseRevision: "disk-one",
    });
  });

  it("finds the persisted buffer until its exact save is acknowledged", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    retain("confirmed", after);
    expect(flushVisualDraft("confirmed")).toBe(true);
    expect(readVisualDraftForSource("confirmed", after)?.source).toBe(after);
    expect(readVisualDraftForSource("confirmed", before)).toBeNull();
    expect(confirmVisualDraft("confirmed", after)).toBe(true);
    expect(readVisualDraftForSource("confirmed", after)).toBeNull();
  });

  it("keeps another window's replacement of its successfully stored checkpoint", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const slot = "scient:latex-visual-draft:source:newer";
    retain("newer", after);
    expect(flushVisualDraft("newer")).toBe(true);
    const theirs = JSON.stringify({ source: before, baseRevision: "other-view" });
    localStorage.setItem(slot, theirs);
    retain("newer", afterBoth);
    expect(flushVisualDraft("newer")).toBe(false);
    expect(localStorage.getItem(slot)).toBe(theirs);
    expect(readVisualDraftForSource("newer", afterBoth)).toEqual({
      source: afterBoth,
      baseRevision: "disk-one",
    });
    expect(discardVisualDraft("newer", { source: before, baseRevision: "other-view" })).toBe(true);
    expect(flushVisualDraft("newer")).toBe(true);
    expect(readPersistedVisualDraft("newer")).toEqual({
      source: afterBoth,
      baseRevision: "disk-one",
    });
  });

  it("retains its pending work when another window replaces the write before acknowledgement", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const slot = "scient:latex-visual-draft:source:pending";
    const theirs = JSON.stringify({ source: before, baseRevision: "other-view" });
    const setItem = Storage.prototype.setItem;
    let replace = true;
    using _replacement = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      setItem.call(this, key, value);
      if (key === slot && replace) {
        replace = false;
        setItem.call(this, key, theirs);
      }
    });

    retain("pending", after);
    expect(flushVisualDraft("pending")).toBe(false);
    expect(localStorage.getItem(slot)).toBe(theirs);
    expect(readVisualDraftForSource("pending", after)).toEqual({
      source: after,
      baseRevision: "disk-one",
    });
    expect(discardVisualDraft("pending", { source: before, baseRevision: "other-view" })).toBe(
      true,
    );
    expect(flushVisualDraft("pending")).toBe(true);
    expect(readPersistedVisualDraft("pending")).toEqual({
      source: after,
      baseRevision: "disk-one",
    });
  });

  it("does not let an older save confirmation erase newer uncheckpointed source", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    checkpointVisualDraft("newer", after, "disk-one");
    retain("newer", afterBoth);

    expect(confirmVisualDraft("newer", after)).toBe(false);
    expect(readVisualDraft("newer")?.source).toBe(afterBoth);
  });

  it("fails closed instead of using a last-block proof for a nonexact save", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    checkpointVisualDraft("nonexact", after, "disk-one");
    const later = `% unrelated edit\n${after}`;

    expect(confirmVisualDraft("nonexact", later)).toBe(false);
    expect(readVisualDraft("nonexact")?.source).toBe(after);
  });

  it("clears a transaction only for a matching Discard identity while Retry can retain it", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    checkpointVisualDraft("discarded", after, "disk-one");
    retain("discarded", afterBoth);

    expect(discardVisualDraft("discarded", { source: after, baseRevision: "wrong-revision" })).toBe(
      false,
    );
    expect(readVisualDraft("discarded")?.source).toBe(afterBoth);
    // Discard must match the latest accepted source.
    expect(discardVisualDraft("discarded", { source: after, baseRevision: "disk-one" })).toBe(
      false,
    );
    expect(discardVisualDraft("discarded", { source: afterBoth, baseRevision: "disk-one" })).toBe(
      true,
    );
    expect(readVisualDraft("discarded")).toBeNull();

    checkpointVisualDraft("wrong-discard", after, "disk-one");
    expect(
      discardVisualDraft("wrong-discard", { source: afterBoth, baseRevision: "disk-one" }),
    ).toBe(false);
    expect(readVisualDraft("wrong-discard")?.source).toBe(after);
  });

  it("judges this window's unwritten checkpoint and the stored record separately", () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const stored = "scient:latex-visual-draft:source:shared";
    const other = JSON.stringify({ source: afterBoth, baseRevision: "disk-two" });
    try {
      // Another window stored its own copy; this window holds an unwritten one.
      for (const act of [
        () => confirmVisualDraft("shared", after),
        () => discardVisualDraft("shared", { source: after, baseRevision: "disk-one" }),
      ]) {
        localStorage.setItem(stored, other);
        checkpointVisualDraft("shared", after, "disk-one");
        expect(act()).toBe(true);
        // Ours is gone; the other window's record is not ours to remove.
        expect(localStorage.getItem(stored)).toBe(other);
        expect(flushVisualDraft("shared")).toBe(true);
        expect(localStorage.getItem(stored)).toBe(other);
      }
      // A stored record that matches is removed even when ours does not match.
      localStorage.setItem(stored, other);
      checkpointVisualDraft("shared", after, "disk-one");
      expect(confirmVisualDraft("shared", afterBoth)).toBe(true);
      expect(localStorage.getItem(stored)).toBeNull();
      expect(flushVisualDraft("shared")).toBe(true);
      expect(JSON.parse(localStorage.getItem(stored)!).source).toBe(after);
      // A stored record that matches is removed together with the unwritten one.
      localStorage.setItem(stored, other);
      checkpointVisualDraft("shared", afterBoth, "disk-two");
      expect(confirmVisualDraft("shared", afterBoth)).toBe(true);
      expect(localStorage.getItem(stored)).toBeNull();
    } finally {
      clearVisualDraft("shared");
    }
  });

  // regression: near a full storage, a small book's unsaved work was no longer kept
  it("keeps a small unsaved book where only its shorter form fits", () => {
    const key = "small-book";
    using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
    const book = "Main, mine. Chapter, mine.";
    const files = [
      { path: "main.tex", source: "Main, mine.", baseRevision: "r1" },
      { path: "chapter.tex", source: "Chapter, mine.", baseRevision: "c1" },
    ] as const;
    const room = JSON.stringify({ source: book, baseRevision: "r1" }).length;
    const setItem = Storage.prototype.setItem;
    using _nearlyFull = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      name: string,
      value: string,
    ) {
      if (value.length > room) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, name, value);
    });
    checkpointVisualDraft(key, book, "r1", files);
    expect(flushVisualDraft(key)).toBe(true);
    expect(readPersistedVisualDraft(key)).toEqual({ source: book, baseRevision: "r1" });
  });

  describe("giving up a file's draft", () => {
    const projects = "env\0/book\0project-visual:";
    const key = `${projects}main.tex`;
    const slot = `scient:latex-visual-draft:source:${key}`;
    const revisions = JSON.stringify([
      ["main.tex", "r1"],
      ["chapter.tex", "c1"],
    ]);
    const main = { path: "main.tex", source: "Main, mine.", baseRevision: "r1" };
    const chapter = { path: "chapter.tex", source: "Chapter, mine.", baseRevision: "c1" };
    const giveUp = () => discardFileDraft(projects, "main.tex", main.source, "r2");

    // regression: a record another window stored meanwhile was removed, or written over
    it.each([
      ["removed", [main]],
      ["rewritten", [main, chapter]],
    ])("leaves what another window stored just before it would be %s", (_name, files) => {
      using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
      const read = JSON.stringify({ source: null, baseRevision: revisions, files });
      const theirs = read.replace("Main, mine.", "Main, newer in another window.");
      localStorage.setItem(slot, read);
      const getItem = Storage.prototype.getItem;
      let replaced = false;
      using _other = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        name: string,
      ) {
        const value = getItem.call(this, name);
        if (name === slot && !replaced) {
          replaced = true;
          localStorage.setItem(slot, theirs);
        }
        return value;
      });
      giveUp();
      expect(replaced).toBe(true);
      expect(getItem.call(localStorage, slot)).toBe(theirs);
    });

    it("never stores a book again from which a draft was given up as one text", () => {
      using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
      const book = `${main.source} ${chapter.source}`;
      checkpointVisualDraft(key, book, revisions, [main, chapter]);
      giveUp();
      expect(flushVisualDraft(key)).toBe(true);
      expect(readPersistedVisualDraft(key)).toEqual({
        source: null,
        baseRevision: revisions.replace("r1", "r2"),
        files: [chapter],
      });
    });

    it("keeps file identities across reload even when the whole book is smaller", () => {
      using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
      checkpointVisualDraft(key, main.source + chapter.source, revisions, [main, chapter]);
      expect(flushVisualDraft(key)).toBe(true);
      const stored = localStorage.getItem(slot)!;
      clearVisualDraft(key);
      localStorage.setItem(slot, stored);
      giveUp();
      expect(readPersistedVisualDraft(key)).toEqual({
        source: null,
        baseRevision: revisions.replace("r1", "r2"),
        files: [chapter],
      });
    });

    it("recognizes a reloaded single-file projection ending at the document boundary", () => {
      using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
      const source = main.source + "\\end{document}";
      const record = { source, baseRevision: JSON.stringify([[main.path, "r1"]]) };
      for (const tail of ["\n", "\r\n", "\n\n", "  % note", "\n%%% Local Variables:\n"]) {
        localStorage.setItem(slot, JSON.stringify(record));
        discardFileDraft(projects, main.path, source + tail, "r2");
        expect(readPersistedVisualDraft(key)).toBeNull();
      }
      localStorage.setItem(slot, JSON.stringify(record));
      discardFileDraft(projects, main.path, "unrelated " + source, "r2");
      expect(readPersistedVisualDraft(key)).toEqual(record);
    });

    // regression: an adopted record of the whole book went with the choice about one file
    it("leaves a whole book stored as one text, though this window adopted it", () => {
      using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
      const book = { source: "Main, mine. Chapter, mine.", baseRevision: revisions };
      localStorage.setItem(slot, JSON.stringify(book));
      adoptPersistedVisualDraft(key, book.source, book);
      giveUp();
      expect(readPersistedVisualDraft(key)).toEqual(book);
    });
  });
});
