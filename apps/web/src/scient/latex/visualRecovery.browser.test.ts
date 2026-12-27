import { describe, expect, it, vi } from "vite-plus/test";

import {
  checkpointVisualDraft,
  clearVisualDraft,
  confirmVisualDraft,
  discardVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft as readVisualDraft,
  readVisualDraftForSource,
} from "./visualDrafts";
import {
  canApplyRecovery,
  compareRecoveredSource,
  isRecoveryStored,
  isRecoveryUnstored,
  journalAppliedRecovery,
  parkUnappliedInput,
  parkUninstalledTypingDraft,
  parkUnpublishedSource,
  parkVisualFieldDrafts,
  readableSnapshotText,
  readStartupRecovery,
  readStoredRecovery,
  removeRecovery,
  type LatexVisualRecovery,
} from "./visualRecovery";
import {
  clearTypingDraft,
  discardTypingDraft,
  readTypingDraft,
  typingDraftIdentity,
} from "./visualTyping";

const KEY = "recovery-unit";
const tex = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const storeTyping = (value: unknown) =>
  localStorage.setItem(`scient:latex-visual-draft:typing:${KEY}`, JSON.stringify(value));
const typing = (baseSource: string, text: string) =>
  storeTyping({
    baseSource,
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  });

function test(name: string, run: () => undefined) {
  it(name, () => {
    try {
      run();
    } finally {
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
      localStorage.clear();
    }
  });
}

const PARKED = `scient:latex-visual-draft:recovered:${KEY}`;
const SOURCE = `scient:latex-visual-draft:source:${KEY}`;
const parked = () => JSON.parse(localStorage.getItem(PARKED) ?? "[]") as unknown[];

const openFile = (body = "File") => readStartupRecovery(KEY, { source: tex(body) });
const openWithFullStorage = (body = "File") => withoutRoomToPark(() => openFile(body));

function storeCheckpoint(body: string, revision: string) {
  checkpointVisualDraft(KEY, tex(body), revision);
  flushVisualDraft(KEY);
}

// Another window writes directly, bypassing this window's checkpoint.
function writeSource(body: string, baseRevision: string) {
  const record = JSON.stringify({ source: tex(body), baseRevision });
  localStorage.setItem(SOURCE, record);
  return record;
}

function journal(recovery: LatexVisualRecovery, source: string, revision: string) {
  return journalAppliedRecovery(KEY, { ...recovery, source }, { source: tex("File"), revision });
}

describe("saved object field input", () => {
  function storeField(field: string, base: string, text: string) {
    const slot = `scient.latex.field:${KEY}:${field}`;
    const record = JSON.stringify({ base, text });
    localStorage.setItem(slot, record);
    return { slot, record };
  }
  test("offers orphaned field input as readable recovery before retiring its original slot", () => {
    const { slot } = storeField("old-object:title", "old title", "unsaved title");
    const startup = openFile("Object removed");
    expect(startup.recovery?.text).toBe("unsaved title");
    expect(startup.recovery?.source).toBeNull();
    expect(startup.recovery?.parked).toBe(true);
    expect(localStorage.getItem(slot)).toBeNull();
  });

  test("retains the live field when making a recovery copy during an outside update", () => {
    const { slot, record } = storeField("object:body", "body", "unfinished input");
    const saved = parkVisualFieldDrafts(KEY)!;
    expect(saved.text).toBe("unfinished input");
    expect(localStorage.getItem(slot)).toBe(record);
    parkVisualFieldDrafts(KEY);
    expect(parked()).toHaveLength(1);
  });

  test("keeps the original slot available when recovery storage is full", () => {
    const { slot, record } = storeField("object:title", "title", "unsaved");
    const result = openWithFullStorage();
    expect(result.recovery?.parked).toBe(false);
    expect(result.recovery?.text).toBe("unsaved");
    expect(localStorage.getItem(slot)).toBe(record);
    expect(isRecoveryStored(KEY, result.recovery!)).toBe(true);
    expect(removeRecovery(KEY, result.recovery!)).toBe(true);
    expect(localStorage.getItem(slot)).toBeNull();
  });
});
/** Storage that has no room for the parked list. */
function withoutRoomToPark<T>(run: () => T): T {
  const original = localStorage.setItem.bind(localStorage);
  using _spy = vi.spyOn(localStorage, "setItem").mockImplementation((name, value) => {
    if (name === PARKED) throw new Error("quota");
    original(name, value);
  });
  return run();
}

