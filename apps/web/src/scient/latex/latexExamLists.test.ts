// @effect-diagnostics nodeBuiltinImport:off -- reads the stylesheet the rules under test live in.
import * as NodeFS from "node:fs";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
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

const raws = (node: JSONContent): string[] =>
  node.type === "latexRawBlock" ? [String(node.attrs?.raw)] : (node.content ?? []).flatMap(raws);

const pieces = (node: JSONContent): string[] =>
  node.type === "latexInlineCommand" && node.attrs?.name === "source"
    ? [String(node.attrs.raw)]
    : (node.content ?? []).flatMap(pieces);

const lists = (node: JSONContent): JSONContent[] =>
  (node.attrs?.latexExamList ? [node] : []).concat((node.content ?? []).flatMap(lists));

const items = (node: JSONContent): JSONContent[] =>
  (node.type === "listItem" ? [node] : []).concat((node.content ?? []).flatMap(items));

function editText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  let done = false;
  const visit = (node: JSONContent) => {
    if (done) return;
    if (node.type === "text" && node.text?.includes(from)) {
      node.text = node.text.replace(from, to);
      done = true;
      return;
    }
    node.content?.forEach(visit);
  };
  visit(next);
  if (!done) throw new Error(`no text ${from}`);
  return next;
}

function expectNarrow(source: string, from: string, to: string) {
  const projection = projectLatexVisualDocument(source);
  const changed = applyLatexVisualDocumentChange(
    source,
    projection,
    editText(projection.content, from, to),
  );
  expect(changed?.source).toBe(source.replace(from, to));
}

function expectUnchanged(source: string) {
  const projection = projectLatexVisualDocument(source);
  expect(
    applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.source,
  ).toBe(source);
  return projection;
}

