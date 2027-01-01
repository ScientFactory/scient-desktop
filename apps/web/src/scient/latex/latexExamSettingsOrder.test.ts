import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { assembleVisualProject, type VisualProjectFile } from "./latexProjectVisual";
import { visualProjectContext } from "./latexProjectContext";

/**
 * Exam settings and calls read once, in source order: each holds from where it stands. Every
 * case puts one setting in one place and reads what the items before and after it draw, and
 * what a later list draws.
 */

type Place = "preamble" | "before" | "between" | "group" | "passed" | "unpassed";

const PLACES: readonly Place[] = ["preamble", "before", "between", "group", "passed", "unpassed"];

/** Two lists of two items; `setting` stands at `place`. */
function document(
  place: Place,
  setting: string,
  items: readonly [string, string],
  next: string,
  kind: string,
) {
  const list = (first: string, second: string, between = "") =>
    `\\begin{${kind}}\n${first}\n${between}${second}\n\\end{${kind}}`;
  const body = [
    place === "before" ? `${setting}\n` : "",
    kind === "questions"
      ? list(
          ...items,
          place === "between"
            ? `\n${setting}\n\n`
            : place === "group"
              ? `\nText {${setting}} more.\n\n`
              : "",
        )
      : `\\begin{questions}\n\\question Pick\n${list(...items, place === "between" ? `\n${setting}\n\n` : place === "group" ? `\nText {${setting}} more.\n\n` : "")}\n\\end{questions}`,
    "",
    kind === "questions"
      ? list(next, next.replace(/One|Three/u, "Four"))
      : `\\begin{questions}\n\\question Again\n${list(next, next)}\n\\end{questions}`,
  ].join("\n");
  const option = place === "passed" || place === "unpassed";
  const main = `\\documentclass${place === "passed" ? "[labels]" : ""}{${option ? "local" : "exam"}}\n${place === "preamble" ? `${setting}\n` : ""}\\begin{document}\n${body}\n\\end{document}\n`;
  if (!option) return projectLatexVisualDocument(main).content;
  const files = new Map<string, VisualProjectFile>(
    Object.entries({
      "main.tex": main,
      "local.cls": `\\DeclareOption{labels}{\\AtBeginDocument{${setting}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n`,
    }).map(([path, contents]) => [path, { contents, revision: path, truncated: false }]),
  );
  const absent = { has: (path: string) => !files.has(path) };
  const assembled = assembleVisualProject("main.tex", files, { absent });
  const context = visualProjectContext("main.tex", assembled, files, { absent });
  return projectLatexVisualDocument(assembled.source, 0, context.setupSource).content;
}

/** The lists of `kind` and, for each item, what it draws: its label and whether it is marked. */
function drawn(content: JSONContent, kind: string): string[] {
  const found: string[] = [];
  const walk = (node: JSONContent) => {
    const list = node.attrs?.latexExamList;
    if (list?.kind === kind)
      for (const item of node.content ?? []) {
        const here = item.attrs?.latexExamHere ?? {};
        const labels = here.labels ?? list;
        const marked = "answers" in here ? here.answers === true : list.answers === true;
        const label =
          item.attrs?.latexItemNumbers || node.attrs?.latexListNumbers
            ? "withheld"
            : labels.titles && item.attrs?.latexExamItem?.title
              ? `title ${item.attrs.latexExamItem.title}`
              : labels.style === null
                ? "none"
                : `${labels.prefix}${labels.symbol ?? labels.style}${labels.suffix}`;
        found.push(kind === "choices" ? (marked ? "bold" : "plain") : label);
      }
    for (const child of node.content ?? []) walk(child);
  };
  walk(content);
  return found;
}

