import { withoutComments } from "./latexAuthoringModel";
import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import { publishParagraph } from "./scientTeXPublication";

const path = "paper.tex";
const paragraph = "Some ordinary text.";
const file = (contents: string, editVersion: number) => ({
  contents,
  owner: { documentId: path, editVersion },
  truncated: false,
  revision: "disk",
});
const assemble = (value: ReturnType<typeof file>) =>
  assembleLatexProject(path, new Map([[path, value]]), {
    absent: { has: (name) => name !== path },
  });

function fixture(replacement: string, newline = "\r\n") {
  const contents = [
    "\\documentclass{article}",
    "\\begin{document}",
    paragraph,
    "",
    paragraph,
    "",
    "Last.",
    "\\end{document}",
    "% preserved tail",
  ].join(newline);
  const before = file(contents, 3);
  const project = assemble(before);
  const { source, spans } = project.document;
  const from = source.lastIndexOf(paragraph);
  const start = from + 5;
  const end = start + 8;
  const after = file(contents.slice(0, start) + replacement + contents.slice(end), 4);
  const request = {
    snapshot: createLatexEditorSourceSnapshot(source, contents, project.context.setupSource),
    paragraph: { from, to: from + paragraph.length },
    edit: { source, patches: [{ start, end, expected: "ordinary", replacement }] },
    expectedTarget: {
      path,
      documentId: path,
      occurrence: spans[0]!.occurrence,
      revision: "disk",
      editVersion: 3,
      start,
      end,
    },
  };
  return { project, before, after, request };
}

it.each([
  ["short", "\n"],
  ["much longer", "\r\n"],
])("matches fresh assembly for a %s edit in the second identical paragraph", (text, newline) => {
  const { project, request, before, after } = fixture(text, newline);
  const local = publishParagraph(project, request, before, after);
  expect(local).toEqual(assemble(after));
  expect(local?.context.paths).toBe(project.context.paths);
  expect(project).toEqual(assemble(before));
});

it("falls back on ambiguous ownership, stale bytes, an extra span or an uncertain setup", () => {
  const { project, request, before, after } = fixture("short");
  expect(publishParagraph(project, request, before, file(after.contents + "!", 4))).toBeNull();
  expect(publishParagraph(project, request, file(before.contents, 4), after)).toBeNull();
  expect(
    publishParagraph(
      project,
      { ...request, expectedTarget: { ...request.expectedTarget, occurrence: 77 } },
      before,
      after,
    ),
  ).toBeNull();
  expect(
    publishParagraph(
      {
        ...project,
        document: {
          ...project.document,
          spans: [...project.document.spans, ...project.document.spans],
        },
      },
      request,
      before,
      after,
    ),
  ).toBeNull();
  expect(
    publishParagraph(
      { ...project, context: { ...project.context, uncertain: true } },
      request,
      before,
      after,
    ),
  ).toBeNull();
});

it.each(["\\input{file}", "\\newcommand{\\x}{a}", "\n\n", "\\newpage"])(
  "requires normal assembly for %s",
  (replacement) => {
    const { project, request, before, after } = fixture(replacement);
    expect(publishParagraph(project, request, before, after)).toBeNull();
  },
);

it("reuses only verified plain Ink paragraphs, including shifted repeated text and history", () => {
  const f = rangeFixture([paragraph, paragraph, "A $x$.", "Last."].join("\r\n\r\n"));
  const reused: boolean[] = [];
  const { paper } = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    reveal: () => {},
    write(request) {
      const prior = f.read().files.get(path)!;
      const result = f.write(request);
      if (!result.accepted) return result;
      const next = f.read().files.get(path)!;
      const local = publishParagraph(assemble(prior), request, prior, next);
      reused.push(!!local);
      if (local) expect(local).toEqual(assemble(next));
      return result;
    },
  });
  const replace = (block: number, field: number, text: string) =>
    paper.replace(paper.revision, { block, field, caret: text.length }, text);
  expect(replace(1, 0, "Some new text.")).toBe(true);
  expect(replace(1, 0, "Some newer text.")).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(paper.history(true)).toBe(true);
  expect(replace(2, 1, "y")).toBe(true);
  expect(reused).toEqual([true, true, true, true, false]);
  expect(f.read().document.source).toContain(paragraph + "\r\n\r\nSome newer text.\r\n\r\nA $y$.");
});

