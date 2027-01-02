import { describe, expect, it } from "@effect/vitest";

import {
  MAX_RECORDER_DEPENDENCIES,
  parseLatexmkSources,
  parseLatexPassOutputs,
  parseLatexRecorderManifest,
  parseTectonicMakefileRules,
} from "./flsManifest.ts";

const POSIX = {
  rootRelativePath: "paper/main.tex",
  workspaceRoot: "/home/u/workspace",
  compileDirectory: "/home/u/workspace/paper",
  workDirectory: "/home/u/.scient/userdata/latex/builds/abc123",
} as const;

const WINDOWS = {
  rootRelativePath: "paper/main.tex",
  workspaceRoot: String.raw`C:\Users\u\workspace`,
  compileDirectory: String.raw`C:\Users\u\workspace\paper`,
  workDirectory: String.raw`C:\Users\u\AppData\scient\latex\builds\abc123`,
} as const;

describe("parseLatexRecorderManifest", () => {
  it("keeps the workspace inputs a run read and nothing else", () => {
    const manifest = parseLatexRecorderManifest({
      ...POSIX,
      contents: [
        "PWD /home/u/workspace/paper",
        "INPUT /usr/local/texlive/2026/texmf.cnf",
        "INPUT /usr/local/texlive/2026/tex/latex/base/article.cls",
        "INPUT main.tex",
        "INPUT sections/intro.tex",
        "INPUT ../shared/macros.sty",
        "INPUT figures/plot.pdf",
        "INPUT references.bib",
        "OUTPUT /home/u/.scient/userdata/latex/builds/abc123/main.pdf",
        "INPUT /home/u/.scient/userdata/latex/builds/abc123/main.aux",
        "",
      ].join("\n"),
    });

    // Sorted, deduplicated, and rebased on the workspace root — the shape a
    // client and a hash both need.
    expect(manifest).toEqual({
      truncated: false,
      dependencies: [
        "paper/figures/plot.pdf",
        "paper/main.tex",
        "paper/references.bib",
        "paper/sections/intro.tex",
        "shared/macros.sty",
      ],
      inputs: [
        "/usr/local/texlive/2026/texmf.cnf",
        "/usr/local/texlive/2026/tex/latex/base/article.cls",
        "/home/u/workspace/paper/main.tex",
        "/home/u/workspace/paper/sections/intro.tex",
        "/home/u/workspace/paper/../shared/macros.sty",
        "/home/u/workspace/paper/figures/plot.pdf",
        "/home/u/workspace/paper/references.bib",
      ],
    });
  });

  it("keeps POSIX containment case-sensitive", () => {
    const manifest = parseLatexRecorderManifest({
      ...POSIX,
      workspaceRoot: "/home/u/Workspace",
      compileDirectory: "/home/u/Workspace/paper",
      contents: [
        "INPUT /home/u/Workspace/paper/main.tex",
        "INPUT /home/u/workspace/other.tex",
        "OUTPUT /home/u/.scient/userdata/latex/builds/abc123/main.pdf",
        "",
      ].join("\n"),
    });

    expect(manifest.dependencies).toEqual(["paper/main.tex"]);
  });

  it("reads Windows paths, separators, and drive-letter case the way the recorder writes them", () => {
    const manifest = parseLatexRecorderManifest({
      ...WINDOWS,
      contents: [
        String.raw`PWD C:\Users\u\workspace\paper`,
        String.raw`INPUT c:\users\u\workspace\paper\main.tex`,
        String.raw`INPUT sections\intro.tex`,
        String.raw`INPUT C:\Users\u\AppData\scient\latex\builds\abc123\main.aux`,
        String.raw`INPUT C:\texlive\2026\tex\latex\base\article.cls`,
        String.raw`OUTPUT C:\Users\u\AppData\scient\latex\builds\abc123\main.pdf`,
        "",
      ].join("\n"),
    });

    // One filesystem, two spellings of the same drive: the containment test is
    // case-insensitive, and the path that comes back keeps the case on disk.
    expect(manifest.dependencies).toEqual(["paper/main.tex", "paper/sections/intro.tex"]);
  });

  it("compares Windows UNC roots case-insensitively", () => {
    const manifest = parseLatexRecorderManifest({
      rootRelativePath: "paper/main.tex",
      workspaceRoot: String.raw`\\server\share\Workspace`,
      compileDirectory: String.raw`\\server\share\Workspace\paper`,
      workDirectory: String.raw`\\server\share\.scient\builds\abc123`,
      contents: [
        String.raw`INPUT \\SERVER\SHARE\workspace\paper\main.tex`,
        String.raw`OUTPUT \\server\share\.scient\builds\abc123\main.pdf`,
      ].join("\n"),
    });

    expect(manifest.dependencies).toEqual(["paper/main.tex"]);
  });

  it("falls back to a relative reading when the run declared no working directory", () => {
    const manifest = parseLatexRecorderManifest({
      ...POSIX,
      contents: [
        "INPUT main.tex",
        "INPUT sections/intro.tex",
        "OUTPUT /home/u/.scient/userdata/latex/builds/abc123/main.pdf",
        "",
      ].join("\n"),
    });

    expect(manifest.dependencies).toEqual(["paper/main.tex", "paper/sections/intro.tex"]);
  });

  it("gives up on a run with more inputs than it will stand behind", () => {
    const inputs = Array.from(
      { length: MAX_RECORDER_DEPENDENCIES + 1 },
      (_unused, index) => `INPUT chapters/chapter${String(index)}.tex`,
    );
    const manifest = parseLatexRecorderManifest({
      ...POSIX,
      contents: [
        ...inputs,
        "OUTPUT /home/u/.scient/userdata/latex/builds/abc123/main.pdf",
        "",
      ].join("\n"),
    });

    // Truncating to the first 256 would claim to be checking a document it is
    // only partly checking; the caller falls back to the root alone instead.
    expect(manifest).toMatchObject({ dependencies: [], truncated: true });
    // A long recorder must still name the root, even if it comes last.
    expect(manifest.inputs).toBeNull();
    const complete = parseLatexRecorderManifest({
      ...POSIX,
      contents: [...inputs, "INPUT main.tex", "OUTPUT main.pdf"].join("\n"),
    });
    expect(complete.dependencies).toEqual([]);
    expect(complete.inputs).toHaveLength(inputs.length + 1);
  });

  it("fails closed on an empty, unrelated, or incomplete recorder", () => {
    expect(parseLatexRecorderManifest({ ...POSIX, contents: "" })).toEqual({
      dependencies: [],
      truncated: true,
      inputs: null,
    });
    expect(
      parseLatexRecorderManifest({ ...POSIX, contents: "This is pdfTeX, Version 3.14\n" }),
    ).toEqual({ dependencies: [], truncated: true, inputs: null });
    expect(parseLatexRecorderManifest({ ...POSIX, contents: "INPUT main.tex\n" })).toEqual({
      dependencies: [],
      truncated: true,
      inputs: null,
    });
  });

  it("never lets a recorded parent walk name a file outside the workspace", () => {
    const manifest = parseLatexRecorderManifest({
      ...POSIX,
      contents: [
        "INPUT ../../../etc/passwd",
        "INPUT ../../secrets.tex",
        "INPUT main.tex",
        "OUTPUT /home/u/.scient/userdata/latex/builds/abc123/main.pdf",
        "",
      ].join("\n"),
    });

    expect(manifest.dependencies).toEqual(["paper/main.tex"]);
  });
});

