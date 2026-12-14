// @effect-diagnostics nodeBuiltinImport:off -- Temporary workspaces exercise the Node index directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { parseLatexDependencyDirectives, resolveLatexDocument } from "./LatexProjectIndex.ts";

const workspaces: string[] = [];

async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-latex-index-"));
  workspaces.push(root);
  await Promise.all(
    Object.entries(files).map(async ([relativePath, contents]) => {
      const absolutePath = NodePath.join(root, relativePath);
      await NodeFSP.mkdir(NodePath.dirname(absolutePath), { recursive: true });
      await NodeFSP.writeFile(absolutePath, contents);
    }),
  );
  return root;
}

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((root) => NodeFSP.rm(root, { recursive: true })));
});

describe("parseLatexDependencyDirectives", () => {
  it("ignores comments and literal environments while retaining executable inputs", () => {
    const parsed = parseLatexDependencyDirectives(String.raw`
      % \input{ignored-comment}
      \begin{verbatim}
      \input{ignored-verbatim}
      \end{verbatim}
      \input{sections/intro}
    `);

    expect(parsed.directives).toEqual([
      { command: "input", directory: null, target: "sections/intro" },
    ]);
    expect([...parsed.incompleteReasons]).toEqual([]);
  });

  it("marks a macro-computed input incomplete", () => {
    const parsed = parseLatexDependencyDirectives(String.raw`\input{sections/\chosenSection}`);
    expect(parsed.directives).toEqual([]);
    expect([...parsed.incompleteReasons]).toContain("dynamic-input");
  });

  it("bounds pathological dependency fan-out and reports an incomplete graph", () => {
    const parsed = parseLatexDependencyDirectives(String.raw`\input{chapter}`.repeat(10_001));

    expect(parsed.directives).toHaveLength(10_000);
    expect([...parsed.incompleteReasons]).toContain("scan-limit");
  });

  it("reads a literal bare \\input name as TeX's primitive does", () => {
    // The lab manual's form; a quoted name or one running into a macro stays unknown.
    const parsed = parseLatexDependencyDirectives("\\input 2_dc/dc.tex\n\\input epsf\n");
    expect(parsed.directives).toEqual([
      { command: "input", directory: null, target: "2_dc/dc.tex", primitive: true },
      { command: "input", directory: null, target: "epsf", primitive: true },
    ]);
    expect([...parsed.incompleteReasons]).toEqual([]);
    for (const dynamic of ['\\input "a b" ', "\\input a\\b "])
      expect([...parseLatexDependencyDirectives(dynamic).incompleteReasons]).toContain(
        "dynamic-input",
      );
  });

  it("proves no bare \\input name a condition may skip or a comment may run on", () => {
    // The review's probes: a bare name in skipped text, and one joined to the next line.
    for (const uncertain of [
      "Other book.\n\\iffalse\n\\input a\n\\fi\n",
      "\\newif\\ifdraft\n\\ifdraft\n\\input a\n\\fi\n",
      "\\input intro%\nduction.tex\n",
    ])
      expect([...parseLatexDependencyDirectives(uncertain).incompleteReasons]).toContain(
        "dynamic-input",
      );
    // After the condition closes, and with a space before the comment, the name is proved.
    const parsed = parseLatexDependencyDirectives(
      "\\newif\\ifdraft\n\\ifdraft x\\fi\n$a\\iff b$\n\\input intro %\n",
    );
    expect(parsed.directives).toEqual([
      { command: "input", directory: null, target: "intro", primitive: true },
    ]);
    expect([...parsed.incompleteReasons]).toEqual([]);
  });

  it("reads an argument test before its arguments as no condition, as the web readers do", () => {
    // The re-check's probe, and the same test with a comment line before its arguments.
    for (const test of ["\\ifthenelse{1=1}{}{}", "\\ifthenelse\n% comment\n{1=1}{}{}"]) {
      const parsed = parseLatexDependencyDirectives(`${test}\n\\input ../Ch\n`);
      expect(parsed.directives).toEqual([
        { command: "input", directory: null, target: "../Ch", primitive: true },
      ]);
      expect([...parsed.incompleteReasons]).toEqual([]);
    }
    // Declared as a flag, or before a blank line, it is a condition.
    for (const test of ["\\newif\\ifthenelse\n\\ifthenelse{1=1}", "\\ifthenelse\n\n{1=1}{}{}"])
      expect([
        ...parseLatexDependencyDirectives(`${test}\n\\input ../Ch\n`).incompleteReasons,
      ]).toContain("dynamic-input");
  });

  it("marks unsupported import-package inclusion commands incomplete", () => {
    const parsed = parseLatexDependencyDirectives(String.raw`\inputfrom{chapters}{results}`);
    expect(parsed.directives).toEqual([]);
    expect([...parsed.incompleteReasons]).toContain("unsupported-command");
  });
});