it.each([false, true])(
  "publishes a unique included paragraph and falls back for repeated chapters (repeated=%s)",
  (repeated) => {
    const child = "chapter.tex";
    const root = file(
      [
        "\\documentclass{article}",
        "\\begin{document}",
        "\\input{chapter}",
        repeated ? "\\input{chapter}" : "",
        "Tail.",
        "\\end{document}",
      ].join("\r\n"),
      2,
    );
    const chapter = (text: string, version: number) => ({
      ...file(text, version),
      owner: { documentId: child, editVersion: version },
    });
    function build(value: ReturnType<typeof chapter>) {
      const files = new Map([
        [path, root],
        [child, value],
      ]);
      return assembleLatexProject(path, files, { absent: { has: (name) => !files.has(name) } });
    }
    const before = chapter("First.\r\n\r\n" + paragraph + "\r\n\r\nLast.", 3);
    const after = chapter(before.contents.replace("ordinary", "longer updated"), 4);
    const project = build(before);
    const { source, spans } = project.document;
    const from = source.indexOf(paragraph);
    const start = from + 5;
    const offset = before.contents.indexOf("ordinary");
    const request = {
      snapshot: createLatexEditorSourceSnapshot(source, root.contents, project.context.setupSource),
      paragraph: { from, to: from + paragraph.length },
      edit: {
        source,
        patches: [{ start, end: start + 8, expected: "ordinary", replacement: "longer updated" }],
      },
      expectedTarget: {
        path: child,
        documentId: child,
        occurrence: spans.find((s) => s.path === child)!.occurrence,
        revision: "disk",
        editVersion: 3,
        start: offset,
        end: offset + 8,
      },
    };
    const local = publishParagraph(project, request, before, after);
    expect(local).toEqual(repeated ? null : build(after));
    // The chapter's first line continues whatever its parent wrote before the include.
    const first = source.indexOf("First.", source.indexOf("\\begin{document}")) + 1;
    expect(
      publishParagraph(
        project,
        {
          ...request,
          paragraph: { from: first - 1, to: first + 5 },
          edit: {
            source,
            patches: [{ start: first, end: first, expected: "", replacement: "x" }],
          },
          expectedTarget: { ...request.expectedTarget, start: 1, end: 1 },
        },
        before,
        chapter("Fx" + before.contents.slice(1), 4),
      ),
    ).toBeNull();
    expect(
      publishParagraph(
        project,
        { ...request, expectedTarget: { ...request.expectedTarget, start: offset + 1 } },
        before,
        after,
      ),
    ).toBeNull();
  },
);

/** Replace `length` characters at `at`, and publish only after checking against full assembly. */
function publishAt(contents: string, at: number, length: number, replacement: string) {
  const before = file(contents, 3);
  const project = assemble(before);
  const { source, spans } = project.document;
  const end = at + length;
  if (source !== contents) return null;
  const after = file(contents.slice(0, at) + replacement + contents.slice(end), 4);
  const local = publishParagraph(
    project,
    {
      snapshot: createLatexEditorSourceSnapshot(source, contents, project.context.setupSource),
      // The widest hint a producer could give: everything around the edit in the body.
      paragraph: {
        from: source.indexOf("\\begin{document}") + 16,
        to: source.indexOf("\\end{document}"),
      },
      edit: {
        source,
        patches: [{ start: at, end, expected: source.slice(at, end), replacement }],
      },
      expectedTarget: {
        path,
        documentId: path,
        occurrence: spans[0]!.occurrence,
        revision: "disk",
        editVersion: 3,
        start: at,
        end,
      },
    },
    before,
    after,
  );
  const edit = JSON.stringify([contents.slice(0, at), replacement, contents.slice(end)]);
  if (local) expect(local, edit).toEqual(assemble(after));
  return local;
}
const article = (body: string) =>
  "\\documentclass{article}\n\\begin{document}\nFirst.\n\n" + body + "\n\nLast.\n\\end{document}";

it.each([
  ["math", "We set $\\alpha+1$ as the | rate."],
  ["math with arguments", "We set $\\frac{a}{b}$, the | rate."],
  ["formatting", "We \\emph{strongly} prefer | it."],
  ["a citation and a tie", "As in Fig.~\\ref{a} and \\cite[p.~3]{b}, we | agree."],
  ["escaped punctuation", "About 5\\% of R\\&D | spending."],
  ["a continuation line", "A $x$ line\ncontinues with | text\nand ends."],
  ["a CRLF continuation line", "A $x$ line\r\ncontinues with | text\r\nand ends."],
  ["a heading on the line before", "\\section{Methods}\\label{m}\nWe | measured."],
  ["a display on the lines before", "\\begin{equation}\nx=1\n\\end{equation}\nwhere | it holds."],
  ["the paragraph's last character", "We prefer $x$ here|"],
  ["unusual punctuation", "A \\emph{b}; c/d — e | f."],
])("publishes an edit after %s", (_, body) => {
  const at = article(body).indexOf("|");
  const contents = article(body.replace("|", ""));
  for (const text of ["x", " ", "longer words, too"])
    expect(publishAt(contents, at, 0, text)).not.toBeNull();
  expect(publishAt(contents, at - 1, 1, "")).not.toBeNull();
});

