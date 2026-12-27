import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import { typeInTitleField } from "./latexTitleBlock.testkit";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import {
  assembleVisualProject,
  planVisualProjectEdit,
  type VisualProjectFile,
} from "./latexProjectVisual";
import { readablePackageDeclarations, visualProjectContext } from "./latexProjectContext";
import { latexDocumentMathSetup } from "./latexDocumentMacros";
import { latexExamSetup } from "./latexExamLists";

const revtex = "\\documentclass[aps]{revtex4-2}";

it.each<{
  name: string;
  head: string;
  macros: Record<string, { def: string; args?: number } | undefined>;
  unsupported?: string[];
}>([
  {
    name: "no APS comparison outside REVTeX",
    head: "\\documentclass{article}",
    macros: { agt: undefined, alt: undefined },
  },
  {
    name: "Beamer's own alt",
    head: "\\documentclass{beamer}",
    macros: { alt: undefined },
  },
  { name: "the APS comparisons in REVTeX", head: revtex, macros: { agt: { def: "\\gtrsim" } } },
  {
    name: "the APS comparisons of revsymb",
    head: "\\usepackage{revsymb}",
    macros: { alt: { def: "\\lesssim" } },
  },
  {
    name: "a local override",
    head: revtex + "\\renewcommand{\\agt}{x}",
    macros: { agt: { def: "x" } },
  },
  {
    name: "optional defaults of an exact supported template only",
    head: String.raw`\newcommand{\fraction}[2][1]{\frac{#1}{#2}}
\newcommand{\reverse}[2][1]{\frac{#2}{#1}}
\newcommand{\duplicate}[2][1]{\frac{#1}{\sqrt{#2#2}}}
\newcommand{\branch}[2][\right]{\ifx#1\right\left.#2\right\rvert\else\input{p}#2#1\rvert\fi}
\newcommand{\danger}[2][\right]{\relax \ifx#1\right\relax \left.\else\input{p}\fi#2#1\rvert}
\newcommand{\unknown}[2][\undef]{\frac{#1}{#2}}`,
    macros: { fraction: { args: 1, def: "\\frac{1}{#1}" } },
    unsupported: ["danger", "reverse", "unknown", "duplicate", "branch"],
  },
  {
    name: "a literal let at its own place, and an explicit reset",
    head: String.raw`\newcommand{\envert}[1]{\left\lvert#1\right\rvert}
\let\abs = \envert
\renewcommand{\envert}[1]{(#1)}
\let\C\relax
\newcommand{\C}{\mathbb{C}}`,
    macros: {
      abs: { def: "\\left\\lvert#1\\right\\rvert", args: 1 },
      envert: { def: "(#1)" },
      C: { def: "\\mathbb{C}" },
    },
    unsupported: [],
  },
  {
    name: "no unknown, conditional, recursive or unresolved alias",
    head: String.raw`\let\future=\later
\newcommand{\later}{x}
\iffoo\let\maybe\later\fi
\newcommand{\looped}{\looped}
\let\bad=\looped
\let\reset\relax
\let\primitive\input`,
    macros: {},
    unsupported: ["future", "maybe", "bad", "reset", "primitive"],
  },
])("reads $name", ({ head, macros, unsupported }) => {
  const setup = latexDocumentMathSetup(head + "\n\\begin{document}");
  for (const [name, macro] of Object.entries(macros)) {
    if (macro) expect(setup.macros[name], name).toMatchObject(macro);
    else expect(setup.macros[name], name).toBeUndefined();
  }
  if (unsupported?.length) expect(setup.unsupported).toEqual(expect.arrayContaining(unsupported));
  else if (unsupported) expect(setup.unsupported).toEqual([]);
});