describe("recovery when a document opens", () => {
  test("does not park an older assembly when its dirty files are unchanged in the successor", () => {
    const key = "advanced-project-checkpoint";
    using _cleanup = { [Symbol.dispose]: () => clearVisualDraft(key) };
    const root = { path: "root.tex", source: "Root draft.", baseRevision: "r1" };
    const chapter = { path: "chapter.tex", source: "Chapter draft.", baseRevision: "c1" };
    const book = tex("Unchanged text. ".repeat(30));
    const before = book + root.source;
    const after = before + chapter.source;
    const previous = checkpointVisualDraft(key, before, "r1", [root])!;
    expect(flushVisualDraft(key)).toBe(true);
    checkpointVisualDraft(key, after, "r1", [root, chapter], {
      source: before,
      matchesProject: (draft) =>
        draft.files.every((file) => file.path === root.path && file.source === root.source),
      retainsFile: (path) => path === root.path || path === chapter.path,
    });
    expect(
      readVisualDraftForSource(key, before, previous, {
        source: after,
        matchesProject: (draft) =>
          draft.files.every((file) =>
            [root, chapter].some(
              (current) => current.path === file.path && current.source === file.source,
            ),
          ),
      }),
    ).toBeNull();
    expect(readVisualDraft(key)).toMatchObject({ source: null, files: [root, chapter] });
  });

  test("keeps a whole-project copy on a different include graph with identical assembled text", () => {
    const key = "changed-whole-project-graph";
    using _cleanup = {
      [Symbol.dispose]: () => {
        clearVisualDraft(key);
        localStorage.removeItem(`scient:latex-visual-draft:recovered:${key}`);
      },
    };
    const source = tex("Shared chapter.");
    const baseRevision = JSON.stringify([
      ["root.tex", "r1"],
      ["a.tex", "a1"],
    ]);
    localStorage.setItem(
      `scient:latex-visual-draft:source:${key}`,
      JSON.stringify({ source, baseRevision }),
    );
    const paths = ["root.tex", "b.tex"];
    expect(confirmVisualDraft(key, source, undefined, paths)).toBe(false);
    const recovery = readStartupRecovery(key, {
      source,
      project: { paths, checkpoint: () => null, matches: () => false, compare: () => null },
    }).recovery;
    expect(recovery).toMatchObject({ source, project: true, parked: true });
  });

  test("keeps two large projects recoverable without serializing their unchanged chapters", () => {
    const unchanged = "Ordinary text. ".repeat(185000);
    const keys = ["book-a", "book-b"];
    try {
      for (const key of keys) {
        checkpointVisualDraft(key, unchanged + key, "r1", [
          { path: "chapter.tex", source: key, baseRevision: "c1" },
        ]);
        expect(flushVisualDraft(key)).toBe(true);
      }
      for (const key of keys) {
        const { recovery } = readStartupRecovery(key, { source: "Changed outside" });
        expect(recovery).toMatchObject({
          source: null,
          text: "% chapter.tex\n" + key,
          parked: true,
        });
        expect(readStoredRecovery(key)).toEqual(recovery);
      }
    } finally {
      for (const key of keys) clearVisualDraft(key);
    }
  });

  test("retains the last project on failure and never overwrites or confirms a competing chapter", () => {
    const book = (source: string) => tex("Other chapter. ".repeat(20) + source);
    const checkpoint = (source: string, previous: string, previousAssembly = book(previous)) =>
      checkpointVisualDraft(
        KEY,
        book(source),
        "r1",
        [{ path: "chapter.tex", source, baseRevision: "c1" }],
        {
          source: previousAssembly,
          matchesProject: (draft) =>
            draft.files.every((file) => file.path === "chapter.tex" && file.source === previous),
          retainsFile: (path) => path === "chapter.tex",
        },
      );
    checkpointVisualDraft(KEY, "Tiny.", "r1", [
      { path: "chapter.tex", source: "Tiny.", baseRevision: "c1" },
    ]);
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)?.source).toBe("Tiny.");
    checkpoint("First", "Tiny.", "Tiny.");
    expect(flushVisualDraft(KEY)).toBe(true);
    const first = localStorage.getItem(SOURCE)!;
    const draft = checkpoint("Second", "First")!;
    const warn = vi.fn();
    window.addEventListener("scient-latex-recovery-error", warn);
    try {
      {
        using _refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new Error("quota");
        });
        expect(flushVisualDraft(KEY)).toBe(false);
      }
      expect(warn).toHaveBeenCalledOnce();
      expect(localStorage.getItem(SOURCE)).toBe(first);
      expect(readVisualDraftForSource(KEY, book("Second"), draft)?.source).toBe(book("Second"));
      const theirs = first.replace("First", "Theirs");
      localStorage.setItem(SOURCE, theirs);
      expect(flushVisualDraft(KEY)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(2);
      const shown = openWithFullStorage().recovery!;
      expect(shown).toMatchObject({ source: null, parked: false, text: "% chapter.tex\nTheirs" });
      expect(isRecoveryStored(KEY, shown)).toBe(true);
      expect(flushVisualDraft(KEY)).toBe(false);
      expect(confirmVisualDraft(KEY, tex("Second"), (_, source) => source === "Second")).toBe(true);
      expect(localStorage.getItem(SOURCE)).toBe(theirs);
      localStorage.setItem(SOURCE, first);
      expect(removeRecovery(KEY, shown)).toBe(false);
      expect(localStorage.getItem(SOURCE)).toBe(first);
    } finally {
      window.removeEventListener("scient-latex-recovery-error", warn);
    }
  });

  test("reinstalls a typing snapshot only over the source it was typed on", () => {
    typing(tex("Base"), "Base and more");
    const startup = openFile("Base");
    expect(startup.typing?.baseSource).toBe(tex("Base"));
    // The identity is the stored version the content was read from.
    expect(startup.typingIdentity).toBe(typingDraftIdentity(KEY));
    expect(startup.recovery).toBeNull();
    expect(readTypingDraft(KEY)).not.toBeNull();
  });

  test("parks a typing snapshot from an older file as recovered source, never reinstalling it", () => {
    typing(tex("Base"), "Base and more");
    const startup = openFile("Base\n\nAgent paragraph.");
    expect(startup.typing).toBeNull();
    expect(startup.recovery).toMatchObject({
      origin: "typing",
      source: tex("Base and more"),
      text: tex("Base and more"),
      baseRevision: null,
    });
    // Moved, not dropped: the live slot is free and the work is in the parked list.
    expect(readTypingDraft(KEY)).toBeNull();
    expect(parked()).toHaveLength(1);
  });

  test("parks a source copy with its base revision and frees the live slot", () => {
    storeCheckpoint("Mine", "r1");
    const { recovery } = openFile();
    expect(recovery).toMatchObject({ origin: "source", source: tex("Mine"), baseRevision: "r1" });
    expect(readVisualDraft(KEY)).toBeNull();
    expect(isRecoveryStored(KEY, recovery!)).toBe(true);
  });

  test("offers the newest work first and keeps the rest", () => {
    typing(tex("Base"), "Typed later");
    storeCheckpoint("Source copy", "r1");
    const { recovery } = openFile();
    expect(parked()).toHaveLength(2);
    expect(recovery).toMatchObject({ origin: "source", source: tex("Source copy") });
    removeRecovery(KEY, recovery!);
    expect(readStoredRecovery(KEY)).toMatchObject({ origin: "typing", source: tex("Typed later") });
  });

  test("considers only stored records, never this window's unwritten checkpoint", () => {
    // This window is mid-session with an unwritten checkpoint; another window
    // stored different work. Only the stored record is recovered work.
    writeSource("Theirs", "r2");
    checkpointVisualDraft(KEY, tex("Ours, unwritten"), "r1");
    const { recovery } = openFile();
    expect(recovery).toMatchObject({ source: tex("Theirs"), baseRevision: "r2", parked: true });
    expect(parked()).toHaveLength(1);
    // Our checkpoint is still this session's live draft and is written as usual.
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Ours, unwritten"), baseRevision: "r1" });
  });

  test("leaves a snapshot that converts to exactly what the editor holds", () => {
    // The editor's source may be an unsaved buffer, so the snapshot is not removed.
    typing(tex("Base"), "Same as buffer");
    const startup = openFile("Same as buffer");
    expect(startup.recovery).toBeNull();
    expect(readTypingDraft(KEY)).not.toBeNull();
  });

  test("adopts a stored copy equal to the opening source and checkpoints later writing", () => {
    const stored = writeSource("Same", "r1");
    expect(openFile("Same").recovery).toBeNull();
    expect(parked()).toHaveLength(0);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Same"), baseRevision: "r1" });
    expect(localStorage.getItem(SOURCE)).toBe(stored);
    checkpointVisualDraft(KEY, tex("Same, then more"), "r1");
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Same, then more"), baseRevision: "r1" });
  });

  test("does not replace a different record written after adopting the opening checkpoint", () => {
    writeSource("Same", "r1");
    expect(openFile("Same").recovery).toBeNull();
    checkpointVisualDraft(KEY, tex("Same, then more"), "r1");
    const theirs = writeSource("Another view", "r2");
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(localStorage.getItem(SOURCE)).toBe(theirs);
    expect(readVisualDraftForSource(KEY, tex("Same, then more"))).toEqual({
      source: tex("Same, then more"),
      baseRevision: "r1",
    });
    expect(discardVisualDraft(KEY, { source: tex("Another view"), baseRevision: "r2" })).toBe(true);
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Same, then more"), baseRevision: "r1" });
  });

  function offerRecoveredSource() {
    const source = tex("Recovered");
    writeSource("Recovered", "r1");
    const { recovery } = openWithFullStorage();
    return { source, recovery };
  }

  test("adopts an explicitly applied live-source record before rebasing its checkpoint", () => {
    const { source, recovery } = offerRecoveredSource();
    expect(recovery).toMatchObject({ source, baseRevision: "r1", parked: false });
    expect(journal(recovery!, source, "r2")).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source, baseRevision: "r2" });
    checkpointVisualDraft(KEY, tex("Recovered, then more"), "r2");
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({
      source: tex("Recovered, then more"),
      baseRevision: "r2",
    });
  });

  test("does not claim another window's replacement when journaling applied live-source work", () => {
    const { source, recovery } = offerRecoveredSource();
    const theirs = writeSource("Another view", "r2");
    expect(journal(recovery!, source, "r2")).toBe(true);
    expect(localStorage.getItem(SOURCE)).toBe(theirs);
    expect(readVisualDraftForSource(KEY, source)).toEqual({ source, baseRevision: "r2" });
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(localStorage.getItem(SOURCE)).toBe(theirs);
  });

  test("offers the same recovered source once, whatever revision each copy was based on", () => {
    storeCheckpoint("Mine", "r1");
    openFile();
    storeCheckpoint("Mine", "r2");
    const { recovery } = openFile();
    expect(parked()).toHaveLength(1);
    expect(recovery).toMatchObject({ source: tex("Mine"), baseRevision: "r1" });
    // The second copy left its slot: the parked one holds the same source.
    expect(readVisualDraft(KEY)).toBeNull();
  });
});