describe("exam settings read in source order", () => {
  const questions = ["\\titledquestion{One} Alpha", "\\titledquestion{Two} Beta"] as const;
  it.each([
    // A question format is global: past its group and into the next list.
    ["\\qformat{\\thequestiontitle\\hfill}", "decimal.", "title", true],
    // A label definition ends with its group, so with the list it stands in.
    ["\\renewcommand{\\questionlabel}{Q\\thequestion}", "decimal.", "Qdecimal", false],
  ] as const)("%s", (setting, plain, set, global) => {
    // [setting, the class default, what the setting draws, whether it outlives its group]
    const titled = (label: string, name: string) => (label === "title" ? `title ${name}` : label);
    const expected: Record<Place, string[]> = {
      preamble: [titled(set, "One"), titled(set, "Two"), titled(set, "Three"), titled(set, "Four")],
      before: [titled(set, "One"), titled(set, "Two"), titled(set, "Three"), titled(set, "Four")],
      between: [
        plain,
        titled(set, "Two"),
        ...(global ? [titled(set, "Three"), titled(set, "Four")] : [plain, plain]),
      ],
      group: global
        ? [plain, titled(set, "Two"), titled(set, "Three"), titled(set, "Four")]
        : [plain, plain, plain, plain],
      passed: [titled(set, "One"), titled(set, "Two"), titled(set, "Three"), titled(set, "Four")],
      unpassed: [plain, plain, plain, plain],
    };
    for (const place of PLACES)
      expect(
        drawn(
          document(place, setting, questions, "\\titledquestion{Three} Gamma", "questions"),
          "questions",
        ),
        place,
      ).toEqual(expected[place]);
  });

  it("returns to the default from where a reset stands", () => {
    const content = projectLatexVisualDocument(
      "\\documentclass{exam}\n\\qformat{\\thequestiontitle\\hfill}\n\\begin{document}\n\\begin{questions}\n\\titledquestion{One} Alpha\n\n\\noqformat\n\n\\titledquestion{Two} Beta\n\\end{questions}\n\\begin{questions}\n\\titledquestion{Three} Gamma\n\\end{questions}\n\\end{document}\n",
    ).content;
    expect(drawn(content, "questions")).toEqual(["title One", "decimal.", "decimal."]);
  });

  it.each(PLACES)("marks a checkbox with the symbol set %s", (place) => {
    const shown = drawn(
      document(
        place,
        "\\checkboxchar{X}",
        ["\\choice One", "\\choice Two"],
        "\\choice Three",
        "checkboxes",
      ),
      "checkboxes",
    );
    const [symbol, circle] = ["X", "checkbox"];
    expect(shown).toEqual(
      {
        preamble: [symbol, symbol, symbol, symbol],
        before: [symbol, symbol, symbol, symbol],
        between: [circle, symbol, circle, circle],
        group: [circle, circle, circle, circle],
        passed: [symbol, symbol, symbol, symbol],
        unpassed: [circle, circle, circle, circle],
      }[place],
    );
  });

  it.each(["preamble", "before", "between", "group"] as const)(
    "marks correct choices from where answers stop printing (%s)",
    (place) => {
      expect(drawn(withAnswers(place), "choices"), place).toEqual(
        {
          preamble: ["plain", "plain", "plain", "plain"],
          before: ["plain", "plain", "plain", "plain"],
          between: ["bold", "plain", "bold", "bold"],
          group: ["bold", "bold", "bold", "bold"],
        }[place],
      );
    },
  );

  it("withholds numbers only from a call that may step the counter", () => {
    const numbers = (preamble: string, call: string) =>
      drawn(
        projectLatexVisualDocument(
          `\\documentclass{exam}\n${preamble}\\begin{document}\n\\begin{questions}\n\\question Alpha\n\\question Beta ${call}\n\\question Gamma\n\\end{questions}\n\\end{document}\n`,
        ).content,
        "questions",
      );
    const math = "\\newcommand{\\X}{\\mathbf{X}}\n\\newcommand{\\XX}{\\X\\X}\n";
    expect(numbers(math, "$\\XX$")).toEqual(["decimal.", "decimal.", "decimal."]);
    const skip =
      "\\newcommand{\\skip}{\\stepcounter{question}}\n\\newcommand{\\twice}{\\skip\\skip}\n";
    expect(numbers(skip, "\\twice")).toEqual(["decimal.", "decimal.", "withheld"]);
    expect(numbers(skip, "{\\twice}")).toEqual(["decimal.", "decimal.", "withheld"]);
    // A cycle, or a definition Visual does not read, is not proved inert.
    expect(numbers("\\newcommand{\\a}{\\b}\n\\newcommand{\\b}{\\a}\n", "$\\a$")).toEqual([
      "decimal.",
      "decimal.",
      "withheld",
    ]);
    expect(numbers("\\DeclareMathOperator{\\var}{Var}\n", "$\\var$")).toEqual([
      "decimal.",
      "decimal.",
      "decimal.",
    ]);
  });
});