it("protects unsupported optional values without locking the next formula", () => {
  const source = String.raw`\documentclass{article}
\newcommand{\ratio}[2][1]{\frac{#1}{#2}}
\begin{document}
\[\ratio[\unknown]{y}\]

\[\ratio[2]{y}\]
\end{document}`;
  const displays = projectLatexVisualDocument(source).blocks.map((block) => block.node);
  expect(displays.map((node) => !!node.attrs?.lockedSource)).toEqual([true, false]);
});

const file = (contents: string, id: string): VisualProjectFile => ({
  contents,
  revision: `revision-${id}`,
  truncated: false,
  owner: { documentId: id, editVersion: 0 },
});
const workspace = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([path, contents]) => [path, file(contents, path)]));
const absentUnless = (files: ReadonlyMap<string, VisualProjectFile>) => ({
  has: (path: string) => !files.has(path),
});

function open(root: string, entries: Record<string, string>) {
  const files = workspace(entries);
  const absent = absentUnless(files);
  const document = assembleVisualProject(root, files, { absent });
  const context = visualProjectContext(root, document, files, { absent });
  const projection = projectLatexVisualDocument(document.source, 0, context.setupSource);
  return { files, document, context, projection };
}

it("keeps a missing literal preamble include in the file and watches for its arrival", () => {
  const source = "\\include{version}\n\\begin{document}\nValue $x$.\n\\end{document}";
  const { document, context, files, projection } = open("main.tex", { "main.tex": source });
  expect(document.source).toBe(source);
  expect(context.absent).toContain("version.tex");
  expect(context.setupSource).not.toContain("\\include{version}");
  expect(projection.rawBlocks).toBe(0);
  const pending = assembleVisualProject("main.tex", files, {});
  expect(visualProjectContext("main.tex", pending, files, {}).setupSource).toContain(
    "\\include{version}",
  );
  const unreadable = new Set(["version.tex"]);
  expect(visualProjectContext("main.tex", document, files, { unreadable }).setupSource).toContain(
    "\\include{version}",
  );
  const input = open("main.tex", { "main.tex": source.replace("include", "input") });
  expect(input.context.setupSource).toContain("\\input{version}");
  const restored = open("main.tex", {
    "main.tex": source,
    "version.tex": "\\newcommand{\\version}{42}\n",
  });
  expect(restored.context.setupSource).toContain("\\newcommand{\\version}{42}");
  expect(restored.context.absent).not.toContain("version.tex");
});

function replaceText(node: JSONContent, from: string, to: string): boolean {
  if (node.type === "text" && node.text?.includes(from)) {
    node.text = node.text.replace(from, to);
    return true;
  }
  return (node.content ?? []).some((child) => replaceText(child, from, to));
}

