import { EnvironmentId, ProjectReadFileError } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  MarkdownPersistenceRegistry,
  keepBothVersions,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type {
  MarkdownPersistenceTarget,
  MarkdownPersistenceLease,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../markdownEditor/persistence/markdownDraftCheckpointTestkit";
import { literalDependencies } from "./latexOwnership.testkit";
import { LatexDocumentInputs } from "./latexDocumentInputs";
import { prepareLatexDocument } from "./prepareLatexDocument";
import { changeLatexDocumentCompiler } from "./changeLatexDocumentCompiler";
import { declaredLatexCompiler, type LatexCompilerChoice } from "./latexCompiler";

vi.mock("../markdownEditor/persistence/markdownPersistenceTransport", () => ({
  createMarkdownPersistenceTransport: vi.fn(),
}));
vi.mock("~/components/files/projectFilesQueryState", () => ({
  getOptimisticProjectFileQueryData: () => null,
  getPendingOptimisticProjectFilePaths: () => [],
}));

const target = {
  environmentId: EnvironmentId.make("preparation-test"),
  cwd: "/fixture",
  relativePath: "main.tex",
};
const revision = (source: string) => `revision:${source}`;
function setup(initial: Record<string, string>) {
  const disk = new Map(Object.entries(initial));
  const writes: string[] = [];
  const fail = new Set<string>();
  const denied = new Set<string>();
  const readGate = new Map<string, () => Promise<void>>();
  const writeGate = new Map<string, () => Promise<void>>();
  const read = async (file: MarkdownPersistenceTarget) => {
    await readGate.get(file.relativePath)?.();
    const source = disk.get(file.relativePath);
    // As the server reports it: a file that is not there, or one it may not read.
    if (source === undefined || denied.has(file.relativePath))
      throw new ProjectReadFileError({
        cwd: file.cwd,
        relativePath: file.relativePath,
        failure: "operation_failed",
        operation: "realpath-target",
        reason: source === undefined ? "not_found" : "permission_denied",
        osErrorCode: source === undefined ? "ENOENT" : "EACCES",
      });
    return { source, revision: revision(source) };
  };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    debounceMs: 60_000,
    reconcile: () => keepBothVersions,
    createTransport: (file) => ({
      read: () => read(file),
      write: async (intent) => {
        await writeGate.get(file.relativePath)?.();
        if (fail.has(file.relativePath)) throw new Error("Write refused");
        if (revision(disk.get(file.relativePath)!) !== intent.expectedRevision) throw "conflict";
        disk.set(file.relativePath, intent.source);
        writes.push(file.relativePath);
        return { revision: revision(intent.source) };
      },
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const inputs = new LatexDocumentInputs();
  const optimistic = new Map<string, string>();
  const options = {
    registry,
    inputs,
    read,
    pendingPaths: () => [...optimistic.keys()],
    optimistic: (file: MarkdownPersistenceTarget) => optimistic.get(file.relativePath) ?? null,
  };
  const leases = new Set<MarkdownPersistenceLease>();
  async function open(path: string) {
    const lease = await registry.open({ ...target, relativePath: path });
    leases.add(lease);
    return lease;
  }

  const draft = async (path: string, source: string) => {
    const lease = await open(path);
    lease.change(source, lease.getSnapshot().editVersion);
    return lease;
  };
  const prepare = (selected?: MarkdownPersistenceLease) =>
    prepareLatexDocument(target, selected ? { ...options, selected } : options);
  function pendingField(lease: MarkdownPersistenceLease, source: string) {
    let pending = true;
    const state = (): "unconverted" | "clean" => (pending ? "unconverted" : "clean");
    inputs.register({
      target: lease.target,
      root: target.relativePath,
      pending: () => pending,
      finish: () => {
        if (pending) lease.change(source, lease.getSnapshot().editVersion);
        pending = false;
        return true;
      },
      inspect: state,
      commit: state,
    });
  }
  function changeCompiler(
    lease: MarkdownPersistenceLease,
    compiler: LatexCompilerChoice,
    blocked = false,
  ) {
    return changeLatexDocumentCompiler({
      target,
      lease,
      compiler,
      blocked: () => blocked,
      isActive: () => true,
      prepare: async () => {
        const result = await prepare(lease);
        return result.ok ? result : null;
      },
    });
  }
  return {
    [Symbol.dispose]() {
      for (const lease of leases) lease.release();
    },
    release(lease: MarkdownPersistenceLease) {
      leases.delete(lease);
      lease.release();
    },
    draft,
    prepare,
    pendingField,
    changeCompiler,
    disk,
    writes,
    fail,
    denied,
    readGate,
    writeGate,
    registry,
    inputs,
    optimistic,
    read,
    open,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("document preparation without a mounted Visual editor", () => {
  const withNotes =
    "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}";
  it("flushes a retained chapter while reading unopened dependencies without acquiring writers", async () => {
    using h = setup({
      "main.tex": "\\input{chapter}\\input{unopened}",
      "chapter.tex": "old",
      "unopened.tex": "untouched",
    });
    const chapter = await h.draft("chapter.tex", "new");
    h.release(chapter);
    const result = await h.prepare();
    expect(result.ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new");
    expect(h.writes).toEqual(["chapter.tex"]);
    expect(h.registry.has(target)).toBe(false);
    expect(h.registry.has({ ...target, relativePath: "unopened.tex" })).toBe(false);
    if (result.ok) expect(result.revisions.get("chapter.tex")).toBe(revision("new"));
  });

  it("discovers an include added on disk before the root's watch hint arrives", async () => {
    using h = setup({ "main.tex": "Original root", "chapter.tex": "old" });
    const root = await h.open("main.tex");
    await h.draft("chapter.tex", "new");
    h.disk.set("main.tex", "\\input{chapter}");
    const result = await h.prepare();
    expect(result.ok).toBe(true);
    expect(root.getSnapshot().draftSource).toBe("\\input{chapter}");
    expect(h.disk.get("chapter.tex")).toBe("new");
    if (result.ok) expect(result.revisions.has("chapter.tex")).toBe(true);
  });

  it("prepares around a chapter that is not there but stops at one it may not read", async () => {
    // The review's probe, on a host that cannot also prove the absence race-free.
    using h = setup({ "main.tex": "Before.\n\n\\input{gone}\n\n\\input{locked}\n\nAfter." });
    h.disk.set("locked.tex", "Locked.");
    h.denied.add("locked.tex");
    const blocked = await h.prepare();
    expect(blocked.ok).toBe(false);
    h.denied.clear();
    const prepared = await h.prepare();
    expect(prepared.ok).toBe(true);
    if (prepared.ok) expect([...prepared.revisions.keys()]).toEqual(["main.tex", "locked.tex"]);
  });

  it("does not report a document current while a file TeX reads is unsaved elsewhere", async () => {
    for (const [root, extra, pending] of [
      ["\\InputIfFileExists{chapter.tex}{}{}", { "chapter.tex": "Old" }, "chapter.tex"],
      [withNotes, { "notes.sty": "Old" }, "notes.sty"],
      [
        "\\input{gate}",
        { "gate.tex": "Text.\\endinput\\input{chapter}\nIgnored.", "chapter.tex": "Old" },
        "chapter.tex",
      ],
      // Named on disk but the file only exists in another editor.
      ["\\input{gone}", {}, "gone.tex"],
    ] as const) {
      using h = setup({ "main.tex": root, ...extra });
      h.optimistic.set(pending, "New");
      expect((await h.prepare()).ok, pending).toBe(false);
    }
    // An open package with unsaved work is saved first and becomes one of the document's files.
    using h = setup({
      "main.tex":
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n\\input{gate}\n\\end{document}",
      "notes.sty": "Old",
      "gate.tex": "Text.\\endinput\\input{chapter}",
      "chapter.tex": "Old",
    });
    expect(await h.prepare()).toMatchObject({ ok: true });
    const notes = await h.draft("notes.sty", "New");
    h.release(notes);
    const prepared = await h.prepare();
    expect(h.disk.get("notes.sty")).toBe("New");
    expect(prepared.ok && [...prepared.revisions.keys()].toSorted()).toEqual([
      "chapter.tex",
      "gate.tex",
      "main.tex",
      "notes.sty",
    ]);
  });

  it("never saves another editor's draft of a file the document does not prove it reads", async () => {
    // The review's probes: each wrote the chapter's draft, the last one and then failed.
    for (const [root, draft, extra] of [
      [
        "\\documentclass{article}\n\\def\\dest{a}\\usepackage{notes}\n\\begin{document}\n\\input{\\dest}\n\\end{document}",
        "New.",
        { "notes.sty": "\\def\\dest{b}\n" },
      ],
      ["\\input{a}", "\\verb|oops!", {}],
    ] as const) {
      using h = setup({ "main.tex": root, "a.tex": "Old.", ...extra });
      await h.draft("a.tex", draft);
      expect((await h.prepare()).ok).toBe(false);
      expect(h.writes).toEqual([]);
      expect(h.disk.get("a.tex")).toBe("Old.");
    }
    using h = setup({ "main.tex": "\\input{a}", "a.tex": "Old." });
    await h.draft("a.tex", "New.");
    h.denied.add("a.tex");
    expect((await h.prepare()).ok).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("refuses while an input it does not follow has unsaved text", async () => {
    // The review's probes: a loop body, a package's own input, and a custom search path where
    // the literal name is not there.
    for (const [root, extra, pending] of [
      ["\\loop\\input{a}\\iffalse\\repeat", { "a.tex": "Old" }, "a.tex"],
      [withNotes, { "notes.sty": "\\input{a}\n", "a.tex": "Old" }, "a.tex"],
      [
        "\\makeatletter\\def\\input@path{{x/}}\\makeatother\\input{a}",
        { "x/a.tex": "Old" },
        "x/a.tex",
      ],
    ] as const) {
      using h = setup({ "main.tex": root, ...extra });
      h.optimistic.set(pending, "New");
      expect((await h.prepare()).ok).toBe(false);
      expect(h.writes).toEqual([]);
    }
  });

  it("reads disk again before it reports the files current", async () => {
    for (const [before, after] of [
      ["Old", "New"],
      ["Old", null],
      [null, "New"],
    ] as const) {
      const h = setup({
        "main.tex": "\\input{a}\\input{gate}",
        "gate.tex": "\\input{last}",
        "last.tex": "End.",
        ...(before === null ? {} : { "a.tex": before }),
      });
      h.readGate.set("last.tex", async () => {
        h.readGate.delete("last.tex");
        if (after === null) h.disk.delete("a.tex");
        else h.disk.set("a.tex", after);
      });
      expect((await h.prepare()).ok, "a.tex: " + before + " -> " + after).toBe(false);
    }
  });

  it("stops without writing when a chapter moves on disk under its save", async () => {
    // The re-check's probe: only the first line is edited; the second changes on disk just
    // before the save compares revisions. The build writes nothing computed against the old.
    using h = setup({ "main.tex": "\\input{a}", "a.tex": "Old.\nEnd.\n" });
    await h.draft("a.tex", "Mine.\nEnd.\n");
    h.writeGate.set("a.tex", async () => {
      h.disk.set("a.tex", "Old.\nOutside.\n");
    });
    const result = await h.prepare();
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("a.tex")).toBe("Old.\nOutside.\n");
  });

  it("writes nothing more once a save meets a conflict, and keeps no text over it", async () => {
    // The review's steps (M3): the first chapter's save meets a conflict; the second chapter is
    // not written, and the first is not saved over the other text once preparation has ended.
    using h = setup({ "main.tex": "\\input{a}\\input{b}", "a.tex": "Old a.", "b.tex": "Old b." });
    const first = await h.open("a.tex");
    const second = await h.open("b.tex");
    first.change("Mine a.", first.getSnapshot().editVersion);
    second.change("Mine b.", second.getSnapshot().editVersion);
    h.writeGate.set("a.tex", async () => {
      h.disk.set("a.tex", "Theirs a.");
    });
    expect((await h.prepare()).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("a.tex")).toBe("Theirs a.");
    expect(h.disk.get("b.tex")).toBe("Old b.");
  });

  it.each(["disk check", "root save", "another edit"])(
    "accepts only the sampled chapter's autosave during %s",
    async (stage) => {
      using h = setup({ "main.tex": "Original", "chapter.tex": "Old" });
      const root = await h.open("main.tex");
      const chapter = await h.open("chapter.tex");
      root.change("\\input{chapter}", root.getSnapshot().editVersion);
      chapter.change("Updated", chapter.getSnapshot().editVersion);
      const gate = Promise.withResolvers<void>();
      if (stage !== "root save") h.readGate.set("chapter.tex", () => gate.promise);
      h.writeGate.set("main.tex", () => gate.promise);
      const preparing = h.prepare(root);
      const changed = stage === "another edit";
      if (changed) {
        await vi.advanceTimersByTimeAsync(0);
        chapter.change("Other", chapter.getSnapshot().editVersion);
        await chapter.flushNow();
      } else await vi.advanceTimersByTimeAsync(60_000);
      expect(h.writes).toEqual(["chapter.tex"]);
      gate.resolve();
      const result = await preparing;
      expect(result.ok).toBe(!changed);
      if (result.ok) {
        expect(result.isCurrent()).toBe(true);
        expect(result.revisions.get("chapter.tex")).toBe(revision("Updated"));
      }
      expect(h.writes).toEqual(changed ? ["chapter.tex"] : ["chapter.tex", "main.tex"]);
    },
  );

  it.each(["disk check", "first save", "edit then undo"])(
    "stops before saving another chapter when the root changes during %s",
    async (stage) => {
      using h = setup({ "main.tex": "Original", "first.tex": "First", "last.tex": "Last" });
      const root = await h.open("main.tex");
      const first = await h.open("first.tex");
      const last = await h.open("last.tex");
      const includes = "\\input{first}\\input{last}";
      root.change(includes, root.getSnapshot().editVersion);
      first.change("Saving", first.getSnapshot().editVersion);
      last.change("Draft", last.getSnapshot().editVersion);
      const gate = Promise.withResolvers<void>();
      if (stage === "first save") h.writeGate.set("first.tex", () => gate.promise);
      else h.readGate.set("last.tex", () => gate.promise);
      const preparing = h.prepare(root);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.writes).toEqual(stage === "first save" ? ["main.tex"] : []);
      root.change("No chapters", root.getSnapshot().editVersion);
      if (stage === "edit then undo") root.change(includes, root.getSnapshot().editVersion);
      gate.resolve();
      expect((await preparing).ok).toBe(false);
      expect(h.writes).toEqual(stage === "first save" ? ["main.tex", "first.tex"] : []);
      expect(last.getSnapshot().draftSource).toBe("Draft");
    },
  );

  it("does not save a chapter if the unopened root gains a draft during preflight", async () => {
    using h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "Old" });
    await h.draft("chapter.tex", "Draft");
    const gate = Promise.withResolvers<void>();
    h.readGate.set("chapter.tex", () => gate.promise);
    const preparing = h.prepare();
    await vi.advanceTimersByTimeAsync(0);
    await h.draft("main.tex", "No chapter");
    gate.resolve();
    expect((await preparing).ok).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("stops when a session's baseline moves after its file was sampled", async () => {
    using h = setup({
      "main.tex": "\\input{a}\\input{gate}",
      "gate.tex": "\\input{last}",
      "a.tex": "Old",
      "last.tex": "End.",
    });
    const chapter = await h.open("a.tex");
    h.readGate.set("last.tex", async () => {
      h.readGate.delete("last.tex");
      h.disk.set("a.tex", "New");
      await chapter.refresh();
    });
    expect((await h.prepare()).ok).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("ignores unrelated dirty files but refuses a failed included save", async () => {
    using h = setup({
      "main.tex": "\\input{chapter}",
      "chapter.tex": "old",
      "unrelated.tex": "old",
    });
    await h.draft("unrelated.tex", "other");
    h.fail.add("unrelated.tex");
    expect((await h.prepare()).ok).toBe(true);
    expect(h.writes).toEqual([]);
    await h.draft("chapter.tex", "new");
    h.fail.add("chapter.tex");
    expect((await h.prepare()).ok).toBe(false);
    expect(h.disk.get("chapter.tex")).toBe("old");
  });

  it("waits for a chapter's admission already in flight", async () => {
    using h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "old" });
    const gate = Promise.withResolvers<void>();
    h.readGate.set("chapter.tex", () => gate.promise);
    const opening = h.draft("chapter.tex", "new");
    let done = false;
    const preparation = h.prepare().then((result) => {
      done = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    gate.resolve();
    await opening;
    expect((await preparation).ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new");
  });

  it("includes a dependency introduced when a pending field is finished", async () => {
    using h = setup({ "main.tex": "old", "chapter.tex": "old chapter" });
    const root = await h.open("main.tex");
    await h.draft("chapter.tex", "new chapter");
    h.pendingField(root, "\\input{chapter}");
    const result = await h.prepare();
    expect(result.ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new chapter");
    if (result.ok) expect([...result.revisions.keys()]).toEqual(["main.tex", "chapter.tex"]);
  });

  it("saves no file a finished field removes from the document", async () => {
    // The review's probe: finishing the root's field removed `\input{a}`, then a.tex was saved.
    using h = setup({ "main.tex": "\\input{a}", "a.tex": "Old." });
    const root = await h.open("main.tex");
    await h.draft("a.tex", "New.");
    h.pendingField(root, "No input.");
    const result = await h.prepare();
    expect(h.writes).toEqual(["main.tex"]);
    expect(h.disk.get("a.tex")).toBe("Old.");
    if (result.ok) expect([...result.revisions.keys()]).toEqual(["main.tex"]);
  });

  it("asks for a package a preamble input names and saves the chapter after it", async () => {
    // The re-check's probe: a harmless package loaded from a file the preamble reads.
    using h = setup({
      "main.tex":
        "\\documentclass{article}\n\\input{config}\n\\begin{document}\n\\input{a}\n\\end{document}\n",
      "config.tex": "\\usepackage{notes}\n",
      "notes.sty": "\\newtheorem{claim}{Claim}\n",
      "a.tex": "Old.\n",
    });
    await h.draft("a.tex", "New.\n");
    const result = await h.prepare();
    expect(result.ok).toBe(true);
    expect(h.writes).toEqual(["a.tex"]);
    if (result.ok) expect(result.revisions.has("notes.sty")).toBe(true);
  });

  it("refuses a dirty chapter when a literal dependency changes input (N1, N2)", async () => {
    for (const [load, dependency] of [
      ...literalDependencies,
      ["\\declare@file@substitution{base.sty}{other.sty}\\RequirePackage{base}", "other.sty"],
      ["\\declare@file@substitution{a.tex}{b.tex}", "b.tex"],
    ] as const) {
      const local = dependency === "base.cls";
      using h = setup({
        "main.tex":
          (local ? "\\documentclass{local}" : "\\documentclass{article}\\usepackage{notes}") +
          "\\begin{document}\\input{a}\\input{c}\\end{document}",
        [local ? "local.cls" : "notes.sty"]: load,
        [dependency]: "\\renewcommand{\\input}[1]{}",
        "base.sty": "\\relax",
        "a.tex": "First.\n",
        "c.tex": "Chapter.\n",
      });
      await h.draft("c.tex", "Edited.\n");
      expect((await h.prepare()).ok, load).toBe(false);
      expect(h.writes, load).toEqual([]);
    }
  });

  it("saves only packages and chapters TeX reads for certain", async () => {
    // The review's probes: a skipped package, a package a loaded one skips, and a chapter after
    // a document ended in another input.
    for (const [root, extra, drafted] of [
      [
        "\\documentclass{article}\n\\iffalse\\usepackage{notes}\\fi\n\\begin{document}\nText.\n\\end{document}",
        { "notes.sty": "\\newcommand{\\note}{N}\n" },
        "notes.sty",
      ],
      [
        withNotes,
        { "notes.sty": "\\iffalse\\RequirePackage{extra}\\fi\n", "extra.sty": "\\relax\n" },
        "extra.sty",
      ],
      [
        "\\documentclass{article}\n\\begin{document}\n\\input{finish}\n\\input{a}\n\\end{document}",
        { "finish.tex": "Finish.\n\\end{document}\n", "a.tex": "Old.\n" },
        "a.tex",
      ],
      [
        withNotes,
        {
          "notes.sty": "\\def\\dynamic{defs.dtx}\\input{\\dynamic}\\RequirePackage{unused}",
          "defs.dtx": "\\renewcommand{\\RequirePackage}[1]{}",
          "unused.sty": "\\relax",
        },
        "unused.sty",
      ],
      [
        withNotes,
        {
          "notes.sty": "\\declare@file@substitution{base.sty}{other.sty}\\RequirePackage{base}",
          "base.sty": "\\relax",
          "other.sty": "\\relax",
        },
        "base.sty",
      ],
    ] as const) {
      using h = setup({ "main.tex": root, ...extra });
      await h.draft(drafted, "% New.\n");
      await h.prepare();
      expect(h.writes).toEqual([]);
      expect(h.disk.get(drafted)).toBe(extra[drafted as keyof typeof extra]);
    }
  });

  it("writes every file under the revision it read", async () => {
    // A chapter changed on disk after its draft began is not overwritten by that draft.
    using h = setup({ "main.tex": "\\input{a}", "a.tex": "Old." });
    await h.draft("a.tex", "New.");
    h.disk.set("a.tex", "Theirs.");
    expect((await h.prepare()).ok).toBe(false);
    expect(h.disk.get("a.tex")).toBe("Theirs.");
    expect(h.writes).toEqual([]);
  });

  it("refuses an unfinished field in a separately opened included chapter", async () => {
    using h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "old" });
    h.inputs.register({
      target: { ...target, relativePath: "chapter.tex" },
      root: "chapter.tex",
      pending: () => true,
      finish: () => false,
      inspect: () => "unconverted",
      commit: () => "unconverted",
    });
    const result = await h.prepare();
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("refuses an unsaved generic include without installing a second saver", async () => {
    using h = setup({ "main.tex": "\\input{data.txt}", "data.txt": "old" });
    h.optimistic.set("data.txt", "new");
    expect((await h.prepare()).ok).toBe(false);
    expect(h.registry.has({ ...target, relativePath: "data.txt" })).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("notices an unknown chapter edit that arrives during an awaited save", async () => {
    using h = setup({ "main.tex": "\\input{\\chapter}", "chapter.tex": "old" });
    const root = await h.open("main.tex");
    const chapter = await h.open("chapter.tex");
    root.change("\\input{\\chapter}\nEdited root", root.getSnapshot().editVersion);
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    h.writeGate.set("main.tex", () => {
      started.resolve();
      return gate.promise;
    });
    const writing = root.flushNow();
    const preparation = h.prepare();
    await started.promise;
    chapter.change("new", chapter.getSnapshot().editVersion);
    gate.resolve();
    await writing;
    expect((await preparation).ok).toBe(false);
  });

  it("checks unresolved dependency ownership before skipping other pending work", async () => {
    using h = setup({ "main.tex": "\\input{\\chapter}", "chapter.tex": "old" });
    expect((await h.prepare()).ok).toBe(true);
    await h.draft("chapter.tex", "new");
    expect((await h.prepare()).ok).toBe(false);
    expect(h.writes).toEqual([]);
  });
});

describe("compiler changes through the document owner", () => {
  it("saves pending source and Visual fields before persisting the root compiler", async () => {
    using h = setup({
      "main.tex": "\\documentclass{article}\n\\input{chapter}\n",
      "chapter.tex": "old chapter",
    });
    const root = await h.open("main.tex");
    const chapter = await h.open("chapter.tex");
    root.change(
      `${root.getSnapshot().draftSource}% pending source\n`,
      root.getSnapshot().editVersion,
    );
    h.pendingField(chapter, "pending Visual field");
    const result = await h.changeCompiler(root, "xelatex");
    expect(result).toEqual({ ok: true });
    const reopened = await h.read(target);
    expect(declaredLatexCompiler(reopened.source)).toBe("xelatex");
    expect(reopened.source).toBe(
      "% !TEX program = xelatex\n\\documentclass{article}\n\\input{chapter}\n% pending source\n",
    );
    expect(h.disk.get("chapter.tex")).toBe("pending Visual field");
    expect(root.getSnapshot().pending).toBe(false);
  });

  it("refuses a fragment owner without saving or changing either file", async () => {
    using h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "chapter" });
    const chapter = await h.open("chapter.tex");
    const result = await h.changeCompiler(chapter, "lualatex");
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("main.tex")).toBe("\\input{chapter}");
    expect(chapter.getSnapshot().draftSource).toBe("chapter");
  });

  it("does not touch source or pending fields while recovery is blocked", async () => {
    using h = setup({ "main.tex": "root" });
    const root = await h.open("main.tex");
    root.retainPendingInput({ message: "unfinished field", payload: { text: "retained" } });
    const result = await h.changeCompiler(root, "pdflatex", true);
    expect(result.ok).toBe(false);
    expect(root.getPendingInput()).toEqual({
      message: "unfinished field",
      payload: { text: "retained" },
    });
    expect(root.getSnapshot().draftSource).toBe("root");
    expect(h.writes).toEqual([]);
  });
});