describe("a flag the document declares", () => {
  /** One choice list after `before`; with `cls`, the class is a local one holding `cls`. */
  const exam = (preamble: string, before: string, cls?: string) => {
    const main = `\\documentclass{${cls === undefined ? "exam" : "local"}}\n${preamble}\\begin{document}\n${before}\\begin{questions}\\question Pick.\\begin{choices}\\CorrectChoice Yes\\choice No\\end{choices}\\end{questions}\n\\end{document}\n`;
    if (cls === undefined) return projectLatexVisualDocument(main).content;
    const all = new Map<string, VisualProjectFile>(
      Object.entries({ "main.tex": main, "local.cls": cls }).map(([path, contents]) => [
        path,
        { contents, revision: path, truncated: false },
      ]),
    );
    const absent = { has: (path: string) => !all.has(path) };
    const assembled = assembleVisualProject("main.tex", all, { absent });
    const context = visualProjectContext("main.tex", assembled, all, { absent });
    return projectLatexVisualDocument(assembled.source, 0, context.setupSource).content;
  };
  /** Whether the choice list marks its correct choice, then any item's own settings. */
  const answers = (content: JSONContent) => {
    const found: unknown[] = [];
    const walk = (node: JSONContent) => {
      const list = node.attrs?.latexExamList;
      if (list?.kind === "choices") {
        found.push(list.answers ?? false);
        for (const item of node.content ?? [])
          if (item.attrs?.latexExamHere) found.push(item.attrs.latexExamHere);
      }
      for (const child of node.content ?? []) walk(child);
    };
    walk(content);
    return found;
  };

  it.each(["blank", "bool", "toggle", "draft"])(
    "reads \\if%s{} as the flag's test: false until set",
    (flag) => {
      const declared = `\\newif\\if${flag}\n`;
      const test = `\\if${flag}{}\\printanswers\\fi\n`;
      expect(answers(exam(declared, test))).toEqual([false]);
      // Set by a plain statement before the list, the switch runs.
      expect(answers(exam(declared, `\\${flag}true\n${test}`))).toEqual([true]);
      // Set where TeX may not run it, the switch is not proved: nothing is marked.
      const maybe = `\\ifodd\\value{page}\\${flag}true\\fi\n${test}`;
      expect(answers(exam(declared, maybe))).toEqual([false]);
      // Set in a definition, it holds wherever that is used.
      const later = `\\newcommand{\\on}{\\${flag}true}\n`;
      expect(answers(exam(declared + later, `\\on\n${test}`))).toEqual([false]);
    },
  );

  it.each(["", "\n\n"])("negates only the prefixed flag across %j", (gap) => {
    for (const value of [true, false]) {
      const preamble = `\\newif\\ifkey\\key${value}\n`;
      const toggle = `${gap}\\printanswers${gap}`;
      const test = "\\unless \\ifkey";
      expect(answers(exam(preamble, `${test}${toggle}\\fi\n`))).toEqual([!value]);
      expect(answers(exam(preamble, `${test}\\else${toggle}\\fi\n`))).toEqual([value]);
    }
  });

  it.each([
    [
      "a flag set in its own paragraph",
      "\\newif\\ifblank\\blanktrue\\ifblank{}\\printanswers\\fi",
      false,
    ],
    ["a flag set in an earlier one", "\\newif\\ifkey\\keytrue\n\n\\ifkey\\printanswers\\fi", true],
    [
      "a false flag across paragraphs",
      "\\newif\\ifkey\n\n\\ifkey\n\n\\printanswers\n\n\\fi",
      false,
    ],
  ])("reads %s, declared in the body, before an answer", (_case, before, marked) => {
    expect(answers(exam("", `${before}\n\n`))).toEqual([marked]);
  });

  it.each([
    ["the first question", "\\iftrue\\noprintanswers\\fi\n", "", ["plain", "plain"]],
    ["the first choice", "", "\\iftrue\\noprintanswers\\fi\n", ["plain", "plain"]],
    ["the first choice, proved", "", "\\noprintanswers\n", ["plain", "plain"]],
  ])("reads an answer switch in a list's lead before %s", (_case, question, choice, shown) => {
    const source = `\\documentclass{exam}\n\\printanswers\n\\begin{document}\n\\begin{questions}\n${question}\\question Q\n\\begin{choices}\n${choice}\\CorrectChoice Yes\n\\choice No\n\\end{choices}\n\\end{questions}\n\\end{document}\n`;
    expect(drawn(projectLatexVisualDocument(source).content, "choices")).toEqual(shown);
    const on = source.replace("\\printanswers\n", "").replaceAll("\\noprint", "\\print");
    expect(drawn(projectLatexVisualDocument(on).content, "choices")).toEqual(
      question + choice === "\\noprintanswers\n" ? ["bold", "bold"] : ["plain", "plain"],
    );
  });

  it("reads a flag a local class declares", () => {
    const cls = "\\LoadClass{exam}\n\\newif\\ifblank\n";
    expect(answers(exam("", "\\ifblank{}\\printanswers\\fi\n", cls))).toEqual([false]);
    expect(answers(exam("", "\\blanktrue\n\\ifblank{}\\printanswers\\fi\n", cls))).toEqual([true]);
  });
});