describe("readable text of writing that cannot be converted", () => {
  const readBlocks = (...content: unknown[]) => readableSnapshotText({ type: "doc", content });
  test("includes writing kept in attributes, block by block", () => {
    const text = readBlocks(
      { type: "paragraph", content: [{ type: "text", text: "Before typed" }] },
      {
        type: "latexRichPreview",
        attrs: { kind: "abstract", sourceId: "latex-block-2", body: "My abstract writing" },
      },
      {
        type: "latexDisplayMath",
        attrs: { tex: "E = mc^2", environment: "equation", wrapper: "bracket" },
      },
      { type: "unknownNode", content: [{ type: "text", text: "After typed" }] },
    );
    expect(text).toBe("Before typed\n\nMy abstract writing\n\nE = mc^2\n\nAfter typed");
  });

  test("reads a raw block as its source, not its display label", () => {
    // As the editor stores it: the label is presentation, the source is the writing.
    expect(
      readBlocks(
        {
          type: "latexRawBlock",
          attrs: { raw: "\\newcommand{\\only}{Only copy}", label: "Raw LaTeX", sourceId: "b1" },
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            {
              type: "latexInlineCommand",
              attrs: { name: "cite", argument: "knuth", raw: "\\cite{knuth}" },
            },
            { type: "text", text: "." },
          ],
        },
      ),
    ).toBe("\\newcommand{\\only}{Only copy}\n\nSee \\cite{knuth}.");
  });

  test("includes labels, equation tags and paths typed into fields", () => {
    const text = readBlocks(
      {
        type: "heading",
        attrs: { level: 1, unnumbered: false, referenceLabel: "sec:results" },
        content: [{ type: "text", text: "Results" }],
      },
      {
        type: "latexDisplayMath",
        attrs: {
          tex: "x+y",
          environment: "equation",
          numberingSource: "x+y \\tag{A} \\label{eq:sum}",
        },
      },
      {
        type: "latexRichPreview",
        attrs: {
          kind: "figure",
          path: "figures/plot.pdf",
          caption: "Only caption",
          figureWidth: "0.8\\textwidth",
          figureAlignment: "center",
        },
      },
    );
    expect(text).toBe(
      [
        "Results\nsec:results",
        "x+y \\tag{A} \\label{eq:sum}",
        "Only caption\nfigures/plot.pdf\n0.8\\textwidth",
      ].join("\n\n"),
    );
  });

  test("uses a block's original source only when it has no other writing", () => {
    expect(
      readBlocks(
        { type: "latexRawBlock", attrs: { raw: "\\begin{tikzpicture}\\end{tikzpicture}" } },
        {
          type: "latexRichPreview",
          attrs: { raw: "\\begin{abstract}Old\\end{abstract}", body: "New" },
        },
      ),
    ).toBe("\\begin{tikzpicture}\\end{tikzpicture}\n\nNew");
  });

  test("returns the snapshot itself when nothing readable can be extracted", () => {
    const snapshot = { type: "doc", content: [{ type: "mystery", attrs: { payload: 7 } }] };
    expect(JSON.parse(readableSnapshotText(snapshot))).toEqual(snapshot);
  });

  test("never throws on malformed stored content", () => {
    for (const bad of [
      null,
      7,
      "text",
      { type: "doc", content: { bad: true } },
      { content: [null, 3] },
    ])
      expect(() => readableSnapshotText(bad)).not.toThrow();
    storeTyping({ baseSource: "A", content: { type: "doc", content: { bad: true } } });
    const { recovery } = openFile("Current");
    expect(recovery).toMatchObject({ origin: "typing", source: null });
    expect(recovery?.text).toContain("bad");
  });
});

