import { describe, expect, it } from "vite-plus/test";
import { latexEnvironmentDeclarations } from "./latexEnvironmentDeclarations";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const declarations = (preamble: string) =>
  latexEnvironmentDeclarations(
    `\\documentclass{book}\n${preamble}\n\\begin{document}\n\\end{document}`,
  );

describe("theorem-like declarations Visual reads", () => {
  it("opens statements numbered by a sectioning counter without inventing their number", () => {
    const { environments, unsupported } = declarations(
      "\\usepackage{amsthm}\n\\theoremstyle{plain}\n\\newtheorem{theorem}[subsection]{Theorem}\n\\newtheorem{lemma}[theorem]{Lemma}\n\\theoremstyle{remark}\n\\newtheorem{remark}{Remark}[subsection]",
    );
    expect(unsupported.size).toBe(0);
    expect(environments.get("theorem")).toMatchObject({ title: "Theorem", counter: null });
    expect(environments.get("lemma")).toMatchObject({
      title: "Lemma",
      style: "plain",
      counter: null,
    });
    expect(environments.get("remark")).toMatchObject({ style: "remark", counter: null });
  });

  it("reads every \\if… name as a condition but an argument test before its arguments", () => {
    const { environments } = declarations(
      "\\iffalse{}\\newtheorem{claim}{Claim}\\fi\n\\newif\\ifdraft\n\\ifdraft{}\\newtheorem{note}{Note}\\fi\n\\ifthenelse{\\boolean{x}}{}{}\\newtheorem{fact}{Fact}\n\\ifdef{\\x}{}{}\\newtheorem{rule}{Rule}",
    );
    expect(environments.has("claim")).toBe(false);
    expect(environments.has("note")).toBe(false);
    // `\ifthenelse` and `\ifdef` take their branches as arguments: no `\fi` closes them.
    expect(environments.has("fact")).toBe(true);
    expect(environments.has("rule")).toBe(true);
    const declared = (preamble: string) => declarations(preamble).environments.has("fact");
    // `\ifdefined` is TeX's own condition; `\ifdef` not before a brace group reads as one.
    expect(declared("\\ifdefined\\x\\newtheorem{fact}{Fact}\\fi")).toBe(false);
    expect(declared("\\ifdef\\x{}{}\\newtheorem{fact}{Fact}")).toBe(false);
    // An argument test the document declares, defines or lets is a condition again.
    expect(
      declared(
        "\\renewcommand{\\ifthenelse}[1]{\\iffalse}\\ifthenelse{x}\\newtheorem{fact}{Fact}\\fi",
      ),
    ).toBe(false);
    expect(declared("\\newif\\ifblank\\ifblank{x}\\newtheorem{fact}{Fact}\\fi")).toBe(false);
    expect(declared("\\let\\ifblank\\iffalse\\ifblank{x}\\newtheorem{fact}{Fact}\\fi")).toBe(false);
  });

  it("reads a flag's name and a test's arguments past comments", () => {
    // The re-check's probes: a comment between `\newif` and its flag, which starts false, and a
    // comment line between `\ifthenelse` and its arguments.
    const flagged = declarations(
      "\\newcommand{\\claimname}{TrueName}\n\\newtheorem{fact}{\\claimname}\n\\newif% flag\n\\ifblank\n\\ifblank{}\\renewcommand{\\claimname}{Bogus}\\fi",
    );
    expect(flagged.environments.get("fact")?.title).not.toBe("Bogus");
    expect(
      declarations("\\ifthenelse\n% comment\n{1=1}{}{}\n\\newtheorem{fact}{Fact}").environments.has(
        "fact",
      ),
    ).toBe(true);
    expect(
      declarations(
        `\\ifthenelse % ${"x".repeat(65)}\n{1=1}{}{}\n\\newtheorem{fact}{Fact}`,
      ).environments.has("fact"),
    ).toBe(true);
  });

  it("reads past a closed \\loop and not past an unclosed one", () => {
    // The condition in a loop's body is part of the loop, not open after it.
    expect(
      declarations(
        `\\newcount\\mycount\\loop\\advance\\mycount by1\\ifnum\\mycount<2\\repeat\n\\newtheorem{claim}{Claim}`,
      ).environments.has("claim"),
    ).toBe(true);
    expect(
      declarations("\\loop\\ifnum1<2\n\\newtheorem{claim}{Claim}").environments.has("claim"),
    ).toBe(false);
  });

  it("titles a statement with its name macro's value where it is used", () => {
    // The review's probe: LaTeX reads \claimname when the claim is typeset.
    const { environments } = declarations(
      "\\newcommand{\\claimname}{Old}\\newtheorem{claim}{\\claimname}\\renewcommand{\\claimname}{New}",
    );
    expect(environments.get("claim")).toMatchObject({ title: "New" });
    // Changed to something Visual cannot read: no title is guessed.
    const changed = declarations(
      "\\newcommand{\\claimname}{Old}\\newtheorem{claim}{\\claimname}\\let\\claimname\\relax",
    );
    expect(changed.environments.has("claim")).toBe(false);
  });

  it("keeps counters it can follow", () => {
    const { environments } = declarations(
      "\\newtheorem{thm}{Theorem}[section]\n\\newtheorem{lemma}[thm]{Lemma}\n\\newtheorem*{claim}{Claim}",
    );
    expect(environments.get("lemma")).toMatchObject({ counter: "thm", within: "section" });
    expect(environments.get("claim")).toMatchObject({ counter: null });
  });

  it("reads thmtools declarations with their names, styles and numbering", () => {
    const { environments, unsupported } = declarations(
      [
        "\\usepackage{thmtools}",
        "\\declaretheoremstyle[headfont=\\bfseries\\sffamily, bodyfont=\\normalfont]{thmremark}",
        "\\declaretheoremstyle[bodyfont=\\itshape]{slanted}",
        "\\newcommand{\\lemmaname}{Lemma}",
        "\\declaretheorem[style=plain,name=Theorem,numberwithin=chapter]{theorem}",
        "\\declaretheorem[name=\\lemmaname,sibling=theorem,style=slanted]{lem}",
        "\\declaretheorem[\n  style=definition,\n  numbered=no]{defn}",
        "\\declaretheorem[name=Remark,style=thmremark,unnumbered]{remark}",
        "\\declaretheorem[name=\\undefinedname]{prob}",
        "\\declaretheorem{exercise}",
      ].join("\n"),
    );
    expect(environments.get("theorem")).toMatchObject({ counter: "theorem", within: "chapter" });
    expect(environments.get("lem")).toMatchObject({
      title: "Lemma",
      style: "plain",
      counter: "theorem",
      within: "chapter",
    });
    expect(environments.get("defn")).toMatchObject({
      title: "Defn",
      style: "definition",
      counter: null,
    });
    expect(environments.get("remark")).toMatchObject({ style: "definition", counter: null });
    expect(environments.get("exercise")).toMatchObject({ title: "Exercise", counter: "exercise" });
    // A name that is not literal text is not guessed.
    expect(environments.has("prob")).toBe(false);
    expect(unsupported.has("prob")).toBe(true);
  });

  it("reads amsthm custom styles by their fonts and mdframed and llncs forms", () => {
    const { environments } = declarations(
      [
        "\\newtheoremstyle{exercise}{}{}{\\itshape \\small}{}{\\bfseries \\itshape \\small}{:}{.5em}{}",
        "\\newtheoremstyle{example}{}{}{}{}{\\bfseries}{:}{.5em}{}",
        "\\theoremstyle{exercise}\n\\newtheorem{exercise}{Exercise}[section]",
        "\\theoremstyle{example}\n\\newtheorem{example}{Example}",
        "\\newmdtheoremenv[linecolor=blue]{boxed}{Boxed}",
        "\\spnewtheorem{conj}{Conjecture}{\\bfseries}{\\itshape}",
      ].join("\n"),
    );
    expect(environments.get("exercise")).toMatchObject({ style: "plain", within: "section" });
    expect(environments.get("example")).toMatchObject({ style: "definition" });
    expect(environments.get("boxed")).toMatchObject({ title: "Boxed", counter: "boxed" });
    expect(environments.get("conj")).toMatchObject({ title: "Conjecture", style: "plain" });
  });

  it("does not read declarations under a condition, a group or an unknown style", () => {
    const { environments, unsupported } = declarations(
      [
        "\\ifdraft\\newtheorem{draft}{Draft}\\fi",
        "\\AtBeginDocument{\\newtheorem{late}{Late}}",
        "\\theoremstyle{fancy}\\newtheorem{fancy}{Fancy}",
        "\\ifthenelse{\\boolean{x}}{}{}",
        "\\theoremstyle{plain}\\newtheorem{after}{After}",
      ].join("\n"),
    );
    expect(unsupported.has("draft")).toBe(true);
    expect(unsupported.has("fancy")).toBe(true);
    expect(environments.has("late")).toBe(false);
    // `\ifthenelse` takes its branches as arguments: what follows it is read.
    expect(environments.has("after")).toBe(true);
  });
});