describe("parseTectonicMakefileRules", () => {
  it("keeps exact workspace inputs and drops generated targets and auxiliaries", () => {
    const manifest = parseTectonicMakefileRules({
      ...POSIX,
      contents: [
        "/home/u/.scient/userdata/latex/builds/abc123/main.synctex.gz \\",
        "  /home/u/.scient/userdata/latex/builds/abc123/main.pdf : main.tex \\",
        "  sections/intro.tex figures/plot\\ with\\ spaces.pdf \\",
        "  /home/u/.scient/userdata/latex/builds/abc123/results.out",
        "",
      ].join("\n"),
    });

    expect(manifest).toEqual({
      truncated: false,
      dependencies: [
        "paper/figures/plot with spaces.pdf",
        "paper/main.tex",
        "paper/results.out",
        "paper/sections/intro.tex",
      ],
      inputs: [
        "/home/u/workspace/paper/main.tex",
        "/home/u/workspace/paper/sections/intro.tex",
        "/home/u/workspace/paper/figures/plot with spaces.pdf",
        "/home/u/workspace/paper/results.out",
      ],
    });
  });

  // Tectonic 0.17 writes a source above its cwd as `<outdir>/../shared.tex`.
  it("reads a source above the compile folder from there, not from the output folder", () => {
    const manifest = parseTectonicMakefileRules({
      ...POSIX,
      contents: [
        `${POSIX.workDirectory}/main.pdf : main.tex \\`,
        `  ${POSIX.workDirectory}/../shared/macros.sty \\`,
        `  ${POSIX.workDirectory}/../../other/refs.bib`,
        "",
      ].join("\n"),
    });

    expect(manifest).toEqual({
      truncated: false,
      dependencies: ["paper/main.tex", "shared/macros.sty"],
      inputs: [
        "/home/u/workspace/paper/main.tex",
        "/home/u/workspace/paper/../shared/macros.sty",
        "/home/u/workspace/paper/../../other/refs.bib",
      ],
    });
  });

  it("preserves literal Windows separators while decoding Make escapes", () => {
    const manifest = parseTectonicMakefileRules({
      ...WINDOWS,
      contents: String.raw`C:\Users\u\AppData\scient\latex\builds\abc123\main.pdf : main.tex sections\intro.tex`,
    });

    expect(manifest.dependencies).toEqual(["paper/main.tex", "paper/sections/intro.tex"]);
  });

  it("fails closed when no complete make rule was recorded", () => {
    expect(parseTectonicMakefileRules({ ...POSIX, contents: "" })).toEqual({
      dependencies: [],
      truncated: true,
      inputs: null,
    });
    expect(parseTectonicMakefileRules({ ...POSIX, contents: "main.pdf :\n" })).toEqual({
      dependencies: [],
      truncated: true,
      inputs: null,
    });
  });
});