/** Enter at the end of the item's first paragraph: the editor's new item drops points. */
function enterAfter(content: JSONContent, text: string, typed: string): JSONContent {
  const next = structuredClone(content);
  const visit = (node: JSONContent): boolean => {
    const children = node.content ?? [];
    for (const [index, item] of children.entries()) {
      if (item.type === "listItem" && JSON.stringify(item.content?.[0]).includes(text)) {
        const { latexExamItem: _points, ...attrs } = item.attrs ?? {};
        children.splice(index + 1, 0, {
          type: "listItem",
          attrs,
          content: [
            { type: "paragraph", content: [{ type: "text", text: typed }] },
            ...(item.content ?? []).slice(1),
          ],
        });
        item.content = item.content!.slice(0, 1);
        return true;
      }
      if (visit(item)) return true;
    }
    return false;
  };
  if (!visit(next)) throw new Error(`no item ${text}`);
  return next;
}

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
    const projection = projectLatexVisualDocument(source);
    const after = (text: string, typed: string) =>
      applyLatexVisualDocumentChange(
        source,
        projection,
        enterAfter(projection.content, text, typed),
      )?.source;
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
    const projection = projectLatexVisualDocument(source);
    const first = editText(projection.content, "Beta", "");
    const split = enterAfter(first, "Alpha", "Beta");
    const saved = applyLatexVisualDocumentChange(source, projection, split)!;
    expect(saved?.source).toBe(source.replace("Beta", `\n\\${kind} Beta`));
    const changed = applyLatexVisualDocumentChange(
      saved.source,
      saved.projection,
      editText(saved.projection.content, "Beta", "zBeta"),
    );
    expect(changed?.source).toBe(saved.source.replace("Beta", "zBeta"));
    expect(changed?.edit.patches).toHaveLength(1);
  });

  it("makes a new question on Enter beside a comment, after the line that keeps it", () => {
    for (const first of ["\\question Alpha% KEEP\n", "\\question Alpha\n% KEEP\n"]) {
      const source = exam(`\\begin{questions}\n${first}\\question Beta\n\\end{questions}`);
      const projection = projectLatexVisualDocument(source);
      expect(
        applyLatexVisualDocumentChange(
          source,
          projection,
          enterAfter(projection.content, "Alpha", "Z"),
        )?.source,
      ).toBe(source.replace(first, `${first}\\question Z\n`));
    }
  });

  it("keeps the exam environment and its items when asked to make another kind of list", () => {
    const source = exam(SAMPLE);
    const projection = projectLatexVisualDocument(source);
    const next = structuredClone(projection.content);
    const questions = next.content!.find((node) => node.attrs?.latexExamList)!;
    questions.type = "bulletList";
    expect(applyLatexVisualDocumentChange(source, projection, next)).toBeNull();
  });

  it("moves a part to the question level with its points, changing only its command", () => {
    const source = exam(SAMPLE);
    const projection = projectLatexVisualDocument(source);
    const next = structuredClone(projection.content);
    const questions = next.content!.find((node) => node.attrs?.latexExamList)!;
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

  const listOf = (content: JSONContent, at = 0) => lists(content)[at]!;
  const apply = (source: string, edit: (content: JSONContent) => void) => {
    const projection = projectLatexVisualDocument(source);
    const next = structuredClone(projection.content);
    edit(next);
    return applyLatexVisualDocumentChange(source, projection, next)?.source ?? null;
  };

  it("writes a reorder of items that differ only in their openings", () => {
    for (const first of ["\\titledquestion{Design} Same", "\\bonusquestion Same"]) {
      const source = exam(`\\begin{questions}\n${first}\n\\question Same\n\\end{questions}`);
      expect(apply(source, (content) => listOf(content).content!.reverse())).toBe(
        exam(`\\begin{questions}\n\\question Same\n${first}\n\\end{questions}`),
      );
    }
  });

  it("joins two items only when the joined item's opening carries nothing", () => {
    const joined = (source: string, typed = "") =>
      apply(source, (content) => {
        const list = listOf(content);
        const [removed] = list.content!.splice(1, 1);
        const paragraph = list.content![0]!.content![0]!;
        paragraph.content = [
          ...(paragraph.content ?? []),
          ...(typed ? [{ type: "text", text: typed }] : []),
          ...(removed!.content![0]!.content ?? []),
        ];
      });
    const choices = (second: string) =>
      exam(
        `\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice One\n${second} Two\n\\end{choices}\n\\end{questions}`,
      );
    const inner = (source: string, edit: (list: JSONContent) => void) =>
      apply(source, (content) => edit(listOf(content, 1)));
    const joinInner = (source: string, typed = "") =>
      inner(source, (list) => {
        const [removed] = list.content!.splice(1, 1);
        const paragraph = list.content![0]!.content![0]!;
        paragraph.content = [
          ...(paragraph.content ?? []),
          ...(typed ? [{ type: "text", text: typed }] : []),
          ...(removed!.content![0]!.content ?? []),
        ];
      });
    // Delete after "One": a plain choice joins; the correct choice would lose its mark.
    expect(joinInner(choices("\\choice"))).toBe(
      choices("\\choice").replace("One\n\\choice Two", "OneTwo"),
    );
    expect(joinInner(choices("\\CorrectChoice"))).toBeNull();
    // Pasting over just the boundary joins them too.
    expect(joinInner(choices("\\CorrectChoice"), "X")).toBeNull();
    // Deleting the whole item is always allowed.
    expect(inner(choices("\\CorrectChoice"), (list) => list.content!.splice(1, 1))).toBe(
      choices("\\CorrectChoice").replace("\\CorrectChoice Two\n", ""),
    );
    const questions = exam(
      "\\begin{questions}\n\\question Alpha\n\\bonustitledquestion{Design}[5] Beta\n\\end{questions}",
    );
    expect(joined(questions)).toBeNull();
    expect(apply(questions, (content) => listOf(content).content!.splice(1, 1))).toBe(
      questions.replace("\\bonustitledquestion{Design}[5] Beta\n", ""),
    );
  });

  it("keeps each opener with its own item, however many items have one", () => {
    const choices = exam(
      "\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice Alpha\n\\CorrectChoice Beta\n\\CorrectChoice Gamma\n\\choice Delta\n\\end{choices}\n\\end{questions}",
    );
    const edited = (edit: (items: JSONContent[]) => void) =>
      apply(choices, (content) => edit(listOf(content, 1).content!));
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
    const pasted = (source: string, at: number, list = 0) =>
      apply(source, (content) => {
        const items = listOf(content, list).content!;
        const [cut] = items.splice(1, 1);
        // A paste reads back what a copy carries: the item's opening and correct mark.
        const element = {
          getAttribute: (name: string) =>
            latexExamItemAttributes(cut!.attrs?.latexExamItem)[name] ?? null,
          hasAttribute: (name: string) =>
            name in latexExamItemAttributes(cut!.attrs?.latexExamItem),
        } as unknown as HTMLElement;
        items.splice(at, 0, {
          type: "listItem",
          attrs: { latexExamItem: latexExamItemFromElement(element) },
          ...(cut!.content ? { content: cut!.content } : {}),
        });
      });
    const choices = exam(
      "\\begin{questions}\n\\question Pick.\n\\begin{choices}\n\\choice One\n\\CorrectChoice Beta\n\\choice Gamma\n\\end{choices}\n\\end{questions}",
    );
    expect(pasted(choices, 2, 1)).toBe(
      choices.replace(
        "\\CorrectChoice Beta\n\\choice Gamma\n",
        "\\choice Gamma\n\\CorrectChoice Beta\n",
      ),
    );
    const questions = exam(
      "\\begin{questions}\n\\question Alpha\n\\bonustitledquestion{Design}[5] Beta\n\\question Gamma\n\\end{questions}",
    );
    expect(pasted(questions, 2)).toBe(
      questions.replace(
        "\\bonustitledquestion{Design}[5] Beta\n\\question Gamma\n",
        "\\question Gamma\n\\bonustitledquestion{Design}[5] Beta\n",
      ),
    );
  });

  it("changes only an item's command when it moves a level, comments included", () => {
    const source = exam(
      "\\begin{questions}\n\\question One\n\\begin{parts}\n\\part Uno\n\\part Two% KEEP\n\\end{parts}\n\\end{questions}",
    );
    // Shift-Tab on the last part: it becomes the next question.
    expect(
      apply(source, (content) => {
        const questions = listOf(content);
        const parts = listOf(content, 1);
        const [moved] = parts.content!.splice(1, 1);
        questions.content!.push(moved!);
      }),
    ).toBe(
      source
        .replace("\\part Two% KEEP\n", "")
        .replace("\\end{parts}\n", "\\end{parts}\n\\question Two% KEEP\n"),
    );
    // Tab on a question with a comment: it joins the parts before it.
    const flat = exam(
      "\\begin{questions}\n\\question One\n\\begin{parts}\n\\part Uno\n\\end{parts}\n\\bonusquestion[2] Two% KEEP\n\\end{questions}",
    );
    expect(
      apply(flat, (content) => {
        const questions = listOf(content);
        const parts = listOf(content, 1);
        const [moved] = questions.content!.splice(1, 1);
        parts.content!.push(moved!);
      }),
    ).toBe(
      flat
        .replace("\\bonusquestion[2] Two% KEEP\n", "")
        .replace("\\part Uno\n", "\\part Uno\n\\bonuspart[2] Two% KEEP\n"),
    );
  });

  it("types into its own paragraph, never taking another item's equal text", () => {
    expect(
      apply(
        exam(
          "\\begin{questions}\n\\question Alpha BetaZ\n\\question Alpha   Beta\n\\end{questions}",
        ),
        (content) => {
          const paragraph = listOf(content).content![1]!.content![0]!;
          paragraph.content = [{ type: "text", text: "Alpha BetaZ" }];
        },
      ),
    ).toBe(
      exam(
        "\\begin{questions}\n\\question Alpha BetaZ\n\\question Alpha   BetaZ\n\\end{questions}",
      ),
    );
    const marked = exam(
      "\\begin{questions}\n\\question Alpha \\emph{Beta}Z\n\\question Alpha \\textit{Beta}X\n\\end{questions}",
    );
    expect(
      apply(marked, (content) => {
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

  it("reads the labels and point settings of a local class built on exam", () => {
    const files = new Map<string, VisualProjectFile>(
      Object.entries({
        "main.tex": exam(SAMPLE, "answers", "", "examjh"),
        "examjh.cls":
          "\\DeclareOption*{\\PassOptionsToClass{\\CurrentOption}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n\\renewcommand{\\partlabel}{\\thepartno)}\n\\bracketedpoints\n",
      }).map(([path, contents]) => [path, { contents, revision: path, truncated: false }]),
    );
    const absent = { has: (path: string) => !files.has(path) };
    const document = assembleVisualProject("main.tex", files, { absent });
    const context = visualProjectContext("main.tex", document, files, { absent });
    const projection = projectLatexVisualDocument(document.source, 0, context.setupSource);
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
    const project = (documentClass: string, cls: string, preamble = "") => {
      const files = new Map<string, VisualProjectFile>(
        Object.entries({
          "main.tex": `\\documentclass${documentClass}\n${preamble}\\begin{document}\n${SAMPLE}\n\\begin{solution}A\\end{solution}\n\\end{document}\n`,
          "local.cls": cls,
        }).map(([path, contents]) => [path, { contents, revision: path, truncated: false }]),
      );
      const absent = { has: (path: string) => !files.has(path) };
      const document = assembleVisualProject("main.tex", files, { absent });
      const context = visualProjectContext("main.tex", document, files, { absent });
      const projection = projectLatexVisualDocument(document.source, 0, context.setupSource);
      return {
        label: lists(projection.content)[0]!.attrs?.latexExamList,
        muted: boxes(projection.content).map((box) => box.attrs?.layout?.hidden === true),
      };
    };
    // Options the class gives exam, and options it passes on.
    expect(project("{local}", "\\LoadClass[answers]{exam}\n").muted).toEqual([false]);
    expect(project("{local}", "\\LoadClass{exam}\n").muted).toEqual([true]);
    const forwards =
      "\\DeclareOption*{\\PassOptionsToClass{\\CurrentOption}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(project("[answers]{local}", forwards).muted).toEqual([false]);
    expect(project("[12pt]{local}", forwards).muted).toEqual([true]);
    // An option the class handles itself, or passes on only sometimes, may print answers.
    const own =
      "\\DeclareOption{key}{\\PassOptionsToClass{answers}{exam}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(project("[key]{local}", own).muted).toEqual([false]);
    expect(project("{local}", own).muted).toEqual([true]);
    expect(
      project("{local}", "\\LoadClass{exam}\n\\ifdefined\\key\\printanswers\\fi\n").muted,
    ).toEqual([false]);
    // A label the class prints in a way Visual cannot follow is not drawn as the default.
    const bold = project(
      "{local}",
      "\\LoadClass{exam}\n\\renewcommand{\\questionlabel}{\\textbf{Q\\thequestion}}\n",
    );
    expect(bold.label.style).toBeNull();
    expect(project("{local}", "\\LoadClass{exam}\n").label.style).toBe("decimal");
    // The flag `\printanswers` sets, as the class sets it directly.
    expect(project("{local}", "\\LoadClass{exam}\n\\printanswerstrue\n").muted).toEqual([false]);
    // A passed option's code is read like the rest of the class; one not passed runs none.
    const labels =
      "\\DeclareOption{labels}{\\AtBeginDocument{\\renewcommand{\\questionlabel}{Q\\thequestion}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(project("[labels]{local}", labels).label).toMatchObject({
      style: "decimal",
      prefix: "Q",
    });
    expect(project("{local}", labels).label).toMatchObject({ style: "decimal", suffix: "." });
    const formats =
      "\\DeclareOption{labels}{\\AtBeginDocument{\\qformat{\\thequestiontitle\\hfill}\\checkboxchar{X}}}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(project("[labels]{local}", formats).label).toMatchObject({ style: null, titles: true });
    expect(project("{local}", formats).label.style).toBe("decimal");
    // Code the option runs in a hook that may not run is not read.
    const maybe =
      "\\DeclareOption{labels}{\\ifdefined\\x\\AtBeginDocument{\\qformat{X\\hfill}}\\fi}\n\\ProcessOptions\\relax\n\\LoadClass{exam}\n";
    expect(project("[labels]{local}", maybe).label.style).toBeNull();
  });

  it("draws no label a list's hook may change", () => {
    const style = (preamble: string) =>
      lists(projectLatexVisualDocument(exam(SAMPLE, "", preamble)).content)
        .slice(0, 2)
        .map((node) => node.attrs?.latexExamList.style);
    expect(style("\\renewcommand{\\questionshook}{\\setcounter{question}{9}}\n")).toEqual([
      null,
      "lower-alpha",
    ]);
    expect(style("\\renewcommand{\\partshook}{\\setlength{\\leftmargin}{0pt}}\n")).toEqual([
      "decimal",
      "lower-alpha",
    ]);
    // A label definition that may or may not run is not read.
    expect(style("\\ifdefined\\key\\renewcommand{\\thepartno}{\\roman{partno}}\\fi\n")).toEqual([
      "decimal",
      null,
    ]);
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

const boxes = (node: JSONContent): JSONContent[] =>
  (node.type === "latexScientific" && node.attrs?.layout?.kind === "environment"
    ? [node]
    : []
  ).concat((node.content ?? []).flatMap(boxes));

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
      expect(
        boxes(projection.content).map((box) => [box.attrs?.environment, box.attrs?.layout]),
      ).toEqual([
        [
          "solutionorlines",
          {
            kind: "environment",
            solution: true,
            printsWithAnswers: true,
            ...(hidden ? { hidden: true } : {}),
            opening: "\\begin{solutionorlines}[4cm]".length,
            closing: "\\end{solutionorlines}".length,
            label: "[4cm]",
          },
        ],
        [
          "solution",
          {
            kind: "environment",
            solution: true,
            printsWithAnswers: true,
            ...(hidden ? { hidden: true } : {}),
            opening: "\\begin{solution}".length,
            closing: "\\end{solution}".length,
            label: "",
          },
        ],
      ]);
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