describe("another window sharing the same storage", () => {
  test("never removes a source copy another window replaced", () => {
    storeCheckpoint("A", "r1");
    expect(readVisualDraft(KEY)).toEqual({ source: tex("A"), baseRevision: "r1" });
    // Another window writes a newer copy straight to the shared storage.
    writeSource("B", "r2");
    expect(discardVisualDraft(KEY, { source: tex("A"), baseRevision: "r1" })).toBe(false);
    expect(JSON.parse(localStorage.getItem(SOURCE)!)).toEqual({
      source: tex("B"),
      baseRevision: "r2",
    });
    // A later flush from this window has nothing stale left to write back.
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(JSON.parse(localStorage.getItem(SOURCE)!).source).toBe(tex("B"));
  });

  test("parks the record that is in storage now, not one read earlier", () => {
    storeCheckpoint("A", "r1");
    writeSource("B", "r2");
    const { recovery } = openFile();
    expect(recovery).toMatchObject({ source: tex("B"), baseRevision: "r2" });
    expect(localStorage.getItem(SOURCE)).toBeNull();
  });
});

describe("a typing snapshot the editor cannot load", () => {
  const unloadable = () =>
    storeTyping({
      baseSource: tex("Base"),
      content: {
        type: "doc",
        content: [{ type: "unsupportedNode", attrs: { body: "Only copy of writing" } }],
      },
    });

  test("is parked as readable text and leaves the live slot", () => {
    unloadable();
    const original = typingDraftIdentity(KEY);
    const recovery = parkUninstalledTypingDraft(KEY);
    expect(recovery).toMatchObject({
      origin: "typing",
      source: null,
      text: "Only copy of writing",
      parked: true,
    });
    expect(readTypingDraft(KEY)).toBeNull();
    expect(isRecoveryStored(KEY, recovery!)).toBe(true);
    // The parked entry carries the whole snapshot, not only the text read from it.
    expect(parked()[0]).toMatchObject({ snapshot: original });
  });

  test("stays in its slot, marked as not parked, when it cannot be parked", () => {
    unloadable();
    const recovery = withoutRoomToPark(() => parkUninstalledTypingDraft(KEY));
    expect(recovery).toMatchObject({ source: null, text: "Only copy of writing", parked: false });
    expect(readTypingDraft(KEY)).not.toBeNull();
  });
});

