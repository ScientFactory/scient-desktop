import { EnvironmentId, ProjectReadFileError } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  MarkdownPersistenceRegistry,
  keepBothVersions,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { MarkdownPersistenceTarget } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../markdownEditor/persistence/markdownDraftCheckpointTestkit";
import { LatexDocumentInputs } from "./latexDocumentInputs";
import { prepareLatexDocument } from "./prepareLatexDocument";
import { changeLatexDocumentCompiler } from "./changeLatexDocumentCompiler";
import { declaredLatexCompiler } from "./latexCompiler";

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
  const open = (path: string) => registry.open({ ...target, relativePath: path });
  return {
    disk,
    writes,
    fail,
    denied,
    readGate,
    writeGate,
    registry,
    inputs,
    optimistic,
    options,
    open,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("document preparation without a mounted Visual editor", () => {
  it("flushes a retained chapter while reading unopened dependencies without acquiring writers", async () => {
    const h = setup({
      "main.tex": "\\input{chapter}\\input{unopened}",
      "chapter.tex": "old",
      "unopened.tex": "untouched",
    });
    const chapter = await h.open("chapter.tex");
    chapter.change("new", chapter.getSnapshot().editVersion);
    chapter.release();
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new");
    expect(h.writes).toEqual(["chapter.tex"]);
    expect(h.registry.has(target)).toBe(false);
    expect(h.registry.has({ ...target, relativePath: "unopened.tex" })).toBe(false);
    if (result.ok) expect(result.revisions.get("chapter.tex")).toBe(revision("new"));
  });

  it("discovers an include added on disk before the root's watch hint arrives", async () => {
    const h = setup({ "main.tex": "Original root", "chapter.tex": "old" });
    const root = await h.open("main.tex");
    const chapter = await h.open("chapter.tex");
    chapter.change("new", chapter.getSnapshot().editVersion);
    h.disk.set("main.tex", "\\input{chapter}");
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(true);
    expect(root.getSnapshot().draftSource).toBe("\\input{chapter}");
    expect(h.disk.get("chapter.tex")).toBe("new");
    if (result.ok) expect(result.revisions.has("chapter.tex")).toBe(true);
    root.release();
    chapter.release();
  });

  it("prepares around a chapter that is not there but stops at one it may not read", async () => {
    // The review's probe, on a host that cannot also prove the absence race-free.
    const h = setup({ "main.tex": "Before.\n\n\\input{gone}\n\n\\input{locked}\n\nAfter." });
    h.disk.set("locked.tex", "Locked.");
    h.denied.add("locked.tex");
    const blocked = await prepareLatexDocument(target, h.options);
    expect(blocked.ok).toBe(false);
    h.denied.clear();
    const prepared = await prepareLatexDocument(target, h.options);
    expect(prepared.ok).toBe(true);
    if (prepared.ok) expect([...prepared.revisions.keys()]).toEqual(["main.tex", "locked.tex"]);
  });

  it("does not report a document current while a file TeX reads is unsaved elsewhere", async () => {
    // The review's three probes: \InputIfFileExists, a project package, and an \input on the
    // line of an \endinput, each with text another editor has not saved.
    const unsaved = async (root: string, files: Record<string, string>, pending: string) => {
      const h = setup({ "main.tex": root, ...files });
      h.optimistic.set(pending, "New");
      return prepareLatexDocument(target, h.options);
    };
    expect(
      (
        await unsaved(
          "\\InputIfFileExists{chapter.tex}{}{}",
          { "chapter.tex": "Old" },
          "chapter.tex",
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await unsaved(
          "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}",
          { "notes.sty": "Old" },
          "notes.sty",
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await unsaved(
          "\\input{gate}",
          { "gate.tex": "Text.\\endinput\\input{chapter}\nIgnored.", "chapter.tex": "Old" },
          "chapter.tex",
        )
      ).ok,
    ).toBe(false);
    // A file an include names that is not there yet, with unsaved text for it.
    expect((await unsaved("\\input{gone}", {}, "gone.tex")).ok).toBe(false);
    // An open package with unsaved work is saved first and becomes one of the document's files.
    const h = setup({
      "main.tex":
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n\\input{gate}\n\\end{document}",
      "notes.sty": "Old",
      "gate.tex": "Text.\\endinput\\input{chapter}",
      "chapter.tex": "Old",
    });
    expect(await prepareLatexDocument(target, h.options)).toMatchObject({ ok: true });
    const notes = await h.open("notes.sty");
    notes.change("New", notes.getSnapshot().editVersion);
    notes.release();
    const prepared = await prepareLatexDocument(target, h.options);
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
    const probe = async (root: string, draft: string, extra: Record<string, string> = {}) => {
      const h = setup({ "main.tex": root, "a.tex": "Old.", ...extra });
      const chapter = await h.open("a.tex");
      chapter.change(draft, chapter.getSnapshot().editVersion);
      return { h, chapter };
    };
    for (const [root, draft, extra] of [
      [
        "\\documentclass{article}\n\\def\\dest{a}\\usepackage{notes}\n\\begin{document}\n\\input{\\dest}\n\\end{document}",
        "New.",
        { "notes.sty": "\\def\\dest{b}\n" },
      ],
      ["\\input{a}", "\\verb|oops!", {}],
    ] as const) {
      const { h, chapter } = await probe(root, draft, extra);
      expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
      expect(h.writes).toEqual([]);
      expect(h.disk.get("a.tex")).toBe("Old.");
      chapter.release();
    }
    // A chapter the document reads, with a draft, on a workspace that refuses its read.
    const { h, chapter } = await probe("\\input{a}", "New.");
    h.denied.add("a.tex");
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.writes).toEqual([]);
    chapter.release();
  });

  it("refuses while an input it does not follow has unsaved text", async () => {
    // The review's probes: a loop body, a package's own input, and a custom search path where
    // the literal name is not there.
    for (const [root, extra, pending] of [
      ["\\loop\\input{a}\\iffalse\\repeat", { "a.tex": "Old" }, "a.tex"],
      [
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}",
        { "notes.sty": "\\input{a}\n", "a.tex": "Old" },
        "a.tex",
      ],
      [
        "\\makeatletter\\def\\input@path{{x/}}\\makeatother\\input{a}",
        { "x/a.tex": "Old" },
        "x/a.tex",
      ],
    ] as const) {
      const h = setup({ "main.tex": root, ...extra });
      h.optimistic.set(pending, "New");
      expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
      expect(h.writes).toEqual([]);
    }
  });

  it("reads disk again before it reports the files current", async () => {
    // The review's probe: an unopened chapter changes, goes or appears during the last read.
    const during = async (
      initial: Record<string, string>,
      change: (disk: Map<string, string>) => void,
    ) => {
      const h = setup({
        "main.tex": "\\input{a}\\input{gate}",
        "gate.tex": "\\input{last}",
        "last.tex": "End.",
        ...initial,
      });
      h.readGate.set("last.tex", async () => {
        h.readGate.delete("last.tex");
        change(h.disk);
      });
      return prepareLatexDocument(target, h.options);
    };
    // Not prepared: a build reads the files as sampled, or not at all.
    expect((await during({ "a.tex": "Old" }, (disk) => disk.set("a.tex", "New"))).ok).toBe(false);
    expect((await during({ "a.tex": "Old" }, (disk) => disk.delete("a.tex"))).ok).toBe(false);
    expect((await during({}, (disk) => disk.set("a.tex", "New"))).ok).toBe(false);
  });

  it("stops without writing when a chapter moves on disk under its save", async () => {
    // The re-check's probe: only the first line is edited; the second changes on disk just
    // before the save compares revisions. The build writes nothing computed against the old.
    const h = setup({ "main.tex": "\\input{a}", "a.tex": "Old.\nEnd.\n" });
    const chapter = await h.open("a.tex");
    chapter.change("Mine.\nEnd.\n", chapter.getSnapshot().editVersion);
    h.writeGate.set("a.tex", async () => {
      h.disk.set("a.tex", "Old.\nOutside.\n");
    });
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("a.tex")).toBe("Old.\nOutside.\n");
    chapter.release();
  });

  it("writes nothing more once a save meets a conflict, and keeps no text over it", async () => {
    // The review's steps (M3): the first chapter's save meets a conflict; the second chapter is
    // not written, and the first is not saved over the other text once preparation has ended.
    const h = setup({ "main.tex": "\\input{a}\\input{b}", "a.tex": "Old a.", "b.tex": "Old b." });
    const first = await h.open("a.tex");
    const second = await h.open("b.tex");
    first.change("Mine a.", first.getSnapshot().editVersion);
    second.change("Mine b.", second.getSnapshot().editVersion);
    h.writeGate.set("a.tex", async () => {
      h.disk.set("a.tex", "Theirs a.");
    });
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("a.tex")).toBe("Theirs a.");
    expect(h.disk.get("b.tex")).toBe("Old b.");
    first.release();
    second.release();
  });

  it.each(["disk check", "root save", "another edit"])(
    "accepts only the sampled chapter's autosave during %s",
    async (stage) => {
      const h = setup({ "main.tex": "Original", "chapter.tex": "Old" });
      const root = await h.open("main.tex");
      const chapter = await h.open("chapter.tex");
      root.change("\\input{chapter}", root.getSnapshot().editVersion);
      chapter.change("Updated", chapter.getSnapshot().editVersion);
      const gate = Promise.withResolvers<void>();
      if (stage !== "root save") h.readGate.set("chapter.tex", () => gate.promise);
      h.writeGate.set("main.tex", () => gate.promise);
      const preparing = prepareLatexDocument(target, { ...h.options, selected: root });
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
      root.release();
      chapter.release();
    },
  );

  it.each(["disk check", "first save", "edit then undo"])(
    "stops before saving another chapter when the root changes during %s",
    async (stage) => {
      const h = setup({ "main.tex": "Original", "first.tex": "First", "last.tex": "Last" });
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
      const preparing = prepareLatexDocument(target, { ...h.options, selected: root });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.writes).toEqual(stage === "first save" ? ["main.tex"] : []);
      root.change("No chapters", root.getSnapshot().editVersion);
      if (stage === "edit then undo") root.change(includes, root.getSnapshot().editVersion);
      gate.resolve();
      expect((await preparing).ok).toBe(false);
      expect(h.writes).toEqual(stage === "first save" ? ["main.tex", "first.tex"] : []);
      expect(last.getSnapshot().draftSource).toBe("Draft");
      for (const lease of [root, first, last]) lease.release();
    },
  );

  it("does not save a chapter if the unopened root gains a draft during preflight", async () => {
    const h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "Old" });
    const chapter = await h.open("chapter.tex");
    chapter.change("Draft", chapter.getSnapshot().editVersion);
    const gate = Promise.withResolvers<void>();
    h.readGate.set("chapter.tex", () => gate.promise);
    const preparing = prepareLatexDocument(target, h.options);
    await vi.advanceTimersByTimeAsync(0);
    const root = await h.open("main.tex");
    root.change("No chapter", root.getSnapshot().editVersion);
    gate.resolve();
    expect((await preparing).ok).toBe(false);
    expect(h.writes).toEqual([]);
    chapter.release();
    root.release();
  });

  it("stops when a session's baseline moves after its file was sampled", async () => {
    const h = setup({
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
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.writes).toEqual([]);
    chapter.release();
  });

  it("ignores unrelated dirty files but refuses a failed included save", async () => {
    const h = setup({
      "main.tex": "\\input{chapter}",
      "chapter.tex": "old",
      "unrelated.tex": "old",
    });
    const unrelated = await h.open("unrelated.tex");
    unrelated.change("other", unrelated.getSnapshot().editVersion);
    h.fail.add("unrelated.tex");
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(true);
    expect(h.writes).toEqual([]);
    const chapter = await h.open("chapter.tex");
    chapter.change("new", chapter.getSnapshot().editVersion);
    h.fail.add("chapter.tex");
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.disk.get("chapter.tex")).toBe("old");
    chapter.release();
    unrelated.release();
  });

  it("waits for a chapter's admission already in flight", async () => {
    const h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "old" });
    const gate = Promise.withResolvers<void>();
    h.readGate.set("chapter.tex", () => gate.promise);
    const opening = h.open("chapter.tex").then((lease) => {
      lease.change("new", lease.getSnapshot().editVersion);
      return lease;
    });
    let done = false;
    const preparation = prepareLatexDocument(target, h.options).then((result) => {
      done = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    gate.resolve();
    const lease = await opening;
    expect((await preparation).ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new");
    lease.release();
  });

  it("includes a dependency introduced when a pending field is finished", async () => {
    const h = setup({ "main.tex": "old", "chapter.tex": "old chapter" });
    const root = await h.open("main.tex");
    const chapter = await h.open("chapter.tex");
    chapter.change("new chapter", chapter.getSnapshot().editVersion);
    let pending = true;
    h.inputs.register({
      target,
      root: "main.tex",
      pending: () => pending,
      finish: () => {
        if (pending) root.change("\\input{chapter}", root.getSnapshot().editVersion);
        pending = false;
        return true;
      },
      inspect: () => (pending ? "unconverted" : "clean"),
      commit: () => (pending ? "unconverted" : "clean"),
    });
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(true);
    expect(h.disk.get("chapter.tex")).toBe("new chapter");
    if (result.ok) expect([...result.revisions.keys()]).toEqual(["main.tex", "chapter.tex"]);
    root.release();
    chapter.release();
  });

  it("saves no file a finished field removes from the document", async () => {
    // The review's probe: finishing the root's field removed `\input{a}`, then a.tex was saved.
    const h = setup({ "main.tex": "\\input{a}", "a.tex": "Old." });
    const root = await h.open("main.tex");
    const chapter = await h.open("a.tex");
    chapter.change("New.", chapter.getSnapshot().editVersion);
    let pending = true;
    h.inputs.register({
      target,
      root: "main.tex",
      pending: () => pending,
      finish: () => {
        if (pending) root.change("No input.", root.getSnapshot().editVersion);
        pending = false;
        return true;
      },
      inspect: () => (pending ? "unconverted" : "clean"),
      commit: () => (pending ? "unconverted" : "clean"),
    });
    const result = await prepareLatexDocument(target, h.options);
    expect(h.writes).toEqual(["main.tex"]);
    expect(h.disk.get("a.tex")).toBe("Old.");
    if (result.ok) expect([...result.revisions.keys()]).toEqual(["main.tex"]);
    root.release();
    chapter.release();
  });

  it("asks for a package a preamble input names and saves the chapter after it", async () => {
    // The re-check's probe: a harmless package loaded from a file the preamble reads.
    const h = setup({
      "main.tex":
        "\\documentclass{article}\n\\input{config}\n\\begin{document}\n\\input{a}\n\\end{document}\n",
      "config.tex": "\\usepackage{notes}\n",
      "notes.sty": "\\newtheorem{claim}{Claim}\n",
      "a.tex": "Old.\n",
    });
    const chapter = await h.open("a.tex");
    chapter.change("New.\n", chapter.getSnapshot().editVersion);
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(true);
    expect(h.writes).toEqual(["a.tex"]);
    if (result.ok) expect(result.revisions.has("notes.sty")).toBe(true);
    chapter.release();
  });

  it("refuses a dirty chapter when a literal dependency changes input (N1, N2)", async () => {
    for (const [load, dependency] of [
      ['\\input{"defs.dtx"}', "defs.dtx"],
      ["\\newcommand{\\runsetup}{\\input defs.dtx }\\runsetup", "defs.dtx"],
      ["\\RequirePackageWithOptions{defs}", "defs.sty"],
      ["\\LoadClassWithOptions{base}", "base.cls"],
      ["\\declare@file@substitution{base.sty}{other.sty}\\RequirePackage{base}", "other.sty"],
      ["\\declare@file@substitution{a.tex}{b.tex}", "b.tex"],
    ] as const) {
      const local = dependency === "base.cls";
      const h = setup({
        "main.tex":
          (local ? "\\documentclass{local}" : "\\documentclass{article}\\usepackage{notes}") +
          "\\begin{document}\\input{a}\\input{c}\\end{document}",
        [local ? "local.cls" : "notes.sty"]: load,
        [dependency]: "\\renewcommand{\\input}[1]{}",
        "base.sty": "\\relax",
        "a.tex": "First.\n",
        "c.tex": "Chapter.\n",
      });
      const chapter = await h.open("c.tex");
      chapter.change("Edited.\n", chapter.getSnapshot().editVersion);
      expect((await prepareLatexDocument(target, h.options)).ok, load).toBe(false);
      expect(h.writes, load).toEqual([]);
      chapter.release();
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
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}",
        { "notes.sty": "\\iffalse\\RequirePackage{extra}\\fi\n", "extra.sty": "\\relax\n" },
        "extra.sty",
      ],
      [
        "\\documentclass{article}\n\\begin{document}\n\\input{finish}\n\\input{a}\n\\end{document}",
        { "finish.tex": "Finish.\n\\end{document}\n", "a.tex": "Old.\n" },
        "a.tex",
      ],
      [
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}",
        {
          "notes.sty": "\\def\\dynamic{defs.dtx}\\input{\\dynamic}\\RequirePackage{unused}",
          "defs.dtx": "\\renewcommand{\\RequirePackage}[1]{}",
          "unused.sty": "\\relax",
        },
        "unused.sty",
      ],
      [
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\nText.\n\\end{document}",
        {
          "notes.sty": "\\declare@file@substitution{base.sty}{other.sty}\\RequirePackage{base}",
          "base.sty": "\\relax",
          "other.sty": "\\relax",
        },
        "base.sty",
      ],
    ] as const) {
      const h = setup({ "main.tex": root, ...extra });
      const session = await h.open(drafted);
      session.change("% New.\n", session.getSnapshot().editVersion);
      await prepareLatexDocument(target, h.options);
      expect(h.writes).toEqual([]);
      expect(h.disk.get(drafted)).toBe(extra[drafted as keyof typeof extra]);
      session.release();
    }
  });

  it("writes every file under the revision it read", async () => {
    // A chapter changed on disk after its draft began is not overwritten by that draft.
    const h = setup({ "main.tex": "\\input{a}", "a.tex": "Old." });
    const chapter = await h.open("a.tex");
    chapter.change("New.", chapter.getSnapshot().editVersion);
    h.disk.set("a.tex", "Theirs.");
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.disk.get("a.tex")).toBe("Theirs.");
    expect(h.writes).toEqual([]);
    chapter.release();
  });

  it("refuses an unfinished field in a separately opened included chapter", async () => {
    const h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "old" });
    h.inputs.register({
      target: { ...target, relativePath: "chapter.tex" },
      root: "chapter.tex",
      pending: () => true,
      finish: () => false,
      inspect: () => "unconverted",
      commit: () => "unconverted",
    });
    const result = await prepareLatexDocument(target, h.options);
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("refuses an unsaved generic include without installing a second saver", async () => {
    const h = setup({ "main.tex": "\\input{data.txt}", "data.txt": "old" });
    h.optimistic.set("data.txt", "new");
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.registry.has({ ...target, relativePath: "data.txt" })).toBe(false);
    expect(h.writes).toEqual([]);
  });

  it("notices an unknown chapter edit that arrives during an awaited save", async () => {
    const h = setup({ "main.tex": "\\input{\\chapter}", "chapter.tex": "old" });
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
    const preparation = prepareLatexDocument(target, h.options);
    await started.promise;
    chapter.change("new", chapter.getSnapshot().editVersion);
    gate.resolve();
    await writing;
    expect((await preparation).ok).toBe(false);
    root.release();
    chapter.release();
  });

  it("checks unresolved dependency ownership before skipping other pending work", async () => {
    const h = setup({ "main.tex": "\\input{\\chapter}", "chapter.tex": "old" });
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(true);
    const chapter = await h.open("chapter.tex");
    chapter.change("new", chapter.getSnapshot().editVersion);
    expect((await prepareLatexDocument(target, h.options)).ok).toBe(false);
    expect(h.writes).toEqual([]);
    chapter.release();
  });
});

