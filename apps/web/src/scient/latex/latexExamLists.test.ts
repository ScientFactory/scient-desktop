// oxlint-disable effecttsgo/node-builtin-import -- reads the stylesheet the rules under test live in.
import * as NodeFS from "node:fs";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { project, retype, save, walk } from "./latexVisualDocument.testkit";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import {
  latexExamItemAttributes,
  latexExamItemFromElement,
  latexExamListAttributes,
} from "./latexExamLists";
import { assembleVisualProject, type VisualProjectFile } from "./latexProjectVisual";
import { visualProjectContext } from "./latexProjectContext";
import { latexExamNested } from "./latexExamSettings";
import { maskLatexSource } from "./latexSourceSyntax";

const exam = (body: string, options = "", preamble = "", documentClass = "exam") =>
  `\\documentclass${options ? `[${options}]` : ""}{${documentClass}}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

const raws = (node: JSONContent) =>
  walk(node)
    .filter((n) => n.type === "latexRawBlock")
    .map((n) => String(n.attrs?.raw));
const pieces = (node: JSONContent) =>
  walk(node)
    .filter((n) => n.type === "latexInlineCommand" && n.attrs?.name === "source")
    .map((n) => String(n.attrs?.raw));
const lists = (node: JSONContent) => walk(node).filter((n) => n.attrs?.latexExamList);
const items = (node: JSONContent) => walk(node).filter((n) => n.type === "listItem");
const boxes = (node: JSONContent) =>
  walk(node).filter((n) => n.type === "latexScientific" && n.attrs?.layout?.kind === "environment");
const listOf = (content: JSONContent, at = 0) => lists(content)[at]!;

function expectNarrow(source: string, from: string, to: string) {
  expect(save(source, retype(from, to))).toBe(source.replace(from, to));
}

function expectUnchanged(source: string) {
  const projection = projectLatexVisualDocument(source);
  expect(
    applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.source,
  ).toBe(source);
  return projection;
}

/** Enter at the end of the item's first paragraph: the editor's new item drops points. */
const enterAfter = (text: string, typed: string) => (content: JSONContent) => {
  for (const list of lists(content)) {
    const children = list.content!;
    const index = children.findIndex((item) => JSON.stringify(item.content?.[0]).includes(text));
    if (index < 0) continue;
    const item = children[index]!;
    const { latexExamItem: _points, ...attrs } = item.attrs ?? {};
    children.splice(index + 1, 0, {
      type: "listItem",
      attrs,
      content: [
        { type: "paragraph", content: [{ type: "text", text: typed }] },
        ...item.content!.splice(1),
      ],
    });
    return;
  }
  throw new Error(`no item ${text}`);
};

const SAMPLE = `\\begin{questions}
\\question[10] Let $f(x)=x^3-3x$.
\\begin{parts}
  \\part[4] Find all critical points.
  \\part[1] Classify them.
  \\begin{subparts}
    \\subpart Use the second derivative test.
    \\subpart Sketch the graph.
  \\end{subparts}
\\end{parts}
\\question[5] Which series converges?
\\begin{choices}
  \\choice $\\sum 1/n$
  \\CorrectChoice $\\sum 1/n^2$