/** The same lists with answers printing from the class option. */
function withAnswers(place: "preamble" | "before" | "between" | "group"): JSONContent {
  const source = projectSourceWithAnswers(place);
  return projectLatexVisualDocument(source).content;
}

function projectSourceWithAnswers(place: "preamble" | "before" | "between" | "group"): string {
  const list = (between = "") =>
    `\\begin{questions}\n\\question Pick\n\\begin{choices}\n\\CorrectChoice One\n${between}\\CorrectChoice Two\n\\end{choices}\n\\end{questions}`;
  const setting = "\\noprintanswers";
  const between =
    place === "between"
      ? `\n${setting}\n\n`
      : place === "group"
        ? `\nText {${setting}} more.\n\n`
        : "";
  return `\\documentclass[answers]{exam}\n${place === "preamble" ? `${setting}\n` : ""}\\begin{document}\n${place === "before" ? `${setting}\n` : ""}${list(between)}\n\n\\begin{questions}\n\\question Again\n\\begin{choices}\n\\CorrectChoice Three\n\\CorrectChoice Three\n\\end{choices}\n\\end{questions}\n\\end{document}\n`;
}

describe("a flag's declaration in the files TeX reads", () => {
  // `\ifblank` is etoolbox's test unless the project declares `\newif\ifblank` before it. A
  // declaration only in this block or later leaves it not proved there.
  const conditional =
    "\\begin{enumerate}\n\\item A\n\\ifblank{x}\\item B\\fi\n\\item C\n\\end{enumerate}\n";
  // As the test, the switch runs: the answer is marked. As a conditional, or not proved, the
  // switch may not run: nothing is marked.
  const switched =
    "\\ifblank{}\\printanswers\\fi\n\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}\n\\end{questions}\n";
  /** The project's main file's projection, read through its own files. */
  const project = (entries: Record<string, string>) => {
    const files = new Map(
      Object.entries(entries).map(([path, contents]): [string, VisualProjectFile] => [
        path,
        { contents, revision: path, truncated: false },
      ]),
    );
    const absent = { has: (path: string) => !files.has(path) };
    const assembled = assembleVisualProject("main.tex", files, { absent });
    const context = visualProjectContext("main.tex", assembled, files, { absent });
    return projectLatexVisualDocument(assembled.source, 0, context.setupSource).content;
  };
  /** How many items the list draws; "source" when it stays as written. */
  const items = (entries: Record<string, string>) => {
    let count: number | "source" = "source";
    const walk = (node: JSONContent) => {
      if (node.type === "orderedList") count = node.content?.length ?? 0;
      else node.content?.forEach(walk);
    };
    walk(project(entries));
    return count;
  };
  /** Whether any choice list or choice marks its answer. */
  const marked = (entries: Record<string, string>) => {
    let found = false;
    const walk = (node: JSONContent) => {
      if (node.attrs?.latexExamList?.answers || node.attrs?.latexExamHere?.answers) found = true;
      node.content?.forEach(walk);
    };
    walk(project(entries));
    return found;
  };
  const main = (preamble: string, body: string, cls = "article") =>
    `\\documentclass{${cls}}\n${preamble}\\begin{document}\n${body}\\end{document}\n`;

  it("reads a flag declared in a file the preamble inputs", () => {
    const declared = { "macros.tex": "\\newif\\ifblank\n" };
    expect(items({ ...declared, "main.tex": main("\\input{macros}\n", conditional) })).toBe(2);
    expect(marked({ ...declared, "main.tex": main("\\input{macros}\n", switched, "exam") })).toBe(
      false,
    );
    expect(
      marked({ "macros.tex": "", "main.tex": main("\\input{macros}\n", switched, "exam") }),
    ).toBe(true);
  });

  it.each([
    ["in a chapter before its use: a conditional", "\\input{decl}\n\\input{use}\n", 2, false],
    ["in a file nothing includes: the test", "\\input{use}\n", null, true],
    ["in a chapter after its use: not proved", "\\input{use}\n\\input{decl}\n", "source", false],
  ] as const)("reads a flag declared %s", (_case, body, read, answers) => {
    const decl = { "decl.tex": "\\newif\\ifblank\n" };
    if (read !== null)
      expect(items({ ...decl, "use.tex": conditional, "main.tex": main("", body) })).toBe(read);
    expect(marked({ ...decl, "use.tex": switched, "main.tex": main("", body, "exam") })).toBe(
      answers,
    );
  });

  it("leaves a flag declared earlier in the same list not proved", () => {
    const inside = conditional.replace("\\item A\n", "\\item A \\newif\\ifblank\n");
    expect(items({ "main.tex": main("", inside) })).toBe("source");
  });

  // The project reviewer's M5 probe, through the project's files.
  it("marks no answer after a test of a flag the preamble declares", () => {
    const main = `\\documentclass{exam}\n\\newif\\ifblank\n\\begin{document}\n${switched}\\end{document}\n`;
    expect(JSON.stringify(project({ "main.tex": main }))).toContain("CorrectChoice");
    expect(marked({ "main.tex": main })).toBe(false);
  });
});