describe("compiler changes through the document owner", () => {
  it("saves pending source and Visual fields before persisting the root compiler", async () => {
    const h = setup({
      "main.tex": "\\documentclass{article}\n\\input{chapter}\n",
      "chapter.tex": "old chapter",
    });
    const root = await h.open("main.tex");
    const chapter = await h.open("chapter.tex");
    root.change(
      `${root.getSnapshot().draftSource}% pending source\n`,
      root.getSnapshot().editVersion,
    );
    let pendingField = true;
    h.inputs.register({
      target: { ...target, relativePath: "chapter.tex" },
      root: "main.tex",
      pending: () => pendingField,
      finish: () => {
        if (pendingField) chapter.change("pending Visual field", chapter.getSnapshot().editVersion);
        pendingField = false;
        return true;
      },
      inspect: () => (pendingField ? "unconverted" : "clean"),
      commit: () => (pendingField ? "unconverted" : "clean"),
    });
    const result = await changeLatexDocumentCompiler({
      target,
      lease: root,
      compiler: "xelatex",
      blocked: () => false,
      isActive: () => true,
      prepare: async () => {
        const prepared = await prepareLatexDocument(target, { ...h.options, selected: root });
        return prepared.ok ? prepared : null;
      },
    });
    expect(result).toEqual({ ok: true });
    const reopened = await h.options.read(target);
    expect(declaredLatexCompiler(reopened.source)).toBe("xelatex");
    expect(reopened.source).toBe(
      "% !TEX program = xelatex\n\\documentclass{article}\n\\input{chapter}\n% pending source\n",
    );
    expect(h.disk.get("chapter.tex")).toBe("pending Visual field");
    expect(root.getSnapshot().pending).toBe(false);
    root.release();
    chapter.release();
  });

  it("refuses a fragment owner without saving or changing either file", async () => {
    const h = setup({ "main.tex": "\\input{chapter}", "chapter.tex": "chapter" });
    const chapter = await h.open("chapter.tex");
    const result = await changeLatexDocumentCompiler({
      target,
      lease: chapter,
      compiler: "lualatex",
      blocked: () => false,
      isActive: () => true,
      prepare: async () => {
        const prepared = await prepareLatexDocument(target, { ...h.options, selected: chapter });
        return prepared.ok ? prepared : null;
      },
    });
    expect(result.ok).toBe(false);
    expect(h.writes).toEqual([]);
    expect(h.disk.get("main.tex")).toBe("\\input{chapter}");
    expect(chapter.getSnapshot().draftSource).toBe("chapter");
    chapter.release();
  });

  it("does not touch source or pending fields while recovery is blocked", async () => {
    const h = setup({ "main.tex": "root" });
    const root = await h.open("main.tex");
    root.retainPendingInput({ message: "unfinished field", payload: { text: "retained" } });
    const result = await changeLatexDocumentCompiler({
      target,
      lease: root,
      compiler: "pdflatex",
      blocked: () => true,
      isActive: () => true,
      prepare: async () => {
        const prepared = await prepareLatexDocument(target, { ...h.options, selected: root });
        return prepared.ok ? prepared : null;
      },
    });
    expect(result.ok).toBe(false);
    expect(root.getPendingInput()).toEqual({
      message: "unfinished field",
      payload: { text: "retained" },
    });
    expect(root.getSnapshot().draftSource).toBe("root");
    expect(h.writes).toEqual([]);
    root.release();
  });
});