\\end{choices}
\\end{questions}`;

describe("exam questions, parts and choices", () => {
  it("draws the lists with the class's labels, points and the correct choice", () => {
    const projection = expectUnchanged(exam(SAMPLE));
    expect(raws(projection.content)).toEqual([]);
    expect(lists(projection.content).map((list) => list.attrs?.latexExamList)).toEqual([
      { kind: "questions", style: "decimal", prefix: "", suffix: "." },
      { kind: "parts", style: "lower-alpha", prefix: "(", suffix: ")" },
      { kind: "subparts", style: "lower-roman", prefix: "", suffix: "." },
      { kind: "choices", style: "upper-alpha", prefix: "", suffix: "." },
    ]);
    expect(items(projection.content).map((item) => item.attrs?.latexExamItem ?? null)).toEqual([
      { points: "(10 points)", opening: "\\question[10]" },
      { points: "(4 points)", opening: "\\part[4]" },
      { points: "(1 point)", opening: "\\part[1]" },
      null,
      null,
      { points: "(5 points)", opening: "\\question[5]" },
      null,
      { correct: true, opening: "\\CorrectChoice" },
    ]);
    expect(latexExamListAttributes(lists(projection.content)[1]!.attrs?.latexExamList)).toEqual({
      "data-latex-exam-list": "parts",
      "data-latex-exam-label": "lower-alpha",
      style: '--scient-latex-list-prefix: "("; --scient-latex-list-suffix: ")"',
    });
    expect(latexExamItemAttributes({ points: "(10 points)" })).toEqual({
      "data-latex-exam-points": "",
      style: '--scient-latex-exam-points: "(10 points)"',
    });
  });

  it("edits text inside questions, parts and choices narrowly", () => {
    const source = exam(SAMPLE);
    expectNarrow(source, "Classify them", "Name them");
    expectNarrow(source, "Which series", "What series");
    expectNarrow(source, "Sketch the graph", "Draw the graph");
    expectNarrow(source, "Let ", "Take ");
  });

  it("makes a new question, part or choice on Enter, without the points of the one before", () => {
    const source = exam(SAMPLE);
    const after = (text: string, typed: string) => save(source, enterAfter(text, typed));
    expect(after("Which series", "New one")).toBe(
      source.replace("converges?\n", "converges?\n\\question New one\n\n"),
    );
    expect(after("Sketch the graph", "Label it")).toBe(
      // The new item goes after the last one's line end, as in any list.
      source.replace("Sketch the graph.\n  ", "Sketch the graph.\n  \\subpart Label it\n"),
    );
    expect(after("sum 1/n^2", "None")).toBe(source.replace("1/n^2$\n", "1/n^2$\n\\choice None\n"));
  });

  it.each([
    ["question", "\\question Alpha\tBeta"],
    ["part", "\\question Q\n\\begin{parts}\n\\part Alpha\tBeta\n\\end{parts}"],
  ])("retains the accepted %s bytes while typing in its split sibling", (kind, body) => {
    const source = exam(`\\begin{questions}\n${body}\n\\end{questions}`);
    const { projection, content: split } = project(source);
    retype("Beta", "")(split);
    enterAfter("Alpha", "Beta")(split);
    const saved = applyLatexVisualDocumentChange(source, projection, split)!;
    expect(saved?.source).toBe(source.replace("Beta", `\n\\${kind} Beta`));
    const next = structuredClone(saved.projection.content);
    retype("Beta", "zBeta")(next);
    const changed = applyLatexVisualDocumentChange(saved.source, saved.projection, next);
    expect(changed?.source).toBe(saved.source.replace("Beta", "zBeta"));
    expect(changed?.edit.patches).toHaveLength(1);
  });

  it("makes a new question on Enter beside a comment, after the line that keeps it", () => {
    for (const first of ["\\question Alpha% KEEP\n", "\\question Alpha\n% KEEP\n"]) {
      const source = exam(`\\begin{questions}\n${first}\\question Beta\n\\end{questions}`);
      expect(save(source, enterAfter("Alpha", "Z"))).toBe(
        source.replace(first, `${first}\\question Z\n`),
      );
    }
  });

  it("keeps the exam environment and its items when asked to make another kind of list", () => {
    const source = exam(SAMPLE);
    const { projection, content: next } = project(source);
    const questions = listOf(next);
    questions.type = "bulletList";
    expect(applyLatexVisualDocumentChange(source, projection, next)).toBeNull();
  });

  it("moves a part to the question level with its points, changing only its command", () => {
    const source = exam(SAMPLE);
    const { projection, content: next } = project(source);
    const questions = listOf(next);
    const first = questions.content![0]!;
    const parts = first.content!.find((node) => node.attrs?.latexExamList)!;
    // Shift-Tab on "Find all critical points": the part becomes a question of its own.
    const [moved] = parts.content!.splice(0, 1);
    questions.content!.splice(1, 0, moved!);
    expect(applyLatexVisualDocumentChange(source, projection, next)?.source).toBe(
      source
        .replace("  \\part[4] Find all critical points.\n", "")
        .replace("\\end{parts}\n", "\\end{parts}\n\\question[4] Find all critical points.\n  "),
    );
  });

  it("writes a reorder of items that differ only in their openings", () => {
    for (const first of ["\\titledquestion{Design} Same", "\\bonusquestion Same"]) {
      const source = exam(`\\begin{questions}\n${first}\n\\question Same\n\\end{questions}`);
      expect(save(source, (content) => listOf(content).content!.reverse())).toBe(
        exam(`\\begin{questions}\n\\question Same\n${first}\n\\end{questions}`),
      );
    }
  });

  it("joins two items only when the joined item's opening carries nothing", () => {
    const choices = (second: string) =>
      exam(
        `\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice One\n${second} Two\n\\end{choices}\n\\end{questions}`,
      );
    const editList = (source: string, at: number, edit: (list: JSONContent) => void) =>
      save(source, (content) => edit(listOf(content, at)));
    const join = (source: string, at: number, typed = "") =>
      editList(source, at, (list) => {
        const [removed] = list.content!.splice(1, 1);
        const paragraph = list.content![0]!.content![0]!;
        paragraph.content = [
          ...(paragraph.content ?? []),
          ...(typed ? [{ type: "text", text: typed }] : []),
          ...(removed!.content![0]!.content ?? []),
        ];
      });
    // Delete after "One": a plain choice joins; the correct choice would lose its mark.
    expect(join(choices("\\choice"), 1)).toBe(
      choices("\\choice").replace("One\n\\choice Two", "OneTwo"),
    );
    expect(join(choices("\\CorrectChoice"), 1)).toBeNull();
    // Pasting over just the boundary joins them too.
    expect(join(choices("\\CorrectChoice"), 1, "X")).toBeNull();
    // Deleting the whole item is always allowed.
    expect(editList(choices("\\CorrectChoice"), 1, (list) => list.content!.splice(1, 1))).toBe(
      choices("\\CorrectChoice").replace("\\CorrectChoice Two\n", ""),
    );
    const questions = exam(
      "\\begin{questions}\n\\question Alpha\n\\bonustitledquestion{Design}[5] Beta\n\\end{questions}",
    );
    expect(join(questions, 0)).toBeNull();
    expect(editList(questions, 0, (list) => list.content!.splice(1, 1))).toBe(
      questions.replace("\\bonustitledquestion{Design}[5] Beta\n", ""),
    );
  });

  it("keeps each opener with its own item, however many items have one", () => {
    const choices = exam(
      "\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice Alpha\n\\CorrectChoice Beta\n\\CorrectChoice Gamma\n\\choice Delta\n\\end{choices}\n\\end{questions}",
    );
    const edited = (edit: (items: JSONContent[]) => void) =>
      save(choices, (content) => edit(listOf(content, 1).content!));
    const text = (item: JSONContent) => item.content![0]!.content!;
    // A drag of "eta" and the break after it to Delta: Gamma joins Beta, and its mark goes to
    // Delta, where the dragged break opened an item. Two marked items stay two.
    expect(
      edited((items) => {
        const [, beta, gamma, delta] = items;
        text(beta!).splice(0, 1, { type: "text", text: "BGamma" });
        items.splice(2, 2, structuredClone(delta!), { ...gamma!, content: delta!.content! });
        text(items[2]!).splice(0, 1, { type: "text", text: "eta" });
      }),
    ).toBeNull();
    // Typing at the start of a marked item keeps it.
    expect(
      edited((items) => {
        text(items[1]!).unshift({ type: "text", text: "Now " });
      }),
    ).toBe(choices.replace("\\CorrectChoice Beta", "\\CorrectChoice Now Beta"));
  });

  it("restores a cut item's opening where it is pasted", () => {
    const pasted = (source: string, list: number) =>
      save(source, (content) => {
        const items = listOf(content, list).content!;
        const [cut] = items.splice(1, 1);
        // A paste reads back what a copy carries: the item's opening and correct mark.
        const attrs = latexExamItemAttributes(cut!.attrs?.latexExamItem);
        const element = {
          getAttribute: (name: string) => attrs[name] ?? null,
          hasAttribute: (name: string) => name in attrs,
        } as unknown as HTMLElement;
        items.splice(2, 0, {
          type: "listItem",
          attrs: { latexExamItem: latexExamItemFromElement(element) },
          ...(cut!.content ? { content: cut!.content } : {}),
        });
      });
    const beta = "\\CorrectChoice Beta";
    const gamma = "\\choice Gamma";
    const choices = (first: string, second: string) =>
      exam(
        `\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice One\n${first}\n${second}\n\\end{choices}\n\\end{questions}`,
      );
    expect(pasted(choices(beta, gamma), 1)).toBe(choices(gamma, beta));
    const bonus = "\\bonustitledquestion{Design}[5] Beta";
    const plain = "\\question Gamma";
    const questions = (first: string, second: string) =>
      exam(`\\begin{questions}\n\\question Alpha\n${first}\n${second}\n\\end{questions}`);
    expect(pasted(questions(bonus, plain), 0)).toBe(questions(plain, bonus));
  });

  it("changes only an item's command when it moves a level, comments included", () => {
    const source = exam(
      "\\begin{questions}\n\\question One\n\\begin{parts}\n\\part Uno\n\\part Two% KEEP\n\\end{parts}\n\\end{questions}",
    );
    const move = (from: number, to: number) => (content: JSONContent) => {
      const [moved] = listOf(content, from).content!.splice(1, 1);
      listOf(content, to).content!.push(moved!);
    };
    // Shift-Tab on the last part: it becomes the next question.
    expect(save(source, move(1, 0))).toBe(
      source
        .replace("\\part Two% KEEP\n", "")
        .replace("\\end{parts}\n", "\\end{parts}\n\\question Two% KEEP\n"),
    );
    // Tab on a question with a comment: it joins the parts before it.
    const flat = exam(
      "\\begin{questions}\n\\question One\n\\begin{parts}\n\\part Uno\n\\end{parts}\n\\bonusquestion[2] Two% KEEP\n\\end{questions}",
    );
    expect(save(flat, move(0, 1))).toBe(
      flat
        .replace("\\bonusquestion[2] Two% KEEP\n", "")
        .replace("\\part Uno\n", "\\part Uno\n\\bonuspart[2] Two% KEEP\n"),
    );
  });

  it("types into its own paragraph, never taking another item's equal text", () => {
    const plain = exam(
      "\\begin{questions}\n\\question Alpha BetaZ\n\\question Alpha   Beta\n\\end{questions}",
    );
    const typed = save(plain, (content) => {
      const paragraph = listOf(content).content![1]!.content![0]!;
      paragraph.content = [{ type: "text", text: "Alpha BetaZ" }];
    });
    expect(typed).toBe(plain.replace("Alpha   Beta", "Alpha   BetaZ"));
    const marked = exam(
      "\\begin{questions}\n\\question Alpha \\emph{Beta}Z\n\\question Alpha \\textit{Beta}X\n\\end{questions}",
    );
    expect(
      save(marked, (content) => {
        const paragraph = listOf(content).content![1]!.content![0]!;
        const last = paragraph.content!.at(-1)!;
        last.text = last.text!.replace(/X$/u, "Z");
      }),
    ).toBe(marked.replace("\\textit{Beta}X", "\\textit{Beta}Z"));
  });

  it("gives an item that opens with a formula an empty first line that writes nothing", () => {
    const source = exam(
      "\\begin{questions}\n\\question\n\\begin{equation*}\n  x=1\n\\end{equation*}\nSolve it.\n\\end{questions}",
    );
    const projection = expectUnchanged(source);
    const [item] = items(projection.content);
    expect(item!.content!.map((child) => child.type)).toEqual([
      "paragraph",
      "latexDisplayMath",
      "paragraph",
    ]);
    const next = structuredClone(projection.content);
    items(next)[0]!.content![0]!.content = [{ type: "text", text: "Consider" }];
    expect(applyLatexVisualDocumentChange(source, projection, next)?.source).toBe(
      source.replace("\\question\n", "\\question\nConsider\n"),
    );
  });

  it("locks what it cannot draw in place and keeps the rest of the list editable", () => {
    const source = exam(
      "\\begin{questions}\n\\titledquestion{Warm-up}[3] Add $1+1$.\n\\question[2 \\half] Why?\n\\uplevel{Read this first.}\n\\question Done.\n\\end{questions}",
    );
    const projection = expectUnchanged(source);
    expect(raws(projection.content)).toEqual([]);
    expect(pieces(projection.content)).toEqual(["\\uplevel{Read this first.}"]);
    expect(items(projection.content).map((item) => item.attrs?.latexExamItem ?? null)).toEqual([
      {
        points: "(3 points)",
        title: "Warm-up",
        opening: "\\titledquestion{Warm-up}[3]",
      },
      { points: "[2 \\half]", opening: "\\question[2 \\half]" },
      null,
    ]);
    expectNarrow(source, "Why?", "How?");
    expectNarrow(source, "Done.", "Finished.");
  });

  it("draws no default bold where the document sets the correct choice apart its own way", () => {
    const choices =
      "\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\CorrectChoice Yes\n\\end{choices}\n\\end{questions}";
    const attributes = (preamble: string) =>
      latexExamListAttributes(
        lists(projectLatexVisualDocument(exam(choices, "answers", preamble)).content)[1]!.attrs
          ?.latexExamList,
      );
    expect(attributes("")["data-latex-exam-emphasis"]).toBeUndefined();
    expect(attributes("\\CorrectChoiceEmphasis{\\itshape}\n")).toMatchObject({
      "data-latex-exam-answers": "",
      "data-latex-exam-emphasis": "unknown",
    });
    const css = NodeFS.readFileSync(new URL("./scient-latex.css", import.meta.url), "utf8");
    expect(css).toMatch(
      /ol\[data-latex-exam-answers\]:not\(\[data-latex-exam-emphasis\]\)\s*>\s*li\[data-latex-exam-correct\] \{\s*font-weight: bold;/u,
    );
  });

  it("shows a titled question's title where the question format prints it", () => {
    const body =
      "\\begin{questions}\n\\titledquestion{Design}[3] Alpha\n\\question Beta\n\\end{questions}";
    const read = (preamble: string) => {
      const content = projectLatexVisualDocument(exam(body, "", preamble)).content;
      return {
        list: latexExamListAttributes(lists(content)[0]!.attrs?.latexExamList),
        item: latexExamItemAttributes(items(content)[0]!.attrs?.latexExamItem),
      };
    };
    const titled = read("\\qformat{\\thequestiontitle\\hfill}\n");
    expect(titled.list["data-latex-exam-titles"]).toBe("");
    expect(titled.list["data-latex-exam-label"]).toBeUndefined();
    expect(titled.item["data-latex-exam-title"]).toBe("Design");
    // The class's own label prints the number, not the title; another format prints neither.
    expect(read("").list["data-latex-exam-titles"]).toBeUndefined();
    expect(
      read("\\qformat{Question \\thequestion\\hfill}\n").list["data-latex-exam-titles"],
    ).toBeUndefined();
    const css = NodeFS.readFileSync(new URL("./scient-latex.css", import.meta.url), "utf8");
    expect(css).toMatch(
      /ol\[data-latex-exam-titles\] > li\[data-latex-exam-title\]::marker \{\s*content: attr\(data-latex-exam-title\)/u,
    );
  });

  it("keeps answer blanks as small pieces in an editable prompt", () => {
    for (const eol of ["\n", "\r\n"])
      for (const blank of [
        "\\answerline[XYZ]",
        "\\answerline",
        "\\makebox[2in]{Name}",
        "\\fillin[XYZ][1in]",
      ]) {
        const source = exam(
          `\\begin{questions}${eol}\\question Alpha ${blank}${eol}\\question Next${eol}\\end{questions}`,
        ).replaceAll("\n", eol);
        const projection = expectUnchanged(source);
        expect(raws(projection.content)).toEqual([]);
        expect(pieces(projection.content)).toEqual([blank]);
        expectNarrow(source, "Alpha", "Beta");
      }
  });

  it("shows points as written and no labels it cannot follow", () => {
    const source = exam(
      SAMPLE,
      "",
      "\\pointname{ marks}\n\\renewcommand{\\partlabel}{\\thepartno)}\n\\renewcommand{\\thesubpart}{\\arabic{subpart}}\n\\renewcommand{\\choicelabel}{\\textbf{\\thechoice}}\n",
    );
    const projection = expectUnchanged(source);
    expect(lists(projection.content).map((list) => list.attrs?.latexExamList)).toEqual([
      { kind: "questions", style: "decimal", prefix: "", suffix: "." },
      { kind: "parts", style: "lower-alpha", prefix: "", suffix: ")" },
      { kind: "subparts", style: "decimal", prefix: "", suffix: "." },
      { kind: "choices", style: null, prefix: "", suffix: "" },
    ]);
    expect(items(projection.content)[0]!.attrs?.latexExamItem).toEqual({
      points: "[10]",
      opening: "\\question[10]",
    });
  });

  it("reads a class built on exam, and one it cannot read without guessing labels", () => {
    const built = projectLatexVisualDocument(
      exam(SAMPLE, "answers", "", "examjh"),
      0,
      exam("", "answers", "\\LoadClass{exam}\n", "examjh"),
    );
    // The document's options go to its own class; exam never sees them here.
    expect(lists(built.content)[0]!.attrs?.latexExamList).toEqual({
      kind: "questions",
      style: "decimal",
      prefix: "",
      suffix: ".",
    });
    const unread = projectLatexVisualDocument(exam(SAMPLE, "", "", "examjh"));
    expect(raws(unread.content)).toEqual([]);
    expect(lists(unread.content)[0]!.attrs?.latexExamList.style).toBeNull();
    expect(items(unread.content)[0]!.attrs?.latexExamItem).toEqual({
      points: "[10]",
      opening: "\\question[10]",
    });
  });

  function localProject(main: string, path: string, cls: string) {
    const files = new Map<string, VisualProjectFile>(
      Object.entries({ "main.tex": main, [path]: cls }).map(([path, contents]) => [
        path,
        { contents, revision: path, truncated: false },
      ]),
    );
    const absent = { has: (path: string) => !files.has(path) };
    const document = assembleVisualProject("main.tex", files, { absent });
    const context = visualProjectContext("main.tex", document, files, { absent });
    return projectLatexVisualDocument(document.source, 0, context.setupSource);
  }

  it("reads the labels and point settings of a local class built on exam", () => {
    const projection = localProject(
      exam(SAMPLE, "answers", "", "examjh"),
      "examjh.cls",
      "\\DeclareOption*{\\PassOptionsToClass{\\CurrentOption}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n\\renewcommand{\\partlabel}{\\thepartno)}\n\\bracketedpoints\n",
    );
    expect(lists(projection.content)[1]!.attrs?.latexExamList).toEqual({
      kind: "parts",
      style: "lower-alpha",
      prefix: "",
      suffix: ")",
      answers: true,
    });
    expect(items(projection.content)[0]!.attrs?.latexExamItem).toEqual({
      points: "[10]",
      opening: "\\question[10]",
    });
  });

  it("keeps what a local class may change unknown instead of the class's default", () => {
    const local = (documentClass: string, cls: string) => {
      const projection = localProject(
        `\\documentclass${documentClass}\n\\begin{document}\n${SAMPLE}\n\\begin{solution}A\\end{solution}\n\\end{document}\n`,
        "local.cls",
        cls,
      );
      return {
        label: lists(projection.content)[0]!.attrs?.latexExamList,
        muted: boxes(projection.content).map((box) => box.attrs?.layout?.hidden === true),
      };
    };
    // Options the class gives exam, and options it passes on.
    expect(local("{local}", "\\LoadClass[answers]{exam}\n").muted).toEqual([false]);
    expect(local("{local}", "\\LoadClass{exam}\n").muted).toEqual([true]);
    const forwards =
      "\\DeclareOption*{\\PassOptionsToClass{\\CurrentOption}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(local("[answers]{local}", forwards).muted).toEqual([false]);
    expect(local("[12pt]{local}", forwards).muted).toEqual([true]);
    // An option the class handles itself, or passes on only sometimes, may print answers.
    const own =
      "\\DeclareOption{key}{\\PassOptionsToClass{answers}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(local("[key]{local}", own).muted).toEqual([false]);
    expect(local("{local}", own).muted).toEqual([true]);
    expect(
      local("{local}", "\\LoadClass{exam}\n\\ifdefined\\key\\printanswers\\fi\n").muted,
    ).toEqual([false]);
    // A label the class prints in a way Visual cannot follow is not drawn as the default.
    const bold = local(
      "{local}",
      "\\LoadClass{exam}\n\\renewcommand{\\questionlabel}{\\textbf{Q\\thequestion}}\n",
    );
    expect(bold.label.style).toBeNull();
    expect(local("{local}", "\\LoadClass{exam}\n").label.style).toBe("decimal");
    // The flag `\printanswers` sets, as the class sets it directly.
    expect(local("{local}", "\\LoadClass{exam}\n\\printanswerstrue\n").muted).toEqual([false]);
    // A passed option's code is read like the rest of the class; one not passed runs none.
    const labels =
      "\\DeclareOption{labels}{\\AtBeginDocument{\\renewcommand{\\questionlabel}{Q\\thequestion}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(local("[labels]{local}", labels).label).toMatchObject({
      style: "decimal",
      prefix: "Q",
    });
    expect(local("{local}", labels).label).toMatchObject({ style: "decimal", suffix: "." });
    const formats =
      "\\DeclareOption{labels}{\\AtBeginDocument{\\qformat{\\thequestiontitle\\hfill}\\checkboxchar{X}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(local("[labels]{local}", formats).label).toMatchObject({ style: null, titles: true });
    expect(local("{local}", formats).label.style).toBe("decimal");
    // Code the option runs in a hook that may not run is not read.
    const maybe =
      "\\DeclareOption{labels}{\\ifdefined\\x\\AtBeginDocument{\\qformat{X\\hfill}}\\fi}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(local("[labels]{local}", maybe).label.style).toBeNull();
  });

  it("draws no label a list's hook may change", () => {
    const style = (preamble: string) =>
      lists(projectLatexVisualDocument(exam(SAMPLE, "", preamble)).content)
        .slice(0, 2)
        .map((node) => node.attrs?.latexExamList.style);
    for (const [definition, questions, parts] of [
      ["\\renewcommand{\\questionshook}{\\setcounter{question}{9}}\n", null, "lower-alpha"],
      ["\\renewcommand{\\partshook}{\\setlength{\\leftmargin}{0pt}}\n", "decimal", "lower-alpha"],
      // A label definition that may or may not run is not read.
      ["\\ifdefined\\key\\renewcommand{\\thepartno}{\\roman{partno}}\\fi\n", "decimal", null],
    ] as const)
      expect(style(definition), definition).toEqual([questions, parts]);
  });

  it("leaves the lists to a document that is not an exam", () => {
    const source = exam(SAMPLE, "", "", "article");
    expect(lists(projectLatexVisualDocument(source).content)).toEqual([]);
    const own = exam(SAMPLE, "", "\\newenvironment{questions}{}{}\n");
    expect(lists(projectLatexVisualDocument(own).content)).toEqual([]);
  });

  it("reads points past any run of comment lines, as the class does", () => {
    const source = exam(
      "\\begin{questions}\n\\question%one\n%two\n  [2] Beta\n\\question Gamma\n\\end{questions}",
    );
    const projection = expectUnchanged(source);
    expect(items(projection.content)[0]!.attrs?.latexExamItem?.points).toBe("(2 points)");
    expectNarrow(source, "Beta", "BetaZ");
    // A blank line after a comment ends the paragraph before the points.
    const ended = exam("\\begin{questions}\n\\question%one\n\n[2] Beta\n\\end{questions}");
    expect(items(projectLatexVisualDocument(ended).content)).toEqual([]);
  });

  it("leaves a list in source when an item's points or label could read differently", () => {
    for (const body of [
      "\\begin{questions}\n\\item[A] Text.\n\\end{questions}",
      "\\begin{questions}\nIntro.\n\\question Text.\n\\end{questions}",
    ]) {
      const source = exam(body);
      expect(lists(projectLatexVisualDocument(source).content)).toEqual([]);
      expectUnchanged(source);
    }
  });
});

describe("solutions and answers", () => {
  it("edits a solution inside a question or part, with a list of its own", () => {
    const body = `\\begin{questions}