describe("work that cannot be parked", () => {
  test("is offered from its live slot, which is left untouched", () => {
    storeCheckpoint("Mine", "r1");
    const { recovery, typing: reinstall } = openWithFullStorage();
    expect(recovery).toMatchObject({ source: tex("Mine"), baseRevision: "r1", parked: false });
    expect(reinstall).toBeNull();
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Mine"), baseRevision: "r1" });
    expect(isRecoveryStored(KEY, recovery!)).toBe(true);
    expect(removeRecovery(KEY, recovery!)).toBe(true);
    expect(readVisualDraft(KEY)).toBeNull();
  });

  test("is not replaced by a checkpoint this window had not written yet", () => {
    // An older checkpoint of this window is still unwritten; another window
    // stored the work that is now offered from the slot.
    const theirs = { source: tex("Theirs"), baseRevision: "r2" };
    localStorage.setItem(SOURCE, JSON.stringify(theirs));
    checkpointVisualDraft(KEY, tex("Ours, unwritten"), "r1");
    const { recovery } = openWithFullStorage();
    expect(recovery).toMatchObject({ source: tex("Theirs"), parked: false });
    // Closing the editor flushes; the offered record stays, ours stays unwritten.
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(readVisualDraft(KEY)).toEqual(theirs);
    // Once the user has decided, the slot takes checkpoints again.
    expect(removeRecovery(KEY, recovery!)).toBe(true);
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Ours, unwritten"), baseRevision: "r1" });
  });

  test("keeps guarding the slot for another editor of the same document", () => {
    // Offered from its slot over F, with an older checkpoint of this window unwritten.
    const record = { source: tex("R"), baseRevision: "r1" };
    localStorage.setItem(SOURCE, JSON.stringify(record));
    checkpointVisualDraft(KEY, tex("Older"), "r0");
    const first = openWithFullStorage();
    expect(flushVisualDraft(KEY)).toBe(false);
    // A second editor opens the document showing R, as an unsaved buffer. It
    // offers nothing, and must not end the protection the first offer relies on.
    const second = openWithFullStorage("R");
    expect(second).toEqual({ typing: null, typingIdentity: null, recovery: null });
    // The first editor closes: its flush still leaves the offered record alone.
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(readVisualDraft(KEY)).toEqual(record);
    expect(isRecoveryStored(KEY, first.recovery!)).toBe(true);
  });

  test("stops guarding the slot once the record's source is saved", () => {
    writeSource("R", "r1");
    checkpointVisualDraft(KEY, tex("Older"), "r0");
    openWithFullStorage();
    // The file becomes R and is saved; the host confirms that source. The
    // stored record is cleared on its own match, whatever this window still
    // holds unwritten.
    expect(confirmVisualDraft(KEY, tex("R"))).toBe(true);
    expect(readVisualDraft(KEY)).toBeNull();
    // Checkpoints are stored again.
    checkpointVisualDraft(KEY, tex("R, then more"), "r2");
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("R, then more"), baseRevision: "r2" });
  });

  test("preserves another window's replacement until that exact record is resolved", () => {
    writeSource("Theirs", "r2");
    const first = openWithFullStorage();
    const newer = writeSource("Newer", "r3");
    checkpointVisualDraft(KEY, tex("Ours"), "r3");
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(localStorage.getItem(SOURCE)).toBe(newer);
    expect(isRecoveryStored(KEY, first.recovery!)).toBe(false);
    expect(removeRecovery(KEY, first.recovery!)).toBe(false);
    expect(localStorage.getItem(SOURCE)).toBe(newer);
    const next = openWithFullStorage();
    expect(next.recovery).toMatchObject({
      source: tex("Newer"),
      baseRevision: "r3",
      parked: false,
    });
    expect(removeRecovery(KEY, next.recovery!)).toBe(true);
    expect(flushVisualDraft(KEY)).toBe(true);
    expect(readVisualDraft(KEY)).toEqual({ source: tex("Ours"), baseRevision: "r3" });
  });

  test("holds back a typing snapshot that would otherwise be reinstalled", () => {
    // Reinstalled typing is converted and checkpointed into the slot the
    // unparked work still occupies, so it waits until that work is resolved.
    typing(tex("File"), "File and more");
    storeCheckpoint("Mine", "r1");
    const first = openWithFullStorage();
    expect(first.typing).toBeNull();
    expect(first.recovery).toMatchObject({ source: tex("Mine"), parked: false });
    expect(readTypingDraft(KEY)).not.toBeNull();
    removeRecovery(KEY, first.recovery!);
    const next = openFile();
    expect(next.typing?.baseSource).toBe(tex("File"));
    expect(next.recovery).toBeNull();
  });

  test("offers the source slot before a typing snapshot that cannot be parked either", () => {
    // Applying recovered work checkpoints into the source slot, so what that
    // slot holds has to be resolved before anything else is applied.
    typing(tex("Base"), "Base and more");
    storeCheckpoint("Mine", "r1");
    const first = openWithFullStorage();
    expect(first.recovery).toMatchObject({
      origin: "source",
      source: tex("Mine"),
      parked: false,
    });
    removeRecovery(KEY, first.recovery!);
    const next = openWithFullStorage();
    expect(next.recovery).toMatchObject({ origin: "typing", parked: false });
  });
});