describe("a class option's begin-document hook, after the whole preamble", () => {
  const lists = (preamble: string, cls: string) => {
    const main = `\\documentclass[labels]{local}\n${preamble}\\begin{document}\n\\begin{questions}\n\\titledquestion{Design} Pick.\n\\begin{choices}\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}\n\\begin{checkboxes}\n\\choice One\n\\end{checkboxes}\n\\end{questions}\n\\end{document}\n`;
    const all = new Map<string, VisualProjectFile>(
      Object.entries({ "main.tex": main, "local.cls": cls }).map(([path, contents]) => [
        path,
        { contents, revision: path, truncated: false },
      ]),
    );
    const absent = { has: (path: string) => !all.has(path) };
    const assembled = assembleVisualProject("main.tex", all, { absent });
    const context = visualProjectContext("main.tex", assembled, all, { absent });
    const found: Record<string, unknown> = {};
    const walk = (node: JSONContent) => {
      const list = node.attrs?.latexExamList;
      if (list?.kind) found[list.kind] = list;
      for (const child of node.content ?? []) walk(child);
    };
    walk(projectLatexVisualDocument(assembled.source, 0, context.setupSource).content);
    return found;
  };
  const option = (hook: string) =>
    `\\DeclareOption{labels}{\\AtBeginDocument{${hook}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n`;

  it("turns answers off after the main file's \\printanswers", () => {
    const found = lists("\\printanswers\n", option("\\noprintanswers"));
    expect(found.choices).not.toMatchObject({ answers: true });
  });

  it("draws the hook's titles and X over the main file's \\noqformat and Y", () => {
    const found = lists(
      "\\noqformat\n\\checkboxchar{Y}\n",
      option("\\qformat{\\thequestiontitle\\hfill}\\checkboxchar{X}"),
    );
    expect(found.questions).toMatchObject({ titles: true });
    expect(found.checkboxes).toMatchObject({ symbol: "X" });
  });
});