\\question Describe each.
\\begin{parts}
\\part $x+y=1$
\\begin{solution}[1.5in]
This is a line.
\\end{solution}
\\end{parts}
\\begin{solution}
\\begin{parts}
\\item Leading is $x$.
\\part Free is $y$.
\\end{parts}
\\end{solution}
\\end{questions}`;
    for (const [options, documentClass] of [
      ["answers", "exam"],
      ["noanswers", "exam"],
      ["answers", "examjh"],
    ] as const) {
      const source = exam(body, options, "", documentClass);
      expectUnchanged(source);
      expectNarrow(source, "a line", "a straight line");
      expectNarrow(source, "Free is", "Free are");
    }
  });

  const QUESTION = `\\begin{questions}
\\question Prove that $\\sqrt{2}$ is irrational.
\\begin{solutionorlines}[4cm]
Suppose $\\sqrt2=p/q$ in lowest terms.
\\end{solutionorlines}
\\question Name a prime.
\\begin{solution}
Two.
\\end{solution}
\\end{questions}`;

  it("draws exam's solutions as boxes, muted when answers do not print", () => {
    for (const [options, preamble, hidden] of [
      ["noanswers", "", true],
      ["", "", true],
      ["answers", "", false],
      ["answers", "\\noprintanswers\n", true],
      ["", "\\printanswers\n", false],
    ] as const) {
      const projection = expectUnchanged(exam(QUESTION, options, preamble));
      expect(raws(projection.content)).toEqual([]);
      const expectedBox = (name: string, label: string) => [
        name,
        {
          kind: "environment",
          solution: true,
          printsWithAnswers: true,
          ...(hidden ? { hidden: true } : {}),
          opening: `\\begin{${name}}${label}`.length,
          closing: `\\end{${name}}`.length,
          label,
        },
      ];
      expect(
        boxes(projection.content).map((box) => [box.attrs?.environment, box.attrs?.layout]),
      ).toEqual([expectedBox("solutionorlines", "[4cm]"), expectedBox("solution", "")]);
    }
  });

  const muted = (source: string) =>
    boxes(projectLatexVisualDocument(source).content).map(
      (box) => box.attrs?.layout?.hidden === true,
    );

  it("applies answer settings in the body to what follows them, to the end of their group", () => {
    const solution = (text: string) => `\\begin{solution}${text}\\end{solution}`;
    // A switch between two solutions changes only the second.
    expect(muted(exam(`${solution("A")}\n\\printanswers\n${solution("B")}`))).toEqual([
      true,
      false,
    ]);
    expect(
      muted(
        exam(
          `${solution("A")}\n\\noprintanswers\n\\begin{solutionorbox}[2in]B\\end{solutionorbox}`,
          "answers",
        ),
      ),
    ).toEqual([false, true]);
    expect(muted(exam(`\\printanswerstrue\n${solution("A")}`))).toEqual([false]);
    // Inside a list, a switch holds to the end of the list, as TeX's group does.
    const list = `\\begin{questions}\n\\question One\n\\noprintanswers\n\\question Two\n${solution("A")}\n\\end{questions}\n${solution("B")}`;
    expect(muted(exam(list, "answers"))).toEqual([true, false]);
    // Correct choices stand out only where answers print.
    const choices = `\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}\n\\end{questions}`;
    const marked = (source: string) =>
      lists(projectLatexVisualDocument(source).content).map(
        (node) => node.attrs?.latexExamList.answers === true,
      );
    expect(marked(exam(`\\printanswers\n${choices}`))).toEqual([true, true]);
    expect(marked(exam(`${choices}\n\\printanswers`))).toEqual([false, false]);
  });

  it("leaves a solution unmuted where an answer setting may or may not have run", () => {
    const solution = "\\begin{solution}A\\end{solution}";
    // An unused definition changes nothing; a use of it leaves answers unknown from there.
    const key = "\\newcommand{\\answerkey}{\\printanswers}\n";
    expect(muted(exam(solution, "", key))).toEqual([true]);
    expect(muted(exam(`\\answerkey\n${solution}`, "", key))).toEqual([false]);
    expect(muted(exam(`${solution}\n\\answerkey\n${solution}`, "", key))).toEqual([true, false]);
    // In a condition, a setting may or may not hold.
    expect(muted(exam(solution, "", "\\ifdefined\\key\\printanswers\\fi\n"))).toEqual([false]);
    expect(muted(exam(`\\ifdefined\\key\\printanswers\\fi\n${solution}`))).toEqual([false]);
    // In a group it holds to the group's end, as the class's switch is local.
    expect(muted(exam(`Text {\\printanswers} more.\n\n${solution}`))).toEqual([true]);
    // A switch written as text is not a setting.
    expect(muted(exam(`\\verb|\\printanswers| % \\printanswers\n\n${solution}`))).toEqual([true]);
  });

  it("shows points as written after a body setting changes how they print", () => {
    const question = (points: number) =>
      `\\begin{questions}\n\\question[${points}] One\n\\end{questions}`;
    const shown = (source: string) =>
      items(projectLatexVisualDocument(source).content).map(
        (item) => item.attrs?.latexExamItem?.points,
      );
    expect(shown(exam(`${question(2)}\n\\bracketedpoints\n${question(3)}`))).toEqual([
      "(2 points)",
      "[3]",
    ]);
    expect(shown(exam(`\\pointname{ marks}\n${question(3)}`))).toEqual(["[3]"]);
    // The edited source stays the same; the points are presentation.
    expectUnchanged(exam(`${question(2)}\n\\bracketedpoints\n${question(3)}`));
    expectNarrow(exam(`${question(2)}\n\\bracketedpoints\n${question(3)}`), "One", "Uno");
  });

  it("edits a solution's text narrowly and keeps its space argument", () => {
    const source = exam(QUESTION, "noanswers");
    expectNarrow(source, "lowest terms", "least terms");
    expectNarrow(source, "Two.", "Three.");
  });

  it("draws a common answer name as a solution box by what the document says of it", () => {
    const body = "\\begin{answer}\nIt is $4$.\n\\end{answer}";
    const layout = (preamble: string) =>
      boxes(projectLatexVisualDocument(exam(body, "", preamble, "article")).content)[0]?.attrs
        ?.layout;
    expect(layout("")).toMatchObject({ solution: true });
    expect(layout("")).not.toHaveProperty("hidden");
    expect(layout("\\newenvironment{answer}{\\par\\textbf{Answer.} }{}\n")).not.toHaveProperty(
      "hidden",
    );
    expect(layout("\\usepackage{answers}\n\\Newassociation{answer}{Ans}{ans}\n")).toMatchObject({
      solution: true,
      hidden: true,
    });
    expect(layout("\\usepackage{comment}\n\\excludecomment{answer}\n")).toMatchObject({
      hidden: true,
    });
    expectNarrow(exam(body, "", "", "article"), "It is", "That is");
  });
});

describe("an exam flag declared past a long comment", () => {
  it("opens no condition where its name is declared", () => {
    const source = `\\newif%${"x".repeat(300)}\n\\ifdraft\n\\printanswers\n`;
    const nested = latexExamNested(maskLatexSource(source));
    expect(nested(source.indexOf("\\printanswers"))).toBe(false);
  });
});
