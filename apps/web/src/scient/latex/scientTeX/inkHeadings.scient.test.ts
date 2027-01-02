import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import type { InkAction, InkPoint } from "@scientfactory/ink";
import { describe, expect, it } from "vite-plus/test";

// Each source is reduced from an arXiv book, thesis or paper Visual showed as source.
const book = (body: string, preamble = "") =>
  `\\documentclass{book}\n\\usepackage{amsmath}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;
const open = (source: string) => {
  const session = createScientexSession(source);
  const { paper } = session;
  const blocks = () => Array.from({ length: paper.length }, (_, index) => paper.block(index));
  const find = (text: string) => {
    for (const [block, view] of blocks().entries()) {
      const field = view.fields.findIndex((item) => item.text.includes(text));
      if (field >= 0) return { block, field, caret: view.fields[field]!.text.indexOf(text) };
    }
    throw new Error(`No field contains ${text}`);
  };
  const headings = () =>
    blocks().flatMap(({ heading, fields }) =>
      heading
        ? [[heading.level, heading.number, fields.map((field) => field.text).join("")] as const]
        : [],
    );
  return { session, paper, blocks, find, headings };
};
const symbols = (node: InkNode | null): string =>
  !node
    ? ""
    : node.kind === "symbol"
      ? node.text
      : node.kind === "row"
        ? node.items.map(symbols).join("")
        : "";

describe("a chapter", () => {
  const source = book(
    "\\chapter*{Preface}\n\nHello.\n\n\\chapter[Short]{First \\emph{steps}}\\label{ch:one}\n\n" +
      "Body.\n\n\\section{Setup}\n\nMore.\n\n\\chapter{Second}\n\n\\section{Again}\n\n" +
      "\\appendix\n\\chapter{Tables}\n\nEnd.",
  );

  it("is a numbered heading above its sections", () => {
    const { headings, blocks } = open(source);
    expect(headings()).toEqual([
      [0, "", "Preface"],
      [0, "1", "First steps"],
      [1, "1.1", "Setup"],
      [0, "2", "Second"],
      [1, "2.1", "Again"],
      [0, "A", "Tables"],
    ]);
    expect(blocks().some((block) => block.protectedBlock)).toBe(false);
  });

  it("keeps its number where the document styles its own headings", () => {
    const style = String.raw`\makeatletter