it.each([
  ["an unresolved include spanning paragraphs", "\\input{one\n\nt|wo}"],
  ["a command name", "We \\LaTe|X."],
  ["a command's plain argument", "\\input chap|ter now."],
  ["text directly after a command", "We \\ldots| wait."],
  ["an argument", "We \\emph{stro|ngly} agree."],
  ["an optional argument", "See \\cite[pa|ge]{b} now."],
  ["inline code", "Use \\verb+a b|+ here."],
  ["inline code after a language", "Use \\mintinline{py}+a b|+ here."],
  ["an optional argument after markup", "See \\cite[{\\em a} pa|ge]{b} now."],
  ["an argument opened after one closes", "The note ends.} Then {mo|re}."],
  ["a comment", "We agree. % no|te\nMore."],
  ["a file search path", "Mail in|put@path now."],
  ["the only text before a brace", "\\emph{a}b|{c}."],
  ["the only text before a bracket", "\\emph{a}b|[c]."],
  ["the only text on a line", "One\na|\ntwo."],
])("requires normal assembly in %s", (_, body) => {
  const at = article(body).indexOf("|");
  const contents = article(body.replace("|", ""));
  // Removing the character before the caret is what joins or empties the text above.
  expect(publishAt(contents, at - 1, 1, "")).toBeNull();
});

it("matches full assembly for every edit position around markup the project reader knows", () => {
  const fragments = [
    "$\\alpha$ b",
    "\\emph{a} b",
    "\\input one two",
    '\\input "one two" three',
    "\\input{one} two",
    "\\include{one} two",
    "\\verb+a b+ c",
    "\\mintinline{py}+a b+ c",
    "\\lstinline[a=b]+a b+ c",
    "\\url{a%b} c",
    "\\begin{verbatim} a \\end{verbatim} b",
    "\\begin{comment} a \\end{comment} b",
    "\\expandafter\\def\\csname inpu\\endcsname{a} b",
    "\\expandafter\\def\\csname\n\ninpu\\endcsname{a} b",
    "\\@namedef{inpu}{a} b",
    "\\def\\x a{b} c",
    "\\let\\x=a b",
    "\\let\\x a\\fi b",
    "\\newcommand{\\x}{\\input one} b",
    "\\renewcommand a\\input{b} c",
    "\\iftrue a\\else b\\fi c",
    "\\ifdef a{b}{c} d",
    "\\string a\\input{one} b",
    "\\AddToHook{file/one/before}{a} b",
    "\\usepackage a[b]{one} c",
    "\\usepackage{one} a[b] c",
    "{\\input{one} a} b",
    "a % b\nc",
    "a\\\\[2pt] b",
    "a {b\n\nc} d",
    "nput@path a",
  ];
  let published = 0;
  for (const [newline, fragment] of fragments.flatMap((f) => [
    ["\n", f] as const,
    ["\r\n", f] as const,
  ]))
    for (const body of ["A " + fragment + " z.", fragment]) {
      const contents = article(body).replaceAll("\n", newline);
      const from = contents.indexOf("First.") + 6;
      const to = contents.indexOf("Last.");
      for (let at = from; at <= to; at++)
        for (const [length, text] of [
          [0, "t"],
          [0, " "],
          [0, "+"],
          [0, '"'],
          [0, "input"],
          [1, ""],
          [1, "i"],
        ] as const)
          if (publishAt(contents, at, length, text)) published++;
    }
  expect(published).toBeGreaterThan(2000);
});

it("publishes verified prose around math in an Ink session", () => {
  const f = rangeFixture("First.\n\nMeasure $x$ here\r\nand there.\n\nLast.");
  const reused: boolean[] = [];
  const { paper } = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    reveal: () => {},
    write(request) {
      const before = f.read().files.get(path)!;
      const result = f.write(request);
      if (!result.accepted) return result;
      const after = f.read().files.get(path)!;
      const local = publishParagraph(assemble(before), request, before, after);
      if (local) expect(local).toEqual(assemble(after));
      reused.push(!!local);
      return result;
    },
  });
  const edit = (field: number, change: (text: string) => string) => {
    const text = change(paper.block(1).fields[field]!.text);
    expect(paper.replace(paper.revision, { block: 1, field, caret: text.length }, text)).toBe(true);
  };
  edit(0, (text) => "We " + text);
  edit(2, (text) => text.replace("here", "right here"));
  edit(3, (text) => text.replace("there", "over there"));
  expect(reused).toEqual([true, true, true]);
  expect(f.read().document.source).toContain("We Measure $x$ right here\r\nand over there.");
});

it("keeps escaped percentages and newlines when scanning bibliography commands", () => {
  expect(withoutComments("a\\%b % c\r\n\\\\% d\n%\ne")).toBe("a\\%b \n\\\\\n\ne");
});