describe("an edit that was never published", () => {
  const edit = tex("Heading made but not published");

  test("is parked like work found on opening", () => {
    const recovery = parkUnpublishedSource(KEY, edit, "r1");
    expect(recovery).toMatchObject({
      origin: "source",
      source: edit,
      baseRevision: "r1",
      parked: true,
    });
    expect(readVisualDraft(KEY)).toBeNull();
  });

  test("uses the live slot when it cannot be parked and the slot is free", () => {
    const recovery = withoutRoomToPark(() => parkUnpublishedSource(KEY, edit, "r1"));
    expect(recovery).toMatchObject({ source: edit, parked: false });
    expect(readVisualDraft(KEY)).toEqual({ source: edit, baseRevision: "r1" });
    expect(isRecoveryStored(KEY, recovery!)).toBe(true);
    // This window's later checkpoints stay out of the slot until it is resolved.
    checkpointVisualDraft(KEY, tex("Typed afterwards"), "r2");
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(removeRecovery(KEY, recovery!)).toBe(true);
    expect(flushVisualDraft(KEY)).toBe(true);
  });

  test("never takes a slot that holds other unsaved work", () => {
    const theirs = { source: tex("Another view's unsaved work"), baseRevision: "r3" };
    localStorage.setItem(SOURCE, JSON.stringify(theirs));
    const failed = vi.fn();
    window.addEventListener("scient-latex-recovery-error", failed);
    try {
      const recovery = withoutRoomToPark(() => parkUnpublishedSource(KEY, edit, "r1"));
      // Their record is untouched; ours is offered from memory and the user is told.
      expect(readVisualDraft(KEY)).toEqual(theirs);
      expect(recovery).toMatchObject({ source: edit, parked: false });
      expect(failed).toHaveBeenCalledOnce();
      expect(isRecoveryStored(KEY, recovery!)).toBe(true);
      expect(removeRecovery(KEY, recovery!)).toBe(true);
      expect(readVisualDraft(KEY)).toEqual(theirs);
      // Nothing of ours is left to be written over theirs later.
      expect(flushVisualDraft(KEY)).toBe(true);
      expect(readVisualDraft(KEY)).toEqual(theirs);
    } finally {
      window.removeEventListener("scient-latex-recovery-error", failed);
    }
  });
});