\renewcommand{\section}{\@startsection{section}{1}{\z@}{-2ex}{1ex}{\large\bf}}
\makeatother
`;
    const { headings } = open(
      book(
        "\\chapter{One}\n\n\\section{Setup}\n\nText.\n\n\\section*{Aside}\n\n\\section{Again}",
        style,
      ),
    );
    expect(headings()).toEqual([
      [0, "1", "One"],
      [1, "1.1", "Setup"],
      [1, "", "Aside"],
      [1, "1.2", "Again"],
    ]);
  });

  it("keeps its command, short title and label while its title is edited", () => {
    const { session, paper, find } = open(source);
    const point = find("First ");
    expect(paper.replace(paper.revision, { ...point, caret: 4 }, "New First ")).toBe(true);
    const edited = source.replace("{First ", "{New First ");
    expect(session.source()).toBe(edited);
    expect(Array.from({ length: paper.length }, (_, i) => paper.block(i))).toEqual(
      open(edited).blocks(),
    );
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
    expect(paper.history(true)).toBe(true);
    expect(session.source()).toBe(edited);
  });

  it("takes the same numbering control as a section", () => {
    const { session, paper, find, headings } = open(source);
    const point = find("Second");
    expect(paper.actions?.(point)).toContain("toggleHeadingNumbered");
    expect(paper.transform?.(paper.revision, point, point.caret, "toggleHeadingNumbered")).toBe(
      true,
    );
    expect(session.source()).toBe(source.replace("\\chapter{Second}", "\\chapter*{Second}"));
    expect(headings().slice(3, 5)).toEqual([
      [0, "", "Second"],
      [1, "1.2", "Again"],
    ]);
  });

  it("changes only the command and keeps the caret inside styled text", () => {
    const { session, paper, find } = open(source);
    const p = { ...find("steps"), caret: 2 };
    let focus: InkPoint | undefined;
    paper.subscribe((next) => {
      focus = next;
    });
    expect(paper.transform!(paper.revision, p, p.caret, "heading2")).toBe(true);
    expect(session.source()).toBe(source.replace("\\chapter[", "\\subsection["));
    expect(focus).toEqual(p);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it("declines conversions that would discard the authored short title", () => {
    const src = book("\\chapter [Short] {Long}");
    const { session, paper, find } = open(src);
    const p = find("Long");
    for (const action of ["paragraph", "toggleHeadingNumbered", "heading1Unnumbered"] as const) {
      expect(paper.actions!(p)).not.toContain(action);
      expect(paper.transform!(paper.revision, p, 0, action)).toBe(false);
    }
    expect(paper.transform!(paper.revision, p, 0, "heading1")).toBe(true);
    expect(session.source()).toBe(src.replace("\\chapter", "\\section"));
  });

  it("makes every heading in the text menu available and keeps chapters out of articles", () => {
    for (const [level, command] of [
      "chapter",
      "section",
      "subsection",
      "subsubsection",
      "paragraph",
      "subparagraph",
    ].entries()) {
      const src = book("Title");
      const { paper, session, find } = open(src);
      const p = find("Title");
      for (const numbered of [true, false]) {
        const action = `heading${level}${numbered ? "" : "Unnumbered"}` as InkAction;
        expect(paper.actions!(p)).toContain(action);
        expect(paper.transform!(paper.revision, p, 0, action)).toBe(true);
        expect(session.source()).toBe(
          src.replace("Title", `\\${command}${numbered ? "" : "*"}{Title}`),
        );
        expect(paper.block(0).heading).toMatchObject({ level, numbered });
        expect(paper.history(false)).toBe(true);
        expect(session.source()).toBe(src);
      }
    }
    const article = open(book("Title").replace("{book}", "{article}"));
    expect(article.paper.actions!(article.find("Title"))).not.toContain("heading0");
  });

  it("leads its sections in the contents", () => {
    const { blocks } = open(source.replace("\\chapter*", () => "\\tableofcontents\n\n\\chapter*"));
    const contents = blocks().find((block) => block.contents)?.contents?.items;
    expect(contents?.map(({ level, number, label }) => [level, number, label])).toEqual([
      [0, "1", "First \\emph{steps}"],
      [1, "1.1", "Setup"],
      [0, "2", "Second"],
      [1, "2.1", "Again"],
      [0, "A", "Tables"],
    ]);
  });
});

it("uses the same outline for recovered headings and locally recompiled headings", () => {
  const source = book(String.raw`\newcommand{\photo}{\begin{figure}\begin{center}
\end{center}\end{figure}}
\makeatletter\@namedef{subjclassname@2020}{Topics}\makeatother
\tableofcontents
\chapter* {First}
\section{Next}
Last.`);
  const { session, paper, find, headings, blocks } = open(source);
  const point = find("First");
  const check = () => {
    const fresh = open(session.source());
    expect(headings()).toEqual(fresh.headings());
    const outline = (read: typeof blocks) =>
      read().map(({ heading, contents }) => ({ heading, contents }));
    expect(outline(blocks)).toEqual(outline(fresh.blocks));
  };
  expect(paper.transform!(paper.revision, point, point.caret, "toggleHeadingNumbered")).toBe(true);
  expect(headings()).toEqual([
    [0, "1", "First"],
    [1, "1.1", "Next"],
  ]);
  expect(session.source()).toBe(source.replace("\\chapter*", "\\chapter"));
  check();
  for (const redo of [false, true]) {
    expect(paper.history(redo)).toBe(true);
    check();
  }
});

it("retains comments when removing the command that ended a paragraph", () => {
  const source = book("\\section*{Appendix}\n% Notes\n\\subsection*{Title}\n% More\n\nBody.");
  const { session, paper, find, blocks } = open(source);
  const point = find("Title");
  expect(paper.transform!(paper.revision, point, 0, "paragraph")).toBe(true);
  expect(session.source()).toBe(source.replace("\\subsection*{Title}", "Title"));
  const check = () => expect(blocks()).toEqual(open(session.source()).blocks());
  check();
  for (const redo of [false, true]) {
    expect(paper.history(redo)).toBe(true);
    check();
  }
});

it("reads a protected command inside heading math", () => {
  const { blocks, find } = open(book("\\section{The $\\protect\\alpha$ decay}\n\nText."));
  const view = blocks()[find("decay").block]!;
  expect(view.heading?.level).toBe(1);
  expect(JSON.stringify(view.tree)).toContain("α");
  expect(symbols(view.tree)).not.toContain("⬚");
});