describe("declarations other files make for a document", () => {
  const style =
    "\\NeedsTeXFormat{LaTeX2e}\n\\ProvidesPackage{notes}\n\\RequirePackage{amsthm}\n\\def\\th@notes{\\itshape}\n\\theoremstyle{plain}\n\\newtheorem{lemma}[subsection]{Lemma}\n\\if@draft\\newtheorem{draft}{Draft}\\fi\n\\endinput\n\\newtheorem{ignored}{Ignored}\n";
  const chapter =
    "\\begin{lemma}\nA lemma body.\n\\end{lemma}\n\n\\begin{draft}\nDraft.\n\\end{draft}\n";
  const root =
    "\\documentclass{book}\n\\usepackage{amsmath}\n\\usepackage{notes}\n\\begin{document}\n\\input{chapters/one}\n\\end{document}\n";

  it("ignores an apparent document start inside an inline listing option", () => {
    const source = "\\usepackage{notes}\n\\lstinline[foo[ \\begin{document} ]]|x|";
    const files = workspace({ "main.tex": source, "notes.sty": style });
    const document = assembleVisualProject("main.tex", files);
    const context = visualProjectContext("main.tex", document, files);
    expect(context.setupSource).toBe(source);
    expect(context.owned).toEqual([]);
  });

  it("gives no statement heading for a declaration in a package's skipped branch", () => {
    // The review's probe: the theorem is never declared; the environment is the package's own.
    const { context, projection } = open("main.tex", {
      "main.tex":
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n\\begin{myclaim}Start.\\end{myclaim}\n\\end{document}\n",
      "notes.sty": "\\iffalse{}\\newtheorem{myclaim}{Claim}\\fi\\newenvironment{myclaim}{}{}\n",
    });
    expect(readablePackageDeclarations("\\iffalse{}\\newtheorem{myclaim}{Claim}\\fi")).toBe("");
    expect(context.paths).toEqual(["notes.sty"]);
    const claim = projection.blocks.find((block) => block.source.startsWith("\\begin{myclaim}"));
    // Drawn as the plain environment it is, with no statement heading.
    expect(claim?.node.attrs?.layout).toMatchObject({ kind: "environment" });
  });

  it("lets a package's later change undo the declaration it changes", () => {
    // The review's probes: a declaration Visual reads, then a change to it Visual does not.
    const body = (text: string) =>
      `\\documentclass{article}\n\\usepackage{amsthm}\n\\usepackage{notes}\n\\begin{document}\n${text}\n\\end{document}\n`;
    const redefined = open("main.tex", {
      "main.tex": body("\\begin{myclaim}\nStart.\n\\end{myclaim}"),
      "notes.sty": "\\newtheorem{myclaim}{Claim}\\renewenvironment{myclaim}[1]{#1}{}\n",
    });
    const claim = redefined.projection.blocks.find((block) =>
      block.source.startsWith("\\begin{myclaim}"),
    );
    // Not drawn as the claim statement it no longer is.
    expect(claim?.node.attrs?.layout).not.toMatchObject({ kind: "statement" });
    expect(claim?.node.attrs?.environment === "myclaim" && claim.editable).not.toBe(true);

    // A counter the package moves on: numbering Visual would guess is not shown.
    expect(readablePackageDeclarations("\\newtheorem{claim}{Claim}\\setcounter{claim}{8}")).toBe(
      "\\newtheorem{claim}{Claim}\n\\setcounter{claim}{8}\n",
    );
    // Under a condition, the counter is no longer known at all.
    expect(
      readablePackageDeclarations("\\newtheorem{claim}{Claim}\\ifdraft\\setcounter{claim}{8}\\fi"),
    ).toBe("\\newtheorem{claim}{Claim}\n\\setcounter{claim}{0}\n");

    const math = open("main.tex", {
      "main.tex": body("$\\myop$"),
      "notes.sty": "\\newcommand{\\myop}{x}\\renewcommand{\\myop}{\\beta}\n",
    });
    expect(latexDocumentMathSetup(math.context.setupSource).macros["myop"]?.def).toBe("\\beta");
    // A change made in a group or condition leaves the command unknown, not its old meaning.
    const unknown = readablePackageDeclarations(
      "\\newcommand{\\myop}{x}\\ifdraft\\renewcommand{\\myop}{\\beta}\\fi",
    );
    expect(unknown).toBe("\\newcommand{\\myop}{x}\n\\let\\myop\\relax\n");
    expect(latexDocumentMathSetup(`${unknown}\\begin{document}`).macros["myop"]).toBeUndefined();
  });

  it("keeps a change one package makes to what an earlier file declared", () => {
    // The review's probes: notes declares, extras loaded after it changes the declaration.
    const opened = (extras: string, preamble = "") =>
      open("main.tex", {
        "main.tex": `\\documentclass{article}\n\\usepackage{amsthm}\n${preamble}\\usepackage{notes,extras}\n\\begin{document}\n\\begin{claim}Start.\\end{claim}\n\\end{document}\n`,
        "notes.sty": "\\newtheorem{claim}{Claim}\n",
        "extras.sty": extras,
      });
    const statement = (assembled: ReturnType<typeof opened>) =>
      assembled.projection.blocks.find((block) => block.source.startsWith("\\begin{claim}"));
    const renewed = opened("\\renewenvironment{claim}[1]{#1}{}\n");
    expect(renewed.context.setupSource).toContain("\\renewenvironment{claim}[1]{#1}{}");
    expect(statement(renewed)?.node.type).not.toBe("latexScientific");
    expect(opened("\\setcounter{claim}{8}\n").context.setupSource).toContain(
      "\\setcounter{claim}{8}",
    );
    expect(opened("\\stepcounter{claim}\n").context.setupSource).toContain("\\stepcounter{claim}");
    // Declared in the document before the packages load, the same.
    const own = open("main.tex", {
      "main.tex":
        "\\documentclass{article}\n\\usepackage{amsthm}\n\\newtheorem{claim}{Claim}\n\\usepackage{extras}\n\\begin{document}\n\\begin{claim}Start.\\end{claim}\n\\end{document}\n",
      "extras.sty": "\\renewenvironment{claim}[1]{#1}{}\n",
    });
    expect(own.context.setupSource).toContain("\\renewenvironment{claim}[1]{#1}{}");
    // A package that changes something no earlier file declared keeps nothing of it.
    expect(opened("\\renewenvironment{proof}{}{}\n").context.setupSource).not.toContain(
      "\\renewenvironment{proof}",
    );
    expect(statement(opened("% nothing\n"))?.node.type).toBe("latexScientific");
  });

  it("reads a nested package where it is loaded, before the change its parent makes", () => {
    // The review's probe: base.sty declares the theorem, notes.sty loads it and then changes it.
    const nested = open("main.tex", {
      "main.tex":
        "\\documentclass{article}\n\\usepackage{amsthm}\n\\usepackage{notes}\n\\begin{document}\n\\begin{claim}Start.\\end{claim}\n\\end{document}\n",
      "notes.sty": "\\RequirePackage{base}\\renewenvironment{claim}[1]{#1}{}\n",
      "base.sty": "\\newtheorem{claim}{Claim}\n",
    });
    const setup = nested.context.setupSource;
    expect(setup.indexOf("\\newtheorem{claim}")).toBeGreaterThanOrEqual(0);
    expect(setup.indexOf("\\renewenvironment{claim}")).toBeGreaterThan(
      setup.indexOf("\\newtheorem{claim}"),
    );
    const claim = nested.projection.blocks.find((block) =>
      block.source.startsWith("\\begin{claim}"),
    );
    expect(claim?.node.type).not.toBe("latexScientific");
  });

  it("reads a package's declarations after a closed \\loop", () => {
    expect(
      readablePackageDeclarations(
        `\\newcount\\mycount\\loop\\advance\\mycount by1\\ifnum\\mycount<2\\repeat\\newtheorem{claim}{Claim}`,
      ),
    ).toBe("\\newtheorem{claim}{Claim}\n");
  });

  it("reads the declarations after an argument test in a preamble input", () => {
    // `\ifthenelse` reads its branches as arguments: no `\fi` closes it, and what the root
    // declares after the input that uses it holds.
    const opened = (mine: string) =>
      open("main.tex", {
        "main.tex":
          "\\documentclass{article}\n\\usepackage{ifthen,amsthm,mine}\n\\input{config}\n\\usepackage{notes}\n\\newtheorem{claim}{Claim}\n\\begin{document}\n\\begin{claim}Start.\\end{claim}\n\\begin{mylemma}Next.\\end{mylemma}\n\\end{document}\n",
        "config.tex":
          "\\newboolean{backrefs}\n\\ifthenelse{\\boolean{backrefs}}%\n{\\relax}{\\relax}\n",
        "notes.sty": "\\newtheorem{mylemma}{Lemma}\n",
        "mine.sty": mine,
      });
    const statements = (assembled: ReturnType<typeof opened>) =>
      ["claim", "mylemma"].map(
        (name) =>
          assembled.projection.blocks.find((block) => block.source.startsWith(`\\begin{${name}}`))
            ?.node.type,
      );
    const plain = opened("% nothing\n");
    expect(plain.document.paths).toContain("config.tex");
    expect(plain.context.setupSource).toContain("\\newtheorem{mylemma}{Lemma}");
    expect(statements(plain)).toEqual(["latexScientific", "latexScientific"]);
    // A local package that declares or redefines the name makes it a condition again: what
    // follows it is not certain.
    for (const mine of ["\\newif\\ifthenelse\n", "\\let\\ifthenelse\\iffalse\n"]) {
      const conditional = opened(mine);
      expect(conditional.context.setupSource).not.toContain("\\newtheorem{mylemma}");
      expect(statements(conditional)[0]).toBe("latexRawBlock");
    }
  });

  it("names the package files it looked for that are not there", () => {
    // The review's probe: a package created later must be read, so its lookup stays known.
    const { context } = open("main.tex", {
      "main.tex":
        "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n$\\myop$\n\\end{document}\n",
    });
    expect(context.missing).toEqual([]);
    expect(context.absent).toEqual(expect.arrayContaining(["article.cls", "notes.sty"]));
  });

  it("asks for no more package files than its limit, the class included", () => {
    const names = Array.from({ length: 1000 }, (_, index) => `pkg${index}`).join(",");
    const files = workspace({
      "main.tex": `\\documentclass{article}\n\\usepackage{${names}}\n\\begin{document}\nText.\n\\end{document}\n`,
    });
    const document = assembleVisualProject("main.tex", files);
    const context = visualProjectContext("main.tex", document, files);
    expect(context.missing.length).toBeLessThanOrEqual(64);
    expect(context.missing).toContain("article.cls");
  });

  it("reads a local package's declarations and routes edits only to the file that owns them", () => {
    const { files, document, context, projection } = open("main.tex", {
      "main.tex": root,
      "notes.sty": style,
      "chapters/one.tex": chapter,
    });
    expect(context.paths).toEqual(["notes.sty"]);
    expect(context.missing).toEqual([]);
    expect(document.paths).toEqual(["main.tex", "chapters/one.tex"]);
    const lemma = projection.blocks.find((block) => block.source.startsWith("\\begin{lemma}"));
    expect(lemma?.node.type).toBe("latexScientific");
    expect(lemma?.editable).toBe(true);
    // Declared under a condition: not read as a statement, so it is a plain box, not a lemma.
    const draft = projection.blocks.find((block) => block.source.startsWith("\\begin{draft}"));
    expect(draft?.node.attrs?.layout).toMatchObject({ kind: "environment" });
    expect(
      applyLatexVisualDocumentChange(document.source, projection, projection.content)?.source,
    ).toBe(document.source);

    const content = structuredClone(projection.content);
    expect(replaceText(content, "lemma body", "lemma statement")).toBe(true);
    const changed = applyLatexVisualDocumentChange(document.source, projection, content, {
      rootSource: root,
      setupSource: context.setupSource,
    });
    const plan = planVisualProjectEdit(document, changed!.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapters/one.tex"]);
    expect(applyDocumentSourcePatches(chapter, plan.edits.get("chapters/one.tex")!.patches)).toBe(
      chapter.replace("lemma body", "lemma statement"),
    );
  });

  it("asks for each candidate package file before reading its declarations", () => {
    const files = workspace({ "main.tex": root, "chapters/one.tex": chapter });
    const document = assembleVisualProject("main.tex", files);
    const cold = visualProjectContext("main.tex", document, files);
    expect(cold.missing).toEqual(["book.cls", "amsmath.sty", "notes.sty"]);
    expect(cold.setupSource).toBe(document.source);
    const settled = visualProjectContext("main.tex", document, files, {
      absent: new Set(["book.cls", "amsmath.sty", "notes.sty"]),
    });
    expect(settled.missing).toEqual([]);
    expect(settled.setupSource).toBe(document.source);
  });

  it("gives a subfile its main document's preamble, read from the subfile's directory", () => {
    const section =
      "\\documentclass[../../include/main]{subfiles}\n\\begin{document}\n\\begin{defn}\nA term.\n\\end{defn}\n\\end{document}\n";
    const main =
      "\\documentclass{book}\n\\input{../../sty/envs.sty}\n\\input{shared}\n\\begin{document}\n\\end{document}\n";
    const { document, context, projection } = open("content/part/section.tex", {
      "content/part/section.tex": section,
      "include/main.tex": main,
      "sty/envs.sty": "\\theoremstyle{definition}\n\\newtheorem{defn}{Definition}[chapter]\n",
      "include/shared.tex": "\\newtheorem{remarkx}{Remark}\n",
    });
    expect(document.paths).toEqual(["content/part/section.tex"]);
    expect(context.paths).toEqual(["include/main.tex", "sty/envs.sty", "include/shared.tex"]);
    expect(context.setupSource).toContain("\\newtheorem{defn}{Definition}[chapter]");
    expect(context.setupSource.indexOf("\\documentclass{book}")).toBe(0);
    const defn = projection.blocks.find((block) => block.source.startsWith("\\begin{defn}"));
    expect(defn?.node.type).toBe("latexScientific");
    expect(defn?.editable).toBe(true);
  });

  it("reads a local class loaded by \\documentclass", () => {
    const { context, projection } = open("thesis/main.tex", {
      "thesis/main.tex":
        "\\documentclass{mythesis}\n\\begin{document}\n\\begin{proposition}\nTrue.\n\\end{proposition}\n\\end{document}\n",
      "thesis/mythesis.cls":
        "\\LoadClass{report}\n\\RequirePackage{amsthm}\n\\newtheorem{proposition}{Proposition}[chapter]\n",
    });
    expect(context.paths).toEqual(["thesis/mythesis.cls"]);
    const statement = projection.blocks.find((block) => block.node.type === "latexScientific");
    expect(statement?.node.attrs?.environment).toBe("proposition");
  });

  it("takes only readable top-level declarations from a package, never its code", () => {
    const style = [
      "\\RequirePackage{amsthm}",
      "\\renewenvironment{abstract}{\\small}{}",
      "\\catcode`\\!=13",
      "\\ifdefined\\chapter\\newtheorem{theorem}{Theorem}[chapter]\\else\\newtheorem{theorem}{Theorem}\\fi",
      "\\AtBeginDocument{\\newtheorem{late}{Late}}",
      "\\newtheorem{claim}{Claim}",
      "\\def\\claimname{Claim}",
      "\\def\\pair#1#2{(#1,#2)}",
      "\\renewcommand{\\section}{\\relax}",
      "\\newcommand{\\R}{\\mathbb{R}} % reals",
      "\\newcommand\\f@nch@def[2]{\\def\\temp@a{#2}}",
      "\\newcommand{\\choose}[2]{\\ifx#1\\relax#2\\fi}",
      "\\endinput",
      "\\newtheorem{after}{After}",
    ].join("\n");
    expect(readablePackageDeclarations(style)).toBe(
      "\\RequirePackage{amsthm}\n\\newtheorem{claim}{Claim}\n\\def\\claimname{Claim}\n\\newcommand{\\R}{\\mathbb{R}}\n",
    );
    const { projection } = open("main.tex", {
      "main.tex":
        "\\documentclass{article}\n\\usepackage{amsthm}\n\\usepackage{paper}\n\\begin{document}\n\\begin{abstract}\nShort.\n\\end{abstract}\n\n\\begin{theorem}\nTrue.\n\\end{theorem}\n\n\\begin{claim}\nAlso.\n\\end{claim}\n\\end{document}\n",
      "paper.sty": style,
    });
    expect(
      projection.blocks.map((block) => [
        block.node.type,
        block.node.attrs?.environment ?? block.node.attrs?.kind,
      ]),
    ).toEqual([
      ["latexScientific", "abstract"],
      ["latexScientific", "theorem"],
      ["latexScientific", "claim"],
    ]);
  });

  it("edits the title in the root preamble while the package's declarations stay in force", () => {
    const root =
      "\\documentclass{article}\n\\usepackage{notes}\n\\title{Old title}\n\\begin{document}\n\\maketitle\n\\begin{claim}\nTrue.\n\\end{claim}\n\\end{document}\n";
    const { document, context, projection } = open("main.tex", {
      "main.tex": root,
      "notes.sty": "\\RequirePackage{amsthm}\n\\newtheorem{claim}{Claim}\n",
    });
    const content = structuredClone(projection.content);
    const title = content.content!.find((node) => node.attrs?.kind === "title")!;
    typeInTitleField(title, "title", "New title");
    const changed = applyLatexVisualDocumentChange(document.source, projection, content, {
      setupSource: context.setupSource,
    });
    expect(changed?.source).toBe(document.source.replace("Old title", "New title"));
    expect(changed?.edit.patches).toHaveLength(1);
  });
});

describe("text registered for the start of the document", () => {
  const exam = (local: string, preamble: string) => {
    const { context } = open("main.tex", {
      "main.tex": `\\documentclass[labels]{local}\n${preamble}\n\\begin{document}\nText.\n\\end{document}\n`,
      "local.cls": local,
    });
    return context.setupSource;
  };

  it("only registers an option hook when the class processes the option", () => {
    const option = "\\DeclareOption{labels}{\\AtBeginDocument{\\noprintanswers}}";
    const show = "\\AtBeginDocument{\\printanswers}";
    const answers = (cls: string) => latexExamSetup(exam(cls + "\\LoadClass{exam}\n", ""))?.answers;
    expect(answers(option + show)).toBe(true);
    expect(answers(option + show + "\\ProcessOptions\\relax")).toBe(false);
    expect(answers(option + "\\ProcessOptions\\relax" + show)).toBe(true);
  });

  it("runs a class's begin-document hooks after the whole preamble (F4)", () => {
    // The re-check's probes: a hook in the class, and one in the main file before the setting
    // it overrides. TeX runs each at \\begin{document}.
    // The selected option explicitly turns answers off after the preamble.
    expect(
      latexExamSetup(
        exam(
          "\\DeclareOption{labels}{\\AtBeginDocument{\\noprintanswers}}\\ProcessOptions\\relax\\LoadClass{exam}\n",
          "\\printanswers",
        ),
      )?.answers,
    ).toBe(false);
    for (const [local, preamble] of [
      ["\\AtBeginDocument{\\noprintanswers}\\LoadClass{exam}\n", "\\printanswers"],
      ["\\LoadClass{exam}\\AddToHook{begindocument/before}{\\noprintanswers}\n", "\\printanswers"],
      ["\\LoadClass{exam}\n", "\\AtBeginDocument{\\noprintanswers}\\printanswers"],
    ] as const)
      expect(latexExamSetup(exam(local, preamble))?.answers, local + preamble).toBe(false);
    // Settings a hook makes come after the main file's own, in the order they were registered.
    const setup = exam(
      "\\LoadClass{exam}\\AddToHook{begindocument}{\\qformat{Q}\\checkboxchar{X}}\n",
      "\\noqformat\\checkboxchar{Y}\\AtBeginDocument{\\checkboxchar{Z}}",
    );
    const at = (text: string) => setup.indexOf(text);
    expect(at("\\checkboxchar{Y}")).toBeLessThan(at("\\checkboxchar{X}"));
    expect(at("\\checkboxchar{X}")).toBeLessThan(at("\\checkboxchar{Z}"));
    expect(at("\\checkboxchar{Z}")).toBeLessThan(at("\\begin{document}"));
  });
});