describe("parseLatexmkSources", () => {
  it("names what BibTeX read and nothing this run made", () => {
    // From latexmk 4.88 with TinyTeX.
    const contents = [
      "# Fdb version 4",
      '["bibtex /out/main"] 1798472833.97825 "/out/main.aux" "/out/main.bbl" "/out/main" 1798472834.11299 0',
      '  "../B/mystyle.bst" 1798472833.65346 20613 bd3fbfa9f64872b81ac57a0dd2ed855f ""',
      '  "../B/my refs.bib" 1798472833.64959 57 9a64b6eea5138ff3fabdaf13ab86c6aa ""',
      '  "/out/main.aux" 1798472834.06688 82 86f1d89a05af2bfac86b1696fa21c58f "pdflatex"',
      "  (generated)",
      '  "/out/main.bbl"',
      "  (rewritten before read)",
      '["pdflatex"] 1 "main.tex" "/out/main.pdf" "/out/main" 2 0',
      '  "main.tex" 1 100 abc ""',
      "  (generated)",
      '  "/out/main.pdf"',
      "  (rewritten before read)",
      "",
    ].join("\n");
    const parse = (text: string) =>
      parseLatexmkSources({ contents: text, ...POSIX, workDirectory: "/out" });
    expect(parse("# Fdb version 4\n")).toBeNull();
    expect(parse(contents.split("(generated)")[0]!)).toBeNull();
    expect(parse(contents.split('["pdflatex"]')[0]!)).toBeNull();
    expect(parse(contents.replace('my refs.bib"', "my refs.bib"))).toBeNull();
    expect(parse(contents.replaceAll("\n", "\r\n"))).toEqual([
      "/home/u/workspace/paper/../B/mystyle.bst",
      "/home/u/workspace/paper/../B/my refs.bib",
      "/home/u/workspace/paper/main.tex",
    ]);
  });
});

describe("parseLatexPassOutputs", () => {
  it("separates what a pass inherited from what it read back, on Windows paths too", () => {
    const passOutputs = parseLatexPassOutputs({
      ...WINDOWS,
      contents: [
        String.raw`PWD c:\users\u\workspace\paper`,
        "INPUT main.tex",
        String.raw`INPUT ..\..\AppData\scient\latex\builds\abc123\main.aux`,
        String.raw`OUTPUT C:\Users\u\AppData\scient\latex\builds\abc123\main.aux`,
        "OUTPUT C:/Users/u/AppData/scient/latex/builds/abc123/parts/one.aux",
        "INPUT C:/Users/u/AppData/scient/latex/builds/abc123/parts/one.aux",
      ].join("\r\n"),
    });
    expect([...passOutputs.readFirst]).toEqual(["main.aux"]);
    expect([...passOutputs.written]).toEqual(["main.aux", "parts/one.aux"]);
  });
});