describe("a statement declared against a sectioning counter in Visual", () => {
  const source = [
    "\\documentclass{article}",
    "\\usepackage{amsthm}",
    "\\newtheorem{theorem}[subsection]{Theorem}",
    "\\newtheorem{lemma}[theorem]{Lemma}",
    "\\begin{document}",
    "\\begin{lemma}",
    "\\label{lemma-one}",
    "Every bounded sequence has a convergent subsequence.",
    "\\end{lemma}",
    "\\end{document}",
  ].join("\n");

  it("opens as an editable statement and saves only the changed bytes", () => {
    const projection = projectLatexVisualDocument(source);
    const statement = projection.blocks.find((block) => block.node.type === "latexScientific");
    expect(statement?.editable).toBe(true);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
    const content = structuredClone(projection.content);
    const lemma = content.content!.find((node) => node.type === "latexScientific")!;
    const paragraph = lemma.content!.find((node) => JSON.stringify(node).includes("convergent"))!;
    const text = paragraph.content!.find((node) => node.text?.includes("convergent"))!;
    text.text = text.text!.replace("convergent", "Cauchy");
    const changed = applyLatexVisualDocumentChange(source, projection, content);
    expect(changed?.source).toBe(source.replace("convergent", "Cauchy"));
    expect(changed?.edit.patches).toHaveLength(1);
  });
});