describe("an occupied slot while unstored work is offered", () => {
  const edit = tex("Heading made but not published");
  const theirs = { source: tex("Another view's unsaved work"), baseRevision: "r3" };
  const offerUnstored = () => {
    localStorage.setItem(SOURCE, JSON.stringify(theirs));
    const recovery = withoutRoomToPark(() => parkUnpublishedSource(KEY, edit, "r1"))!;
    expect(isRecoveryUnstored(recovery)).toBe(true);
    return recovery;
  };

  test("is not replaced by an older checkpoint this window still holds", () => {
    checkpointVisualDraft(KEY, tex("Older, unwritten"), "r0");
    offerUnstored();
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(readVisualDraft(KEY)).toEqual(theirs);
  });

  test("is not replaced when the unstored work is applied", () => {
    const recovery = offerUnstored();
    expect(journal(recovery!, edit, "r4")).toBe(true);
    expect(readVisualDraft(KEY)).toEqual(theirs);
  });
});

describe("acting only on the entry that was shown", () => {
  test("removes one parked entry and leaves the others", () => {
    storeCheckpoint("A", "r1");
    const first = openFile().recovery!;
    storeCheckpoint("B", "r2");
    const second = openFile().recovery!;
    expect(second.source).toBe(tex("B"));
    removeRecovery(KEY, first);
    expect(isRecoveryStored(KEY, first)).toBe(false);
    expect(isRecoveryStored(KEY, second)).toBe(true);
    // Removing something that is no longer there changes nothing.
    removeRecovery(KEY, first);
    expect(parked()).toHaveLength(1);
  });

  test("removes a typing snapshot only if it is still the version read", () => {
    typing(tex("Base"), "First");
    const identity = typingDraftIdentity(KEY)!;
    typing(tex("Base"), "Second, written by another view");
    expect(discardTypingDraft(KEY, identity)).toBe(false);
    expect(readTypingDraft(KEY)).not.toBeNull();
  });
});