describe("resolveLatexDocument", () => {
  it("resolves an AAA-NATI-shaped included section to its unique main document", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}
        \newcommand{\projectName}{Example}
        \begin{document}
        \input{sections/introduction}
        % \input{sections/appendix}
        \end{document}`,
      "sections/introduction.tex": "Introduction text.",
      "sections/appendix.tex": "Appendix text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "sections/introduction.tex",
    });

    expect(result).toMatchObject({
      _tag: "resolved",
      sourceRelativePath: "sections/introduction.tex",
      rootRelativePath: "main.tex",
      reason: "static-dependency",
      complete: true,
    });
    expect(result.candidates).toEqual([
      {
        rootRelativePath: "main.tex",
        evidence: ["static-dependency"],
        independentlyCompilable: true,
      },
    ]);

    const commented = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "sections/appendix.tex",
    });
    expect(commented._tag).toBe("unresolved");
  });

  it("recognizes a main document whose document class lives in an included preamble", async () => {
    const root = await workspace({
      "main.tex": String.raw`\input{preamble}\begin{document}\input{section}\end{document}`,
      "preamble.tex": String.raw`\documentclass{article}`,
      "section.tex": "Body text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "section.tex",
    });

    expect(result).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      reason: "static-dependency",
    });
  });

  it("follows nested import directories from their declared import base", async () => {
    const root = await workspace({
      "paper/main.tex": String.raw`\documentclass{article}\begin{document}\import{chapters}{index}\end{document}`,
      "paper/chapters/index.tex": String.raw`\subimport{results}{final}`,
      "paper/chapters/results/final.tex": "Final results.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "paper/chapters/results/final.tex",
    });

    expect(result).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "paper/main.tex",
      reason: "static-dependency",
      complete: true,
    });
  });

  it("bounds total graph traversal across a document with many repeated dependencies", async () => {
    const repeatedInputs = String.raw`\input{missing}`.repeat(10_000);
    const helpers = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [`helper-${index}.tex`, repeatedInputs]),
    );
    const helperReferences = Array.from(
      { length: 11 },
      (_, index) => `\\input{helper-${index}}`,
    ).join("");
    const root = await workspace({
      "main.tex": `\\documentclass{article}\\input{chapter}${helperReferences}`,
      "chapter.tex": "Chapter text.",
      ...helpers,
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapter.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("scan-limit");
  });

  it("rejects absolute and workspace-escaping source paths", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}\end{document}`,
    });

    await expect(
      resolveLatexDocument({ workspaceRoot: root, sourceRelativePath: "../outside.tex" }),
    ).rejects.toThrow("stay inside the workspace");
    await expect(
      resolveLatexDocument({
        workspaceRoot: root,
        sourceRelativePath: NodePath.join(root, "main.tex"),
      }),
    ).rejects.toThrow("must be relative");
  });

  it("does not read a requested source through a symlinked parent directory", async () => {
    const root = await workspace({
      "real/main.tex": String.raw`\documentclass{article}\input{chapter}`,
      "real/chapter.tex": "Chapter text.",
    });
    await NodeFSP.symlink("real", NodePath.join(root, "alias"));

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "alias/chapter.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("unreadable-file");
  });

  it("honors and carries an explicit root outside the bounded source index", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}`.padEnd(1_048_577, " "),
      "chapters/chapter.tex": "% !TEX root = ../main.tex\n\\section{Chapter}",
    });

    const byMagicComment = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapters/chapter.tex",
    });
    expect(byMagicComment).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      reason: "magic-comment",
      complete: false,
    });
    expect(byMagicComment.incompleteReasons).toContain("file-too-large");

    const carried = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapters/chapter.tex",
      contextRootRelativePath: "main.tex",
    });
    expect(carried).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      reason: "context",
      complete: false,
    });
  });

  it("returns every plausible root for a shared fragment instead of guessing", async () => {
    const root = await workspace({
      "paper-a.tex": String.raw`\documentclass{article}\input{shared}`,
      "paper-b.tex": String.raw`\documentclass{report}\input{shared}`,
      "shared.tex": "Shared text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "shared.tex",
    });

    expect(result._tag).toBe("ambiguous");
    expect(result.candidates.map((candidate) => candidate.rootRelativePath)).toEqual([
      "paper-a.tex",
      "paper-b.tex",
    ]);
  });

  it("keeps carried document context when the included file is independently compilable", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\input{chapter}`,
      "chapter.tex": String.raw`\documentclass{article}\begin{document}Chapter\end{document}`,
    });

    const direct = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapter.tex",
    });
    expect(direct).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "chapter.tex",
      reason: "self-document",
    });

    const carried = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapter.tex",
      contextRootRelativePath: "main.tex",
    });
    expect(carried).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      reason: "context",
    });
  });

  it("says whether any TeX file of the workspace changes an include command", async () => {
    const answer = async (files: Readonly<Record<string, string>>) =>
      (
        await resolveLatexDocument({
          workspaceRoot: await workspace({
            "main.tex":
              "\\documentclass{article}\n\\begin{document}\n\\input{a}\n\\end{document}\n",
            "a.tex": "A.\n",
            ...files,
          }),
          sourceRelativePath: "a.tex",
        })
      ).includeCommands;
    expect(await answer({})).toBe("unchanged");
    // Wherever it stands: a package, a class part, a file no document loads, a definition body.
    for (const changed of [
      { "notes.sty": "\\renewcommand{\\input}[1]{}\n" },
      { "styles/notes.def": "\\newcommand{\\setup}{\\let\\include\\relax}\n" },
      { "unused/old.tex": "\\renewcommand{\\input}[1]{}\n" },
    ])
      expect(await answer(changed)).toBe("changed");
    for (const plain of [
      { "notes.sty": "% \\renewcommand{\\input}[1]{}\n\\let\\oldinput\\input\n" },
      { "notes.cls": "\\def\\input@path{{chapters/}}\n" },
    ])
      expect(await answer(plain)).toBe("unchanged");
    // A package too large to read whole leaves it unknown.
    expect(await answer({ "big.sty": `%${"x".repeat(1_100_000)}\n` })).toBe("unknown");
  });

  it("resolves a chapter read by a bare \\input to the document that reads it", async () => {
    // The review's lab manual probe: other documents in the project are not offered.
    const root = await workspace({
      "manual.tex":
        "\\documentclass{book}\n\\begin{document}\n\\input 2_dc/dc.tex\n\\end{document}\n",
      "2_dc/dc.tex": "\\chapter{DC}\n",
      "unused_files/old.tex":
        "\\documentclass{article}\n\\begin{document}\nOld.\n\\end{document}\n",
    });
    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "2_dc/dc.tex",
    });
    expect(result).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "manual.tex",
      complete: true,
    });
    expect(result.candidates.map((candidate) => candidate.rootRelativePath)).toEqual([
      "manual.tex",
    ]);
  });

  it("reads a run of spaces in a name as one, and proves no parent beside a file spelled so", async () => {
    // The review's probe (N3): TeX reads `\input{a  name}` as a name.tex.
    const files = {
      "main.tex": "\\documentclass{book}\n\\begin{document}\n\\input{a  name}\n\\end{document}\n",
      "a name.tex": "One space.\n",
    };
    const single = await workspace(files);
    expect(
      await resolveLatexDocument({ workspaceRoot: single, sourceRelativePath: "a name.tex" }),
    ).toMatchObject({ _tag: "resolved", rootRelativePath: "main.tex", complete: true });
    const both = await workspace({ ...files, "a  name.tex": "Two spaces.\n" });
    for (const sourceRelativePath of ["a name.tex", "a  name.tex"]) {
      const result = await resolveLatexDocument({ workspaceRoot: both, sourceRelativePath });
      expect(result.complete).toBe(false);
      expect(result.incompleteReasons).toContain("dynamic-input");
      expect(result).not.toMatchObject({ _tag: "resolved", rootRelativePath: "main.tex" });
    }
  });

  it("does not choose a document whose bare \\input of the file a condition may skip", async () => {
    const root = await workspace({
      "main.tex":
        "\\documentclass{article}\n\\begin{document}\nOther book.\n\\iffalse\n\\input a\n\\fi\n\\end{document}\n",
      "a.tex": "My chapter.\n",
    });
    const result = await resolveLatexDocument({ workspaceRoot: root, sourceRelativePath: "a.tex" });
    expect(result).not.toMatchObject({ rootRelativePath: "main.tex", complete: true });
  });

  it("lists a document known to read the file before other project documents", async () => {
    const root = await workspace({
      "a.tex": "\\documentclass{article}\n\\begin{document}\n\\input{\\x}\n\\end{document}\n",
      "z.tex": "\\documentclass{article}\n\\begin{document}\nZ.\n\\end{document}\n",
      "ch.tex": "% !TEX root = z.tex\nText.\n",
    });
    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "ch.tex",
    });
    expect(result.candidates.map((candidate) => candidate.rootRelativePath)).toEqual([
      "z.tex",
      "a.tex",
    ]);
  });

  it("reads a bare \\input inside an import from where TeX runs", async () => {
    const root = await workspace({
      "main.tex":
        "\\documentclass{article}\n\\usepackage{import}\n\\begin{document}\n\\import{x/}{b}\n\\end{document}\n",
      "x/b.tex": "\\input a \n",
      "x/a.tex": "Inner.",
      "a.tex": "Outer.",
    });
    const outer = await resolveLatexDocument({ workspaceRoot: root, sourceRelativePath: "a.tex" });
    expect(outer).toMatchObject({ _tag: "resolved", rootRelativePath: "main.tex" });
    const inner = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "x/a.tex",
    });
    expect(inner.candidates.map((candidate) => candidate.rootRelativePath)).not.toContain(
      "main.tex",
    );
  });

  it("does not infer a sole static parent when dependency discovery is incomplete", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\input{known}\input{\dynamicName}`,
      "known.tex": "Known text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "known.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("dynamic-input");
    expect(result.candidates.map((candidate) => candidate.rootRelativePath)).toEqual(["main.tex"]);

    const explicitlySelected = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "known.tex",
      contextRootRelativePath: "main.tex",
    });
    expect(explicitlySelected).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      reason: "context",
      complete: false,
    });
  });

  it("still reports later dynamic inputs after finding a static source", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}\input{known}\input{\dynamicName}\end{document}`,
      "known.tex": "Known text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "known.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("dynamic-input");
    expect(result.candidates.map((candidate) => candidate.rootRelativePath)).toEqual(["main.tex"]);
  });

  it("does not claim a complete graph when a dependency escapes the workspace", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}\input{known}\input{../../external}\end{document}`,
      "known.tex": "Known text.",
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "known.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("unsupported-command");
  });

  it("does not auto-select a root when a dependency crosses a skipped symlink", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}\input{chapter}\input{alias}\end{document}`,
      "chapter.tex": "Chapter.",
      "linked-source.tex": "Linked source.",
    });
    await NodeFSP.symlink("linked-source.tex", NodePath.join(root, "alias.tex"));

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapter.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("unreadable-file");
  });

  it("does not let an unrelated dynamic fragment make a known document ambiguous", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\input{known}`,
      "known.tex": "Known text.",
      "unrelated.tex": String.raw`\input{sections/\dynamicName}`,
    });

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "known.tex",
    });

    expect(result).toMatchObject({
      _tag: "resolved",
      rootRelativePath: "main.tex",
      complete: true,
    });
  });

  it("does not auto-select a root when the bounded file index is exhausted", async () => {
    const root = await workspace({
      "main.tex": String.raw`\documentclass{article}\begin{document}\input{chapter}\end{document}`,
      "chapter.tex": "Chapter.",
    });
    for (let batch = 0; batch < 21; batch += 1) {
      await Promise.all(
        Array.from({ length: 100 }, (_, offset) => {
          const index = batch * 100 + offset;
          return NodeFSP.writeFile(NodePath.join(root, `noise-${index}.tex`), "Notes.");
        }),
      );
    }

    const result = await resolveLatexDocument({
      workspaceRoot: root,
      sourceRelativePath: "chapter.tex",
    });

    expect(result).toMatchObject({ _tag: "unresolved", complete: false });
    expect(result.incompleteReasons).toContain("scan-limit");
    expect(result._tag).not.toBe("resolved");
  });
});
