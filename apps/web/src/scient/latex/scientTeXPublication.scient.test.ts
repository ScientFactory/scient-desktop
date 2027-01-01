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
      else expect(request.paragraph).toBeUndefined();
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

it("publishes a verified prose prefix, falling back inside the math and past it", () => {
  const f = rangeFixture("First.\n\nMeasure $x$ here.\n\nLast.");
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
  for (const [field, text] of ["We measure ", "y", " there."].entries())
    expect(paper.replace(paper.revision, { block: 1, field, caret: text.length }, text)).toBe(true);
  expect(reused).toEqual([true, false, false]);
  expect(f.read().document.source).toContain("We measure $y$ there.");
});

it("keeps escaped percentages and newlines when scanning bibliography commands", () => {
  expect(withoutComments("a\\%b % c\r\n\\\\% d\n%\ne")).toBe("a\\%b \n\\\\\n\ne");
});
