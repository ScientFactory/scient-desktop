import { getSchema, Node, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";
import {
  latexBeamerContents,
  latexBeamerSetup,
  latexEmptyWrapperNode,
  latexFrameWrappers,
  latexTitlePageDeclared,
  latexWrapperRuns,
  isLatexFrameEnvironment,
} from "./latexBeamer";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { LatexBeamerMark } from "./LatexSlideView";

const deck = (body: string, preamble = "", options = "") =>
  `\\documentclass${options}{beamer}\n${preamble}\\title{Talk}\n\\author{Ada}\n\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\n/gu, "\r\n");

function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}
function project(source: string) {
  const projection = projectLatexVisualDocument(source);
  return { projection, content: structuredClone(projection.content) };
}
function save(source: string, change: (content: JSONContent) => void) {
  const { projection, content } = project(source);
  change(content);
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}
/** Replace text inside the first text node that contains it. */
const retype = (from: string, to: string) => (content: JSONContent) => {
  const node = walk(content).find((item) => item.type === "text" && item.text?.includes(from));
  if (!node) throw new Error(`no text ${from}`);
  node.text = node.text!.replace(from, to);
};
const raws = (source: string) =>
  walk(project(source).content)
    .filter((node) => node.type === "latexRawBlock")
    .map((node) => String(node.attrs?.raw));
const slides = (source: string) =>
  walk(project(source).content).filter((node) => node.attrs?.layout?.kind === "slide");
/** No raw fallback, an unchanged save, and narrow edits of the given texts. */
function fidelity(source: string, ...edits: [string, string][]) {
  expect(raws(source)).toEqual([]);
  expect(save(source, () => {})).toBe(source);
  for (const [from, to] of edits)
    expect(save(source, retype(from, to))).toBe(source.replace(from, to));
}

describe("frames", () => {
  const frames = deck(
    [
      "\\begin{frame}[fragile,label=intro]{Why slides}{A subtitle}",
      "  Some text with \\alert{a point}. % comment",
      "  \\begin{itemize}",
      "  \\item<1-> First",
      "  \\item<2-| alert@2> Second",
      "  \\end{itemize}",
      "\\end{frame}",
      "",
      "\\section{Next part}",
      "",
      "\\begin{frame}[t]",
      "  \\frametitle<presentation>{Second $x^2$ slide}",
      "  \\framesubtitle{Below}",
      "  Body of two.",
      "\\end{frame}",
      "",
      "\\frame{\\frametitle{Third}",
      "  Command body.}",
      "\\frame[plain]{Untitled body.}",
    ].join("\n"),
  );

  it("opens every frame as a slide with editable titles and body", () => {
    expect(raws(frames)).toEqual([]);
    const opened = slides(frames);
    expect(opened.map((slide) => slide.attrs?.layout?.form)).toEqual([
      "environment",
      "environment",
      "command",
      "command",
    ]);
    const titles = opened.map((slide) =>
      (slide.content ?? [])
        .filter((child) => child.attrs?.layout?.kind === "slideTitle")
        .map((child) => `${child.attrs?.layout?.role}:${child.attrs?.raw}`),
    );
    expect(titles).toEqual([
      ["title:Why slides", "subtitle:A subtitle"],
      ["title:Second $x^2$ slide", "subtitle:Below"],
      ["title:Third"],
      [],
    ]);
    expect(opened[1]!.attrs?.layout?.align).toBe("t");
    expect(opened[3]!.attrs?.layout?.plain).toBe(true);
  });

  it("saves unchanged and edits titles, subtitles and bodies narrowly", () => {
    fidelity(
      frames,
      ["Why slides", "Why decks"],
      ["A subtitle", "The subtitle"],
      ["Second ", "Other "],
      ["Below", "Under"],
      ["Some text", "More text"],
      ["a point", "the point"],
      ["Second", "Latter"],
      ["Command body.", "Command text."],
      ["Untitled body.", "Plain body."],
    );
  });

  it("keeps CRLF line ends", () => {
    const source = crlf(frames);
    fidelity(source, ["Why slides", "Why decks"], ["Body of two.", "Body two."]);
  });

  it("keeps overlay specifications on items", () => {
    const edited = save(frames, retype("First", "Initial"));
    expect(edited).toContain("\\item<1-> Initial\n  \\item<2-| alert@2> Second");
  });

  it("takes the aspect ratio and top alignment from the class options", () => {
    const wide = deck("\\begin{frame}{A}\nB\n\\end{frame}", "", "[aspectratio=169,t]");
    expect(slides(wide)[0]!.attrs?.layout).toMatchObject({ aspect: "16 / 9", align: "t" });
    expect(slides(frames)[0]!.attrs?.layout).toMatchObject({ aspect: "4 / 3", align: "c" });
  });

  it("locks one unsupported thing inside a frame, not the frame", () => {
    const source = deck(
      "\\begin{frame}{Mixed}\nGood text.\n\n\\unknowncommand{x}\n\nMore text.\n\\end{frame}\n\n\\begin{frame}{Next}\nFine.\n\\end{frame}",
    );
    expect(raws(source)).toEqual(["\\unknowncommand{x}"]);
    expect(slides(source)).toHaveLength(2);
    expect(save(source, retype("More text.", "Other text."))).toBe(
      source.replace("More text.", "Other text."),
    );
  });

  it("leaves a frame it cannot read as today, without affecting the next", () => {
    const source = deck(
      "\\begin{frame}{Broken\n\\end{frame}\n\n\\begin{frame}{Next}\nFine.\n\\end{frame}",
    );
    expect(slides(source)).toHaveLength(1);
  });

  it("refuses an edit that would delete a locked piece", () => {
    const source = deck("\\begin{frame}{T}\nFirst.\n\n\\pause\n\nSecond.\n\\end{frame}");
    expect(raws(source)).toEqual([]);
    const removed = save(source, (content) => {
      const slide = walk(content).find((node) => node.attrs?.layout?.kind === "slide")!;
      slide.content = slide.content!.filter((node) => node.attrs?.kind !== "beamer");
    });
    expect(removed).toBeNull();
    fidelity(source, ["First.", "Before."], ["Second.", "After."]);
  });

  it("refuses a second paragraph in a title", () => {
    const refused = save(frames, (content) => {
      const title = walk(content).find((node) => node.attrs?.layout?.kind === "slideTitle")!;
      title.content!.push({ type: "paragraph", content: [{ type: "text", text: "x" }] });
    });
    expect(refused).toBeNull();
  });
});

describe("overlays", () => {
  it("numbers the runs of equal wrappers only in the blocks a change touched", () => {
    const only = { type: "latexBeamer", attrs: { prefix: "\\only<2>{", suffix: "}" } };
    const box = { type: "latexBackground", attrs: { command: "colorbox", color: "yellow" } };
    // Two equal wrappers with plain text between them, both read as the first run.
    const block = (mark: NonNullable<JSONContent["marks"]>): JSONContent => ({
      type: "paragraph",
      content: [
        { type: "text", text: "a", marks: mark },
        { type: "text", text: " " },
        { type: "text", text: "b", marks: mark },
      ],
    });
    for (const mark of [only, box]) {
      const kept = block([mark]);
      const before: JSONContent = { type: "doc", content: [kept, block([mark])] };
      const after: JSONContent = { type: "doc", content: [kept, block([mark])] };
      const runs = latexWrapperRuns(after, before);
      expect(runs.content?.[0]).toBe(kept);
      expect(runs.content?.[1]?.content?.map((child) => child.marks?.[0]?.attrs?.run)).toEqual([
        undefined,
        undefined,
        1,
      ]);
    }
  });

  const source = deck(
    [
      "\\begin{frame}{Steps}",
      "  First \\pause second \\onslide<3-> third.",
      "",
      "  \\only<2>{Only two} and \\uncover<3->{later} and \\alert<4>{loud} text.",
      "",
      "  \\alt<2>{one}{other} stays. \\textbf<2>{bold} too.",
      "\\end{frame}",
    ].join("\n"),
  );

  it("shows overlay content and keeps every command byte for byte", () => {
    fidelity(
      source,
      ["First", "Initial"],
      ["second", "next"],
      ["Only two", "Just two"],
      ["later", "after"],
      ["loud", "noisy"],
      ["stays", "remains"],
      ["bold", "strong"],
    );
    const text = walk(project(source).content)
      .filter((node) => node.type === "text")
      .map((node) => node.text)
      .join("");
    expect(text).toContain("Only two");
    expect(text).toContain("later");
  });

  it("refuses removing a pause from a paragraph", () => {
    const removed = save(source, (content) => {
      const paragraph = walk(content).find((node) =>
        node.content?.some((child) => child.attrs?.argument === "pause"),
      )!;
      paragraph.content = paragraph.content!.filter((child) => child.attrs?.argument !== "pause");
    });
    expect(removed).toBeNull();
  });
});

describe("blocks, columns and notes", () => {
  const source = deck(
    [
      "\\begin{frame}{Layout}",
      "  \\begin{columns}[T]",
      "  \\column{0.45\\textwidth}",
      "    Left text.",
      "  \\column{.5\\textwidth}",
      "    \\begin{block}{Result}",
      "      Block body.",
      "    \\end{block}",
      "    \\begin{alertblock}<2->{Warning}",
      "      Careful.",
      "    \\end{alertblock}",
      "  \\end{columns}",
      "  \\begin{columns}",
      "    \\begin{column}{0.3\\textwidth}",
      "      Env column.",
      "    \\end{column}",
      "    \\separator",
      "    \\begin{column}{\\colwidth}",
      "      Second env column.",
      "    \\end{column}",
      "  \\end{columns}",
      "  \\note{Say the \\emph{important} part.}",
      "\\end{frame}",
      "\\note[item]{Outside note.}",
    ].join("\n"),
    "\\newcommand{\\separator}{\\begin{column}{1em}\\end{column}}\n",
  );

  it("opens columns, blocks and notes with editable content", () => {
    expect(raws(source)).toEqual([]);
    const kinds = walk(project(source).content)
      .map((node) => node.attrs?.layout?.kind)
      .filter(Boolean);
    expect(kinds).toEqual([
      "slide",
      "slideTitle",
      "slideColumns",
      "slideColumn",
      "slideColumn",
      "slideBlock",
      "slideTitle",
      "slideBlock",
      "slideTitle",
      "slideColumns",
      "slideColumn",
      "slideColumn",
      "slideNote",
      "slideNote",
    ]);
    const widths = walk(project(source).content)
      .filter((node) => node.attrs?.layout?.kind === "slideColumn")
      .map((node) => node.attrs?.layout?.width);
    expect(widths).toEqual(["45%", "50%", "30%", null]);
  });

  it("edits each region narrowly", () => {
    fidelity(
      source,
      ["Left text.", "Left words."],
      ["Result", "Outcome"],
      ["Block body.", "Block text."],
      ["Warning", "Caution"],
      ["Env column.", "First column."],
      ["Second env", "Other env"],
      ["important", "key"],
      ["Outside note.", "Outer note."],
    );
  });
});

describe("title page and contents", () => {
  it("renders the title page locked and contents from sections", () => {
    const source = deck(
      "\\begin{frame}[plain]\n  \\titlepage\n  \\addtocounter{framenumber}{-1}\n\\end{frame}\n\n\\begin{frame}{Outline}\n  \\tableofcontents[currentsection]\n\\end{frame}",
      "\\usetheme{Madrid}\n\\institute{Uni}\n",
    );
    expect(raws(source)).toEqual([]);
    const pieces = walk(project(source).content).filter((node) => node.attrs?.kind === "beamer");
    expect(pieces.map((node) => node.attrs?.sourceMeta?.role)).toEqual(["titlepage", "contents"]);
    expect(pieces[0]!.attrs?.sourceMeta).toMatchObject({
      title: "Talk",
      author: "Ada",
      institute: "Uni",
    });
    expect(save(source, () => {})).toBe(source);
  });
});

describe("frame variants", () => {
  it("opens a plain wrapper defined in the preamble", () => {
    const source = deck(
      "\\begin{myframe}{Wrapped title}\nWrapped body.\n\\end{myframe}",
      "\\newenvironment{myframe}[1]{\\begin{frame}[fragile]{#1}}{\\end{frame}}\n",
    );
    expect(slides(source)).toHaveLength(1);
    fidelity(source, ["Wrapped title", "Wrapper title"], ["Wrapped body.", "Wrapper body."]);
  });

  it("does not treat a wrapper with other code as a frame", () => {
    const wrappers = latexFrameWrappers(
      "\\newenvironment{numberedframe}[2][]{\\refstepcounter{x}\\begin{frame}{#2}}{\\end{frame}}",
    );
    expect(wrappers.size).toBe(0);
    const setup = latexBeamerSetup("\\documentclass{beamer}");
    expect(isLatexFrameEnvironment("frame", setup)).toBe(true);
    expect(isLatexFrameEnvironment("numberedframe", setup)).toBe(false);
  });
});

describe("set-up commands, comments and code", () => {
  it("keeps set-up commands as pieces without locking the deck", () => {
    const source = deck(
      [
        "\\mode<presentation>{\\usetheme{Madrid}}",
        "\\setbeamertemplate{navigation symbols}{}",
        "",
        "\\begin{frame}{Spaced}",
        "First line.",
        "",
        "\\vspace{-1em}",
        "",
        "Second line.",
        "\\end{frame}",
      ].join("\n"),
      "\\usetheme{metropolis}\n",
    );
    const pieces = walk(project(source).content)
      .filter((node) => ["beamer", "switch"].includes(node.attrs?.kind))
      .map((node) => [node.attrs?.sourceMeta?.role ?? node.attrs?.kind, node.attrs?.raw]);
    // Spacing inside a frame is a protected switch, as in any other document.
    expect(pieces).toEqual([
      [
        "setup",
        "\\mode<presentation>{\\usetheme{Madrid}}\n\\setbeamertemplate{navigation symbols}{}",
      ],
      ["switch", "\\vspace{-1em}"],
    ]);
    fidelity(source, ["First line.", "Top line."], ["Second line.", "Last line."]);
  });

  it("keeps comments inside frames and titles", () => {
    const source = deck(
      [
        "\\begin{frame}{Commented} % about this frame",
        "% a whole comment line",
        "Visible text. % trailing",
        "\\end{frame}",
      ].join("\n"),
    );
    expect(slides(source)).toHaveLength(1);
    fidelity(source, ["Visible text.", "Shown text."]);
  });

  it("opens a fragile frame with verbatim code", () => {
    const source = deck(
      "\\begin{frame}[fragile]{Code}\n\\begin{verbatim}\nx = {1}\n\\end{verbatim}\nAfter code.\n\\end{frame}",
    );
    expect(slides(source)).toHaveLength(1);
    fidelity(source, ["After code.", "Below code."]);
  });

  it("keeps CRLF in set-up pieces and overlay environments", () => {
    const source = crlf(
      deck(
        "\\begin{frame}{Swap}\n\\begin{overprint}\n\\onslide<1>\nFirst view.\n\\onslide<2>\nSecond view.\n\\end{overprint}\n\\end{frame}",
      ),
    );
    expect(
      walk(project(source).content).some((node) => node.attrs?.layout?.kind === "slideOverlay"),
    ).toBe(true);
    fidelity(source, ["First view.", "One view."], ["Second view.", "Two view."]);
  });
});

describe("posters", () => {
  it("opens a beamerposter page as one tall slide with columns and blocks", () => {
    const source = [
      "\\documentclass[final]{beamer}",
      "\\usepackage[size=a1,orientation=portrait,scale=1.2]{beamerposter}",
      "\\usetheme{gemini}",
      "\\title{Poster}",
      "\\begin{document}",
      "\\begin{frame}[t]",
      "\\begin{columns}[t]",
      "\\separatorcolumn",
      "\\begin{column}{0.45\\textwidth}",
      "\\begin{block}{Method}",
      "We measure.",
      "\\end{block}",
      "\\end{column}",
      "\\separatorcolumn",
      "\\begin{column}{0.45\\textwidth}",
      "\\begin{alertblock}{Result}",
      "It works.",
      "\\end{alertblock}",
      "\\end{column}",
      "\\separatorcolumn",
      "\\end{columns}",
      "\\end{frame}",
      "\\end{document}",
      "",
    ].join("\n");
    const [slide] = slides(source);
    expect(slide!.attrs?.layout).toMatchObject({ poster: true, align: "t" });
    expect(slide!.attrs?.layout.aspect).toBe("1 / 1.414");
    fidelity(source, ["We measure.", "We count."], ["Result", "Outcome"]);
  });
});

describe("statements in a deck", () => {
  const statement = (environment: string) => {
    const article = `\\documentclass{article}\n\\newtheorem{${environment}}{X}\n\\begin{document}\n\\begin{${environment}}\nNew claim.\n\\end{${environment}}\n\\end{document}\n`;
    const node = project(article).content.content!.find(
      (item) => item.attrs?.environment === environment,
    )!;
    return { ...node, attrs: { ...node.attrs, sourceId: null } };
  };
  const insert = (source: string, environment: string) =>
    save(source, (content) => {
      const slide = walk(content).find((node) => node.attrs?.layout?.kind === "slide")!;
      slide.content!.push(statement(environment));
    });

  it("uses Beamer's own theorem environments without declaring them again", () => {
    const source = deck("\\begin{frame}{Claims}\nIntro.\n\\end{frame}");
    const changed = insert(source, "theorem");
    expect(changed).toContain("\\begin{theorem}\nNew claim.\n\\end{theorem}");
    expect(changed).not.toContain("\\newtheorem");
  });

  it("declares them when the class turns its theorems off", () => {
    const source = deck("Intro.", "", "[notheorems]");
    const changed = save(source, (content) => {
      content.content!.push(statement("theorem"));
    });
    expect(changed).toContain("\\newtheorem{theorem}{Theorem}");
  });
});

const marks = (source: string) =>
  walk(project(source).content).flatMap((node) =>
    node.type === "text" ? (node.marks ?? []).map((mark) => mark.type) : [],
  );
const atoms = (source: string) =>
  walk(project(source).content)
    .filter((node) => node.attrs?.name === "beamer-overlay")
    .map((node) => String(node.attrs?.raw));

describe("only in a deck", () => {
  it("leaves another class and its own macros to the article readers", () => {
    const source = [
      "\\documentclass{article}",
      "\\let\\frame\\relax",
      "\\newenvironment{frame}{\\itshape}{}",
      "\\newcommand{\\alert}[1]{Red: #1}",
      "\\newcommand{\\pause}{Break!}",
      "\\begin{document}",
      "\\begin{frame}{Foo}Bar\\end{frame}",
      "",
      "\\begin{itemize}",
      "\\item <5> text",
      "\\end{itemize}",
      "",
      "A \\alert{x} \\pause B",
      "\\end{document}",
      "",
    ].join("\n");
    expect(slides(source)).toEqual([]);
    expect(marks(source)).not.toContain("latexBeamer");
    expect(atoms(source)).toEqual([]);
    // The article's own \\alert and \\pause are exact source pieces in an editable paragraph.
    expect(raws(source)).toEqual(["\\begin{frame}{Foo}Bar\\end{frame}"]);
    const item = walk(project(source).content).find((node) => node.text?.includes("text"));
    expect(item?.text).toBe("<5> text");
    expect(save(source, () => {})).toBe(source);
  });

  it("does not read a Beamer command the deck defines again", () => {
    const source = deck(
      "\\begin{frame}{T}\nA \\alert{x} \\pause B \\only<2>{C}\n\\end{frame}",
      "\\renewcommand{\\pause}{Break!}\n\\renewcommand\\alert[1]{Red: #1}\n",
    );
    expect(slides(source)).toHaveLength(1);
    expect(atoms(source)).toEqual([]);
    // The redefined commands are exact source pieces; \\only is still Beamer's.
    expect(raws(source)).toEqual([]);
    const environment = deck(
      "\\begin{block}{T}\nBody\n\\end{block}",
      "\\renewenvironment{block}[1]{\\textbf{#1}}{}\n",
    );
    expect(
      walk(project(environment).content).some((node) => node.attrs?.layout?.kind === "slideBlock"),
    ).toBe(false);
  });
});

/** Each slide's titles as `role:text`, with `locked:` for a title Visual cannot edit. */
const titlesOf = (source: string) =>
  slides(source).map((slide) =>
    (slide.content ?? [])
      .filter((child) => child.attrs?.layout?.kind === "slideTitle")
      .map((title) => {
        const [inner] = title.content ?? [];
        const text =
          inner?.type === "paragraph"
            ? (inner.content ?? []).map((node) => node.text ?? "").join("")
            : `locked:${inner?.attrs?.raw}`;
        return `${title.attrs?.layout?.role}:${text}`;
      }),
  );
const bodyText = (source: string) =>
  slides(source).map((slide) =>
    (slide.content ?? [])
      .filter((child) => child.attrs?.layout?.kind !== "slideTitle")
      .flatMap(walk)
      .map((node) => node.text ?? "")
      .join(""),
  );

describe("frame headers", () => {
  it("shows the title a later \\frametitle prints and edits it there", () => {
    const source = deck("\\begin{frame}{Old}\\frametitle{New}Body\\end{frame}");
    expect(titlesOf(source)).toEqual([["title:New"]]);
    fidelity(source, ["New", "Newer"], ["Body", "Text"]);
    const both = deck("\\begin{frame}{Title}\\framesubtitle{Subtitle}Body\\end{frame}");
    expect(titlesOf(both)).toEqual([["title:Title", "subtitle:Subtitle"]]);
    fidelity(both, ["Subtitle", "Lower"], ["Body", "Text"], ["Title", "Head"]);
    const twice = deck(
      "\\begin{frame}\n\\frametitle{First}\n\\frametitle{Second}\nBody\n\\end{frame}",
    );
    expect(titlesOf(twice)).toEqual([["title:Second"]]);
  });

  it("shows no title when the body or an overlay replaces it", () => {
    const later = deck("\\begin{frame}{Old}Body\\frametitle{New}\\end{frame}");
    expect(titlesOf(later)).toEqual([[]]);
    expect(raws(later)).toEqual(["Body\\frametitle{New}"]);
    expect(save(later, () => {})).toBe(later);
    const piece = deck("\\begin{frame}{Old}\nBody\n\n\\frametitle{New}\n\\end{frame}");
    expect(titlesOf(piece)).toEqual([[]]);
    fidelity(piece, ["Body", "Text"]);
    const overlay = deck("\\begin{frame}{Old}\\frametitle<2>{New}Body\\end{frame}");
    expect(titlesOf(overlay)).toEqual([[]]);
    expect(save(overlay, retype("Body", "Text"))).toBe(overlay.replace("Body", "Text"));
  });

  it("reads options only before the titles", () => {
    const source = deck("\\begin{frame}{Title}{Sub}[Hello] Body\\end{frame}");
    expect(titlesOf(source)).toEqual([["title:Title", "subtitle:Sub"]]);
    expect(bodyText(source)).toEqual(["[Hello] Body"]);
    fidelity(source, ["Hello", "Hi"]);
    const ordered = deck("\\begin{frame}<2->[<+->][t]{T}\nBody\n\\end{frame}");
    expect(slides(ordered)[0]!.attrs?.layout?.align).toBe("t");
    expect(titlesOf(ordered)).toEqual([["title:T"]]);
  });

  it("reads the titles of \\frame{…} as separate fields", () => {
    const source = deck("\\frame{{Title}{Sub}Body}");
    expect(titlesOf(source)).toEqual([["title:Title", "subtitle:Sub"]]);
    expect(save(source, retype("Title", "Changed"))).toBe(
      source.replace("{{Title}{Sub}Body}", "{{Changed}{Sub}Body}"),
    );
    fidelity(source, ["Sub", "Lower"], ["Body", "Text"]);
  });
});

describe("frame wrappers", () => {
  it("leaves a wrapper defined again to TeX", () => {
    const source = deck(
      "\\begin{frame}{Outer}\n\\begin{foo}{Title}Text\\end{foo}\n\\end{frame}",
      "\\newenvironment{foo}[1]{\\begin{frame}[environment=foo,t]{#1}}{\\end{frame}}\n\\renewenvironment{foo}[1]{\\textbf{#1}}{}\n",
    );
    expect(slides(source)).toHaveLength(1);
    expect(latexFrameWrappers(source).has("foo")).toBe(false);
    expect(save(source, () => {})).toBe(source);
  });

  it("accepts only a wrapper defined at the top level, the last definition winning", () => {
    expect(
      latexFrameWrappers(
        "\\newcommand{\\setup}{\\newenvironment{foo}{\\begin{frame}}{\\end{frame}}}",
      ).has("foo"),
    ).toBe(false);
    expect(
      latexFrameWrappers(
        "\\newenvironment{foo}{\\textbf{x}}{}\n\\renewenvironment{foo}{\\begin{frame}}{\\end{frame}}",
      ).has("foo"),
    ).toBe(true);
    expect(
      latexFrameWrappers(
        "\\newenvironment{foo}{\\begin{frame}}{\\end{frame}}\n\\let\\endfoo\\relax",
      ).has("foo"),
    ).toBe(false);
  });

  it("keeps a wrapper's options and default title and reads the titles it leaves out", () => {
    const untitled = deck(
      "\\begin{foo}{Title}Text\\end{foo}",
      "\\newenvironment{foo}{\\begin{frame}[environment=foo]}{\\end{frame}}\n",
    );
    expect(titlesOf(untitled)).toEqual([["title:Title"]]);
    expect(bodyText(untitled)).toEqual(["Text"]);
    fidelity(untitled, ["Title", "Head"], ["Text", "Body"]);
    const fallback = deck(
      "\\begin{barframe}Body\\end{barframe}",
      "\\newenvironment{barframe}[1][Default]{\\begin{frame}[environment=barframe]{#1}}{\\end{frame}}\n",
    );
    expect(titlesOf(fallback)).toEqual([["title:locked:Default"]]);
    fidelity(fallback, ["Body", "Text"]);
    const aligned = deck(
      "\\begin{bazframe}{Title}Text\\end{bazframe}",
      "\\newenvironment{bazframe}[1]{\\begin{frame}[environment=bazframe,t]{#1}}{\\end{frame}}\n",
    );
    expect(slides(aligned)[0]!.attrs?.layout?.align).toBe("t");
    fidelity(aligned, ["Title", "Head"], ["Text", "Body"]);
  });

  it("applies the specification a wrapper's definition gives its frame", () => {
    const hidden = deck(
      "\\begin{myframe}\nHidden\n\\end{myframe}",
      "\\newenvironment{myframe}{\\begin{frame}<article>[environment=myframe]}{\\end{frame}}\n",
    );
    expect(slides(hidden)).toEqual([]);
    expect(pieces(hidden)).toEqual(["\\begin{myframe}\nHidden\n\\end{myframe}"]);
    const later = deck(
      "\\begin{myframe}\nLater\n\\end{myframe}\n\n\\begin{frame}Other\\end{frame}",
      "\\newenvironment{myframe}{\\begin{frame}<2->[environment=myframe]}{\\end{frame}}\n",
    );
    expect(
      save(later, (content) => {
        content.content = content.content!.slice(1);
      }),
    ).toBeNull();
    fidelity(later, ["Later", "Soon"], ["Other", "Else"]);
  });
});

const pieces = (source: string) =>
  walk(project(source).content)
    .filter((node) => node.attrs?.kind === "beamer")
    .map((node) => String(node.attrs?.raw));

describe("modes", () => {
  it("locks a frame the presentation does not print", () => {
    const source = deck(
      "\\begin{frame}<article>{Hidden}Hidden body\\end{frame}\n\\begin{frame}Shown\\end{frame}",
    );
    expect(slides(source)).toHaveLength(1);
    expect(pieces(source)).toEqual(["\\begin{frame}<article>{Hidden}Hidden body\\end{frame}"]);
    fidelity(source, ["Shown", "Seen"]);
    const removed = save(source, (content) => {
      content.content = content.content!.filter((node) => node.attrs?.kind !== "beamer");
    });
    expect(removed).toBeNull();
  });

  it("locks what a switch to another mode skips, up to a \\mode* line", () => {
    // Beamer skips lines after \mode<article>; \mode<all> does not bring the frames back.
    const skipped = deck(
      "\\begin{frame}{Before}Kept\\end{frame}\n\\mode<article>\n\\begin{frame}{No}Body\\end{frame}\n\\mode<all>\n\\begin{frame}{Gone}C\\end{frame}",
    );
    expect(titlesOf(skipped)).toEqual([["title:Before"]]);
    expect(pieces(skipped)).toEqual([
      "\\mode<article>\n\\begin{frame}{No}Body\\end{frame}\n\\mode<all>\n\\begin{frame}{Gone}C\\end{frame}",
    ]);
    fidelity(skipped, ["Kept", "Held"]);
    const resumed = deck(
      "\\mode<article>\n\\begin{frame}{No}Body\\end{frame}\n\nText.\n\\mode*\n\\begin{frame}{Yes}Shown\\end{frame}",
    );
    expect(titlesOf(resumed)).toEqual([["title:Yes"]]);
    expect(pieces(resumed)).toEqual([
      "\\mode<article>\n\\begin{frame}{No}Body\\end{frame}\n\nText.",
      "\\mode*",
    ]);
    fidelity(resumed, ["Shown", "Seen"]);
  });

  it("shows what the deck's mode prints and locks what it may not", () => {
    const shown = deck(
      [
        "\\begin{frame}<presentation>{P}A\\end{frame}",
        "\\begin{frame}<beamer|handout>{B}B\\end{frame}",
        "\\begin{frame}<handout:0>{H}C\\end{frame}",
        "\\begin{frame}<2->{T}D\\end{frame}",
        "\\mode<presentation>",
        "\\begin{frame}{M}E\\end{frame}",
      ].join("\n"),
    );
    expect(titlesOf(shown)).toEqual([
      ["title:P"],
      ["title:B"],
      ["title:H"],
      ["title:T"],
      ["title:M"],
    ]);
    const handout = deck("\\begin{frame}<beamer>{B}A\\end{frame}", "", "[handout]");
    expect(slides(handout)).toEqual([]);
    const mixed = deck("\\begin{frame}<article|beamer:0>{X}A\\end{frame}");
    expect(slides(mixed)).toEqual([]);
    const block = deck(
      "\\begin{frame}{F}\n\\begin{block}<article>{Hi}One\\end{block}\n\nTwo\n\\end{frame}",
    );
    expect(pieces(block)).toEqual(["\\begin{block}<article>{Hi}One\\end{block}"]);
    fidelity(block, ["Two", "Three"]);
    // A block reads its specification after the title too.
    const trailing = deck(
      "\\begin{frame}{F}\n\\begin{block}{Hi}<article>One\\end{block}\n\\end{frame}",
    );
    expect(pieces(trailing)).toEqual(["\\begin{block}{Hi}<article>One\\end{block}"]);
  });
});

describe("column rows", () => {
  it("does not end a column at code that spells its end", () => {
    const source = deck(
      [
        "\\begin{frame}[fragile]{Test}",
        "\\begin{columns}",
        "\\begin{column}{.5\\textwidth}",
        "\\begin{verbatim}",
        "\\end{column}",
        "\\end{verbatim}",
        "After",
        "\\end{column}",
        "\\begin{column}{.5\\textwidth}Second\\end{column}",
        "\\end{columns}",
        "\\end{frame}",
      ].join("\n"),
    );
    const columns = walk(project(source).content).filter(
      (node) => node.attrs?.layout?.kind === "slideColumn",
    );
    expect(columns).toHaveLength(2);
    expect(walk(columns[0]!).some((node) => node.text === "After")).toBe(true);
    expect(pieces(source)).toEqual([]);
    fidelity(source, ["After", "Below"], ["Second", "Other"]);
  });

  it("does not start a column at code that spells \\column", () => {
    const source = deck(
      "\\begin{frame}[fragile]\n\\begin{columns}\n\\column{.5\\textwidth}\n\\begin{verbatim}\n\\column{x}\n\\end{verbatim}\nTail\n\\column{.5\\textwidth}\nRight\n\\end{columns}\n\\end{frame}",
    );
    expect(
      walk(project(source).content).filter((node) => node.attrs?.layout?.kind === "slideColumn"),
    ).toHaveLength(2);
    fidelity(source, ["Tail", "End"], ["Right", "Left"]);
  });

  it("locks a column the deck's mode does not print", () => {
    for (const hidden of [
      "\\column<article>{.5\\textwidth}Hidden",
      "\\begin{column}<article>{.5\\textwidth}Hidden\\end{column}",
    ]) {
      const alone = deck(`\\begin{frame}\n\\begin{columns}${hidden}\\end{columns}\n\\end{frame}`);
      expect(texts(alone), hidden).not.toContain("Hidden");
      expect(raws(alone), hidden).toEqual([]);
      expect(save(alone, () => {})).toBe(alone);
      const row = deck(
        `\\begin{frame}\n\\begin{columns}\n${hidden}\n\\column{.5\\textwidth}Shown\n\\end{columns}\n\\end{frame}`,
      );
      expect(texts(row), hidden).toBe("Shown");
      fidelity(row, ["Shown", "Seen"]);
    }
  });

  // Re-check BD13: TeX skips a comment line before the options or a column's width.
  it("reads columns options and a width after a comment line", () => {
    for (const body of [
      "\\begin{columns}\n% hi\n[t]\n\\column{.5\\textwidth}Left\n\\column{.5\\textwidth}Right\n\\end{columns}",
      "\\begin{columns}[t]\n\\column\n% w\n{.5\\textwidth}Left\n\\column{.5\\textwidth}Right\n\\end{columns}",
    ]) {
      const source = deck(`\\begin{frame}\n${body}\n\\end{frame}`);
      expect(pieces(source), body).toEqual([]);
      expect(texts(source), body).toBe("Left|Right");
      fidelity(source, ["Left", "West"]);
    }
  });

  it("keeps a row it cannot read to its end as source", () => {
    const row =
      "\\begin{columns}" +
      Array.from({ length: 65 }, (_, index) => `\\column{.01\\linewidth}X${index}`).join("") +
      "\\end{columns}";
    const source = deck(`\\begin{frame}\n${row}\n\\end{frame}`);
    expect(
      walk(project(source).content).some((node) => node.attrs?.layout?.kind === "slideColumns"),
    ).toBe(false);
    expect(raws(source).join("")).toContain("X64");
    expect(save(source, () => {})).toBe(source);
  });
});

const texts = (source: string) =>
  walk(project(source).content)
    .filter((node) => node.type === "text")
    .map((node) => node.text)
    .join("|");

describe("overlay syntax Beamer reads", () => {
  const inFrame = (body: string) => deck(`\\begin{frame}\n${body}\n\\end{frame}`);

  it("keeps a specification after the argument, a modifier and a count on the next line", () => {
    for (const [body, text] of [
      ["A \\only{Later}<2> end", "Later"],
      ["A \\alert{B}<2> now", "B"],
      ["A \\structure{S}<2> now", "S"],
      ["A \\emph{E}<2> now", "E"],
    ] as const) {
      const source = inFrame(body);
      expect(texts(source)).not.toContain("2");
      expect(marks(source)).toContain("latexBeamer");
      fidelity(source, [text, `${text}x`], [body.slice(-3), "tail"]);
    }
    for (const [body, atom] of [
      ["A \\onslide+<2-> B", "\\onslide+<2->"],
      ["A \\pause\n[2] B", "\\pause\n[2]"],
      ["A \\alt{X}{Y}<2> B", "\\alt{X}{Y}<2>"],
    ] as const) {
      const source = inFrame(body);
      expect(atoms(source)).toEqual([atom]);
      expect(texts(source)).not.toContain("2");
      fidelity(source, ["A ", "C "]);
    }
    expect(atoms(crlf(inFrame("A \\pause\n[2] B")))).toEqual(["\\pause\r\n[2]"]);
  });

  it("reads the specification after a line end and wrappers with a modifier", () => {
    const next = inFrame("A \\only\n<2>{N} e");
    expect(texts(next)).toBe("A |N| e");
    fidelity(next, ["N", "M"]);
    const starred = inFrame("A \\onslide*<2->{Z} e");
    expect(texts(starred)).toBe("A |Z| e");
    fidelity(starred, ["Z", "Y"]);
  });

  it("reads a modifier and a specification past a comment, as TeX does", () => {
    const atom = inFrame("A \\onslide%\n+<2-> B");
    expect(atoms(atom)).toEqual(["\\onslide%\n+<2->"]);
    expect(texts(atom)).not.toContain("2");
    fidelity(atom, [" B", " C"]);
    const wrapper = inFrame("A \\onslide%\n*<2->{Z} e");
    expect(texts(wrapper)).toBe("A |Z| e");
    const block = inFrame("\\begin{block}{T}%\n<2->X\\end{block}\n\nY");
    expect(texts(block)).not.toContain("2");
    expect(editSlide(block, ([, last]) => [last!])).toBeNull();
    fidelity(block, ["X", "W"]);
    const list = inFrame("\\begin{itemize}\n\\item%\n<2-> First\n\\item<3> Last\n\\end{itemize}");
    expect(texts(list)).not.toContain("2");
    expect(
      editSlide(list, (nodes) => {
        const items = nodes.flatMap(walk).find((node) => node.type === "bulletList")!;
        items.content = items.content!.slice(1);
      }),
    ).toBeNull();
    fidelity(list, ["First", "Initial"]);
  });

  it("leaves text a wrapper does not read as text", () => {
    // Tectonic prints this `<2>` after \uncover, \visible and \textbf.
    const source = inFrame("A \\uncover{U}<2> e \\textbf{T}<3> f");
    expect(texts(source)).toContain("<2> e ");
    expect(texts(source)).toContain("<3> f");
    fidelity(source, ["U", "V"]);
  });

  it("locks a wrapper the deck's mode does not print", () => {
    const source = inFrame("A \\only<article>{Hidden} B \\emph{Gone}<article> C");
    expect(texts(source)).not.toContain("Hidden");
    expect(texts(source)).not.toContain("Gone");
    expect(atoms(source)).toEqual(["\\only<article>{Hidden}", "\\emph{Gone}<article>"]);
    fidelity(source, [" B ", " D "]);
  });
});

/** Saves a change to the first slide's content array. */
const editSlide = (source: string, change: (nodes: JSONContent[]) => JSONContent[] | void) =>
  save(source, (content) => {
    const slide = walk(content).find((node) => node.attrs?.layout?.kind === "slide")!;
    slide.content = change(slide.content!) ?? slide.content!;
  });
const firstParagraph = (nodes: JSONContent[]) =>
  nodes.flatMap(walk).find((node) => node.type === "paragraph")!;
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

describe("locked overlays survive every edit", () => {
  const inFrame = (body: string) => deck(`\\begin{frame}\n${body}\n\\end{frame}`);

  it("refuses typing, clearing or splitting that drops or copies a wrapper", () => {
    const typed = inFrame("Before   \\only<2>{AB}  after.");
    expect(
      editSlide(typed, (nodes) => {
        firstParagraph(nodes).content = [text("X after.")];
      }),
    ).toBeNull();
    for (const wrapper of ["\\only<2>{", "\\uncover<3>{", "\\visible<4>{", "\\onslide<4>{"]) {
      const source = inFrame(`A ${wrapper}B} tail`);
      expect(
        editSlide(source, (nodes) => {
          firstParagraph(nodes).content = [text("A B tail")];
        }),
      ).toBeNull();
    }
    const split = inFrame("A \\only<2>{XYZ} tail");
    expect(
      editSlide(split, (nodes) => {
        const [paragraph] = nodes;
        const [before, marked, after] = paragraph!.content!;
        return [
          { type: "paragraph", content: [before!, { ...marked!, text: "X" }] },
          { type: "paragraph", content: [{ ...marked!, text: "YZ" }, after!] },
        ];
      }),
    ).toBeNull();
    const pasted = inFrame("A \\only<2>{B} tail");
    expect(
      editSlide(pasted, (nodes) => {
        const paragraph = firstParagraph(nodes);
        paragraph.content = [...paragraph.content!, text(" "), { ...paragraph.content![1]! }];
      }),
    ).toBeNull();
    fidelity(split, ["XYZ", "XY"], [" tail", " end"]);
  });

  it("formats next to a wrapper without rewriting the paragraph", () => {
    const source = inFrame("Before   \\only<2>{AB}  after.");
    const bold = editSlide(source, (nodes) => {
      const paragraph = firstParagraph(nodes);
      paragraph.content = paragraph.content!.map((node, index) =>
        index < 2 ? { ...node, marks: [...(node.marks ?? []), { type: "bold" }] } : node,
      );
    });
    // Across the wrapper the selection's own commands are replaced; `}  after` stays.
    expect(bold).toBe(
      source.replace("Before   \\only<2>{AB}", "\\textbf{Before }\\only<2>{\\textbf{AB}}"),
    );
    const inside = editSlide(source, (nodes) => {
      const paragraph = firstParagraph(nodes);
      paragraph.content = paragraph.content!.map((node, index) =>
        index === 1 ? { ...node, marks: [...(node.marks ?? []), { type: "bold" }] } : node,
      );
    });
    expect(inside).toBe(source.replace("{AB}", "{\\textbf{AB}}"));
    const commented = inFrame("Before   \\only<2>{AB} % hello\n C  after.");
    expect(
      editSlide(commented, (nodes) => {
        firstParagraph(nodes).content = [text("X C after.")];
      }),
    ).toBeNull();
  });

  it("refuses moving or copying an overlay command, piece or locked container", () => {
    const atoms = inFrame("A \\pause B \\onslide<3> C \\alt<2>{H}{Y} D");
    expect(
      editSlide(atoms, (nodes) => {
        const content = firstParagraph(nodes).content!;
        [content[1], content[3]] = [content[3]!, content[1]!];
      }),
    ).toBeNull();
    const copied = inFrame("A \\pause B \\onslide<2> C");
    expect(
      editSlide(copied, (nodes) => {
        const content = firstParagraph(nodes).content!;
        content.splice(1, 0, { ...content[1]! });
      }),
    ).toBeNull();
    for (const middle of [
      "\\titlepage",
      "\\setbeamertemplate{navigation symbols}{}",
      "\\pause",
      "\\begin{overprint}One\\end{overprint}",
      "\\begin{onlyenv}<2>One\\end{onlyenv}",
      "\\begin{block}<2>{Hi}One\\end{block}",
      "\\begin{block}{Hi}<2->One\\end{block}",
      "\\note<1>{One}",
    ]) {
      const source = inFrame(`First\n\n${middle}\n\nLast`);
      expect(editSlide(source, ([first, locked, last]) => [locked!, first!, last!])).toBeNull();
      expect(editSlide(source, (nodes) => [...nodes, { ...nodes[1]! }])).toBeNull();
      expect(editSlide(source, ([first, , last]) => [first!, last!])).toBeNull();
      expect(
        editSlide(source, ([first, locked, last]) => [first!, locked!, locked!, last!]),
      ).toBeNull();
      expect(save(source, retype("Last", "Final"))).toBe(source.replace("Last", "Final"));
      expect(editSlide(source, ([, locked, last]) => [locked!, last!])).toBe(
        source.replace("First\n\n", ""),
      );
    }
    const plain = inFrame("First\n\n\\begin{block}{Hi}One\\end{block}\n\nLast");
    expect(editSlide(plain, ([first, , last]) => [first!, last!])).toBe(
      plain.replace("\\begin{block}{Hi}One\\end{block}\n\n", ""),
    );
    fidelity(inFrame("First\n\n\\begin{onlyenv}<2>One\\end{onlyenv}\n\nLast"), ["One", "Two"]);
  });

  it("keeps two equal wrappers side by side as two through an edit across both", () => {
    const source = inFrame("\\only<+->{AX}\\only<+->{YB}");
    const schema = getSchema([
      Node.create({ name: "doc", topNode: true, content: "paragraph" }),
      Node.create({ name: "paragraph", content: "text*" }),
      Node.create({ name: "text" }),
      LatexBeamerMark,
    ]);
    // The editor joins text with equal marks before the edit; `from`–`to` is XY.
    const edit = (change: (state: EditorState) => EditorState["tr"]) =>
      editSlide(source, (nodes) => {
        const paragraph = firstParagraph(nodes);
        const doc = schema.nodeFromJSON({ type: "doc", content: [paragraph] });
        paragraph.content = change(EditorState.create({ doc })).doc.firstChild!.toJSON().content;
      });
    // Each wrapper keeps the text the deletion left it; a key typed there goes between them.
    expect(edit((state) => state.tr.delete(2, 4))).toBe(
      source.replace("{AX}\\only<+->{YB}", "{A}\\only<+->{B}"),
    );
    expect(edit((state) => state.tr.insertText("W", 2, 4))).toBe(
      source.replace("{AX}\\only<+->{YB}", "{A}W\\only<+->{B}"),
    );
    expect(edit((state) => state.tr.insertText("W", 1, 2))).toBe(source.replace("AX", "WX"));
    fidelity(source, ["YB", "ZB"]);
  });

  // Text typed between two equal colour boxes side by side: the second keeps its mark, `run` too.
  it("saves typing between two equal colour boxes side by side", () => {
    for (const pair of [
      "\\colorbox{red}{AX}\\colorbox{red}{YB}",
      "\\textcolor{red}{AX}\\textcolor{red}{YB}",
    ]) {
      const source = inFrame(`A ${pair} tail`);
      expect(
        editSlide(source, (nodes) => {
          const paragraph = firstParagraph(nodes).content!;
          paragraph.splice(paragraph.findIndex((node) => node.text === "AX") + 1, 0, text("Q"));
        }),
        pair,
      ).toBe(source.replace("{AX}", "{AX}Q"));
    }
  });

  // Re-check R26: deleting across one edge of a wrapper keeps the wrapper's kept text in it.
  it("saves a deletion across one edge of a wrapper around the text it keeps", () => {
    for (const wrapper of ["\\only<2>", "\\uncover<2>", "\\alert", "\\colorbox{red}"]) {
      const source = inFrame(`Before ${wrapper}{High} after`);
      const edit = (texts: readonly string[]) =>
        editSlide(source, (nodes) => {
          const paragraph = firstParagraph(nodes);
          paragraph.content = paragraph.content!.map((node, index) => ({
            ...node,
            text: texts[index]!,
          }));
        });
      expect(edit(["Before ", "Hig", "after"]), wrapper).toBe(
        inFrame(`Before ${wrapper}{Hig}after`),
      );
      expect(edit(["Befor", "igh", " after"]), wrapper).toBe(inFrame(`Befor${wrapper}{igh} after`));
    }
  });

  // An emptied wrapper is its empty piece: it writes the empty command, and removing it
  // removes exactly that command.
  it("writes an emptied wrapper as its empty command and removes it narrowly", () => {
    for (const wrapper of ["\\only<+->", "\\alert", "\\colorbox{red}", "\\textcolor{red}"]) {
      const source = inFrame(`A ${wrapper}{W}tail`);
      const emptied = editSlide(source, (nodes) => {
        const paragraph = firstParagraph(nodes).content!;
        const at = paragraph.findIndex((node) => node.text === "W");
        paragraph.splice(
          at,
          1,
          latexEmptyWrapperNode(paragraph[at]!.marks![0]!, paragraph[at]!.marks!.slice(1)),
        );
      });
      expect(emptied, wrapper).toBe(inFrame(`A ${wrapper}{}tail`));
      expect(
        save(emptied!, () => {}),
        wrapper,
      ).toBe(emptied);
      const pieces = walk(project(emptied!).content).filter(
        (node) => node.attrs?.argument === `${wrapper}{}`,
      );
      expect(pieces, wrapper).toHaveLength(1);
      expect(
        editSlide(emptied!, (nodes) => {
          const paragraph = firstParagraph(nodes);
          paragraph.content = paragraph.content!.filter((node) => node.type === "text");
        }),
        wrapper,
      ).toBe(inFrame(`A tail`));
    }
  });

  it("refuses moving an overlay command past text in its paragraph", () => {
    for (const atom of ["\\pause", "\\onslide<2>", "\\alt<2>{X}{Y}"]) {
      const source = inFrame(`A${atom} B`);
      expect(
        editSlide(source, (nodes) => {
          const [before, command, after] = firstParagraph(nodes).content!;
          firstParagraph(nodes).content = [{ ...before!, text: "A B" }, command!];
          expect(after!.text).toBe(" B");
        }),
        atom,
      ).toBeNull();
      expect(save(source, retype(" B", " C")), atom).toBe(source.replace(" B", " C"));
    }
  });

  // Re-check BD2: a formula, reference, citation or inline code counts like text.
  it("refuses moving an overlay command past an object in its paragraph", () => {
    for (const object of ["$x$", "\\ref{a}", "\\cite{b}", "\\verb|v|"]) {
      const source = inFrame(`A\\pause${object} C`);
      expect(
        editSlide(source, (nodes) => {
          const content = firstParagraph(nodes).content!;
          const at = content.findIndex(
            (node) => node.type === "latexInlineCommand" && node.attrs?.raw === "\\pause",
          );
          expect(at, object).toBeGreaterThanOrEqual(0);
          const [command] = content.splice(at, 1);
          content.splice(at + 1, 0, command!);
        }),
        object,
      ).toBeNull();
      expect(save(source, retype(" C", " D")), object).toBe(source.replace(" C", " D"));
    }
  });

  it("refuses deleting a frame with an overlay specification", () => {
    const source = deck(
      "\\begin{frame}<2->[t]{X}Body\\end{frame}\n\n\\begin{frame}Other\\end{frame}",
    );
    expect(
      save(source, (content) => {
        content.content = content.content!.slice(1);
      }),
    ).toBeNull();
    fidelity(source, ["Body", "Text"], ["Other", "Else"]);
  });
});

describe("item specifications", () => {
  const source = deck(
    "\\begin{frame}\n\\begin{itemize}\n  \\item<1-> First\n  \\item<2-> Second\n  \\item<3-> Last\n\\end{itemize}\n\\end{frame}",
  );
  const items = (change: (list: JSONContent) => void) =>
    editSlide(source, (nodes) => {
      change(nodes.flatMap(walk).find((node) => node.type === "bulletList")!);
    });

  it("refuses joining two items or reordering them", () => {
    expect(
      items((list) => {
        const [first, second, last] = list.content!;
        const paragraph = first!.content![0]!;
        paragraph.content = [text(`First${second!.content![0]!.content![0]!.text}`)];
        list.content = [first!, last!];
      }),
    ).toBeNull();
    expect(
      items((list) => {
        list.content = list.content!.toReversed();
      }),
    ).toBeNull();
    expect(
      items((list) => {
        list.content = list.content!.slice(1);
      }),
    ).toBeNull();
  });

  it("keeps each specification with its item through edits and new items", () => {
    fidelity(source, ["Second", "Middle"], ["Last", "Final"]);
    const added = items((list) => {
      const last = list.content![2]!;
      list.content!.push({
        ...structuredClone(last),
        content: [{ type: "paragraph", content: [text("More")] }],
      });
    });
    expect(added).toBe(source.replace("  \\item<3-> Last\n", "  \\item<3-> Last\n\\item More\n"));
  });

  // Re-check BD3: Beamer reads the specification after a custom marker too.
  it("keeps a specification after a custom marker in the item opening", () => {
    const marked = deck(
      "\\begin{frame}\n\\begin{itemize}\n\\item[x]<2> First\n\\item<3> Next\n\\end{itemize}\n\\end{frame}",
    );
    const list = (content: JSONContent) =>
      walk(content).find((node) => node.type === "bulletList")!;
    expect(walk(list(project(marked).content)).some((node) => node.text?.includes("<2>"))).toBe(
      false,
    );
    fidelity(marked, ["First", "Start"]);
    expect(
      editSlide(marked, (nodes) => {
        const items = list({ type: "doc", content: nodes }).content!;
        items.reverse();
      }),
    ).toBeNull();
  });
});

describe("statements the class options leave out", () => {
  const statement = (environment: string) => {
    const article = `\\documentclass{article}\n\\usepackage{amsthm}\n\\newtheorem{${environment}}{X}\n\\begin{document}\n\\begin{${environment}}\nClaim.\n\\end{${environment}}\n\\end{document}\n`;
    const node = project(article).content.content!.find(
      (item) => item.attrs?.environment === environment,
    )!;
    return { ...node, attrs: { ...node.attrs, sourceId: null } };
  };
  const append = (source: string, environment: string, inFrame = false) =>
    save(source, (content) => {
      const target = inFrame
        ? walk(content).find((node) => node.attrs?.layout?.kind === "slide")!
        : content;
      target.content!.push(statement(environment));
    });

  it("declares a theorem when noamsthm leaves out the class's own", () => {
    const source = deck("Hello", "", "[noamsthm]");
    const changed = append(source, "theorem");
    expect(changed).toContain("\\begin{theorem}\nClaim.\n\\end{theorem}");
    expect(changed).toContain("\\newtheorem{theorem}{Theorem}");
  });

  it("uses the class's proof when notheorems keeps it", () => {
    const source = deck("\\begin{frame}{P}\nIntro.\n\\end{frame}", "", "[notheorems]");
    const changed = append(source, "proof", true);
    expect(changed).toBe(
      source.replace("Intro.\n", "Intro.\n\n\\begin{proof}\nClaim.\n\\end{proof}\n"),
    );
  });
});

describe("title page and contents in a slide", () => {
  it("keeps the command locked and the text after it editable", () => {
    for (const command of ["\\tableofcontents", "\\maketitle", "\\titlepage"]) {
      const source = deck(`\\begin{frame}\n${command}\n\nBody\n\\end{frame}`);
      expect(pieces(source)).toEqual([command]);
      fidelity(source, ["Body", "BodyX"]);
      expect(editSlide(source, (nodes) => nodes.slice(1))).toBeNull();
    }
  });
});

describe("contents as Beamer prints them", () => {
  const nodeText = (node: JSONContent): string =>
    node.text ?? (node.content ?? []).map(nodeText).join("");
  function contents(source: string) {
    const doc = project(source).content;
    const piece = walk(doc).find((node) => node.attrs?.sourceMeta?.role === "contents");
    const blocks = (doc.content ?? []).map((node, at) => ({
      type: node.type ?? "",
      attrs: node.attrs ?? {},
      text: nodeText(node),
      at,
    }));
    return {
      raw: piece?.attrs?.raw,
      entries: latexBeamerContents(piece?.attrs?.raw ?? "", blocks),
    };
  }
  const listed = (source: string) =>
    contents(source).entries?.map((entry) => `${entry.level} ${entry.text}`) ?? null;
  const outline = (command: string, after = "") =>
    deck(
      `\\begin{frame}${command}\\end{frame}\n\\section{Intro}\n\\subsection{Details}\n\\subsubsection{Deep}\n\\begin{frame}First\\end{frame}\n\\section*{Unlisted}\n\\begin{frame}Last\\end{frame}${after}`,
    );

  it("reads the whole option and lists only what the PDF lists", () => {
    const source = deck(
      "\\begin{frame}\\tableofcontents[hideallsubsections]\\end{frame}\n\\section{Intro}\n\\subsection{Details}\n\\begin{frame}First\\end{frame}\n\\section*{Unlisted}\n\\begin{frame}Last\\end{frame}",
    );
    expect(contents(source).raw).toBe("\\tableofcontents[hideallsubsections]");
    expect(raws(source)).toEqual([]);
    expect(listed(source)).toEqual(["1 Intro"]);
    expect(save(source, () => {})).toBe(source);
  });

  it("lists subsubsections and skips unnumbered headings", () => {
    expect(listed(outline("\\tableofcontents"))).toEqual(["1 Intro", "2 Details", "3 Deep"]);
    expect(listed(outline("\\tableofcontents[pausesections]"))).toEqual([
      "1 Intro",
      "2 Details",
      "3 Deep",
    ]);
    expect(listed(outline("\\tableofcontents\n[hideallsubsections]"))).toEqual(["1 Intro"]);
    // Beamer lists the long title; the short one is for the navigation bars.
    expect(listed(outline("\\tableofcontents", "\n\\section[Short]{Long}"))).toEqual([
      "1 Intro",
      "2 Details",
      "3 Deep",
      "1 Long",
    ]);
  });

  it("shows the source when the list depends on what Visual does not read", () => {
    expect(listed(outline("\\tableofcontents[currentsection]"))).toBeNull();
    expect(listed(outline("\\tableofcontents[sections={1}]"))).toBeNull();
    expect(listed(outline("\\tableofcontents", "\n\\appendix\n\\section{Extra}"))).toBeNull();
    expect(listed(outline("\\tableofcontents", "\n\\part{Two}"))).toBeNull();
  });

  it("leaves an option after a blank line to the text", () => {
    const source = deck("\\begin{frame}\n\\tableofcontents\n\n[x]\n\\end{frame}");
    expect(contents(source).raw).toBe("\\tableofcontents");
    expect(save(source, () => {})).toBe(source);
  });
});

describe("slide shapes as the PDF prints them", () => {
  const aspect = (options = "", preamble = "") =>
    slides(deck("\\begin{frame}Body\\end{frame}", preamble, options))[0]!.attrs?.layout.aspect;

  it("reads Beamer's named ratios and the digits rule for others", () => {
    expect(aspect("[aspectratio=2013]")).toBe("20 / 13");
    expect(aspect("[aspectratio=11]")).toBe("1 / 1");
    expect(aspect("[aspectratio=34]")).toBe("3 / 4");
    expect(aspect("[aspectratio=916]")).toBe("91 / 6");
    expect(aspect("[aspectratio=1610]")).toBe("16 / 10");
    expect(aspect("[aspectratio=169,aspectratio=43]")).toBe("4 / 3");
    expect(aspect("[aspectratio=1]")).toBe("4 / 3");
    expect(aspect()).toBe("4 / 3");
  });

  it("opens a poster in landscape unless it says portrait", () => {
    expect(aspect("", "\\usepackage{beamerposter}\n")).toBe("1.414 / 1");
    expect(aspect("", "\\usepackage[size=a1]{beamerposter}\n")).toBe("1.414 / 1");
    expect(aspect("", "\\usepackage[orientation=portrait]{beamerposter}\n")).toBe("1 / 1.414");
    expect(aspect("", "\\usepackage[size=custom,width=120,height=72]{beamerposter}\n")).toBe(
      "120 / 72",
    );
    expect(aspect("", "\\usepackage[width=120,height=72]{beamerposter}\n")).toBe("1.414 / 1");
  });
});

describe("title page fields Beamer prints", () => {
  const titlePage = (preamble: string) => {
    const piece = walk(
      project(deck("\\begin{frame}\\titlepage\\end{frame}", preamble)).content,
    ).find((node) => node.attrs?.kind === "beamer");
    return piece?.attrs?.sourceMeta;
  };

  it("reads only top-level declarations", () => {
    expect(titlePage("\\title{Real}\n")).toMatchObject({ role: "titlepage", title: "Talk" });
    expect(titlePage("\\subtitle[S]{Long}\n")).toMatchObject({ subtitle: "Long" });
    expect(
      titlePage("\\setbeamertemplate{footline}{\\insertshorttitle}\n% \\title{Commented}\n"),
    ).toMatchObject({ role: "titlepage", title: "Talk" });
  });

  it("shows the source when a declaration may or may not run", () => {
    for (const preamble of [
      "\\title{Real}\n\\newcommand{\\x}{\\title{Bogus}}\n",
      "\\AtBeginDocument{\\date{Late}}\n",
      "\\def\\author#1{}\n",
      "\\setbeamertemplate{title page}{Custom}\n",
      "\\renewcommand{\\inserttitle}{Other}\n",
    ])
      expect(titlePage(preamble)).toEqual({ role: "setup" });
  });

  it("finds title page fields set in the document body", () => {
    expect(latexTitlePageDeclared("\\title{Body}")).toBe(true);
    expect(latexTitlePageDeclared("\\begin{frame}A \\date{X}\\end{frame}")).toBe(true);
    expect(latexTitlePageDeclared("\\frametitle{X} \\insertdate")).toBe(false);
    expect(latexTitlePageDeclared("% \\title{X}")).toBe(false);
  });
});