describe("the check made when recovered work is applied", () => {
  const recovery: LatexVisualRecovery = {
    origin: "source",
    source: tex("Mine"),
    text: tex("Mine"),
    baseRevision: "r1",
    parked: true,
    identity: "x",
  };
  const file = (source: string, singleFile = true) => ({ source, singleFile });

  test("applies only against the exact source the user compared", () => {
    expect(canApplyRecovery(recovery, tex("Agent"), file(tex("Agent")))).toBe(true);
    // The file, or the unsaved writing in it, changed after the comparison.
    expect(canApplyRecovery(recovery, tex("Agent"), file(tex("Agent 2")))).toBe(false);
  });

  test("never applies to a document assembled from several files", () => {
    expect(canApplyRecovery(recovery, tex("Base"), file(tex("Base"), false))).toBe(false);

    // A small book can use the original whole-source encoding. Removing
    // the include before reopening must not turn the book into a root edit.
    const revision = JSON.stringify([
      ["root.tex", "r1"],
      ["chapter.tex", "c1"],
    ]);
    checkpointVisualDraft(KEY, "Book", revision, [
      { path: "chapter.tex", source: "Book", baseRevision: "c1" },
    ]);
    expect(flushVisualDraft(KEY)).toBe(true);
    const offered = readStartupRecovery(KEY, { source: "Root" }).recovery!;
    expect(offered.source).toBe("Book");
    expect(canApplyRecovery(offered, "Root", file("Root"))).toBe(false);
  });

  test("never applies writing that has no source form", () => {
    expect(canApplyRecovery({ ...recovery, source: null, text: "words" }, "x", file("x"))).toBe(
      false,
    );
  });
});

describe("comparison for display", () => {
  test("reports separate changes separately, with the line in the current file", () => {
    const current = ["one", "two", "three", "four", "five", "six"].join("\n");
    const recovered = ["one", "TWO", "three", "four", "six", "seven"].join("\n");
    expect(compareRecoveredSource(current, recovered)).toEqual([
      { line: 2, current: ["two"], recovered: ["TWO"] },
      { line: 5, current: ["five"], recovered: [] },
      { line: 7, current: [], recovered: ["seven"] },
    ]);
  });

  test("shows both sides of a change to the same region", () => {
    expect(compareRecoveredSource(tex("Base\n\nAgent paragraph."), tex("Monday text"))).toEqual([
      { line: 3, current: ["Base", "", "Agent paragraph."], recovered: ["Monday text"] },
    ]);
  });
});

describe("unapplied raw source recovery", () => {
  test("offers exact incomplete input for copying after reopening on a different source", () => {
    localStorage.clear();

    const raw = "\\unsupported{incomplete\n😀";
    parkUnappliedInput("raw-test", raw, "view-one", null);
    const recovery = readStartupRecovery("raw-test", { source: "outside source" }).recovery;
    expect(recovery).toMatchObject({ source: null, text: raw, parked: true });
  });
  test("keeps the previous durable draft when the replacement cannot be stored", () => {
    localStorage.clear();

    const first = parkUnappliedInput("raw-test", "first", "view-one", null);
    let next: ReturnType<typeof parkUnappliedInput>;
    {
      using _fail = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("quota");
      });
      next = parkUnappliedInput("raw-test", "latest", "view-one", first);
    }
    expect(next).toMatchObject({ parked: false, source: null, text: "latest" });
    expect(isRecoveryStored("raw-test", first)).toBe(true);
    expect(readStartupRecovery("raw-test", { source: "outside" }).recovery?.text).toBe("first");
  });
  test("coalesces one interaction without deleting another view's input", () => {
    localStorage.clear();

    const first = parkUnappliedInput("raw-test", "draft", "view-one", null);
    const independent = parkUnappliedInput("raw-test", "draft", "view-two", null);
    const latest = parkUnappliedInput("raw-test", "new draft", "view-one", first);
    expect(isRecoveryStored("raw-test", first)).toBe(false);
    expect(isRecoveryStored("raw-test", independent)).toBe(true);
    expect(isRecoveryStored("raw-test", latest)).toBe(true);
    removeRecovery("raw-test", first);
    expect(isRecoveryStored("raw-test", latest)).toBe(true);
  });
});
