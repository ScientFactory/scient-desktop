import { createScientexSession, type InkPoint } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function deck(...lines: string[]) {
  return ["\\documentclass{beamer}", "\\begin{document}", ...lines, "\\end{document}"].join("\r\n");
}

it.each([
  ["title", "\\begin{frame}{First}", "Body"],
  ["subtitle", "\\begin{frame}", "\\frametitle{Title}", "\\framesubtitle{First}", "Body"],
  ["body", "\\begin{frame}{Title}", "  First"],
  ["block", "\\begin{frame}", "\\begin{block}{First}", "Body", "\\end{block}"],
  [
    "bullet",
    "\\begin{frame}",
    "\\begin{itemize}",
    "  \\item First",
    "  \\item Next",
    "\\end{itemize}",
  ],
  ["overlay", "\\begin{frame}", "\\begin{enumerate}", "\\item<2-> First", "\\end{enumerate}"],
  [
    "column",
    "\\begin{frame}",
    "\\begin{columns}",
    "\\column{0.5\\textwidth}",
    "First",
    "\\column{0.5\\textwidth}",
    "Next",
    "\\end{columns}",
  ],
])("keeps a typed space in the slide %s through the next letter and undo", (_, ...lines) => {
  const source = deck(...lines, "\\end{frame}");
  const session = createScientexSession(source);
  const { paper } = session;
  const field = paper.block(0).fields.findIndex((f) => f.text === "First");
  expect(field).toBeGreaterThanOrEqual(0);
  const points: InkPoint[] = [];
  paper.subscribe((p) => points.push(p));
  for (const text of ["First ", "First w"]) {
    const point = { block: 0, field, caret: text.length };
    expect(paper.replace(paper.revision, point, text)).toBe(true);
    expect(points.at(-1)).toEqual(point);
    expect(session.source()).toBe(source.replace("First", text));
    const offset = source.indexOf("First") + text.length;
    expect(session.offsetOfPoint(point)).toEqual({ from: offset, to: offset });
    expect(paper.block(0).fields[field]!.text).toBe(text);
    expect(createScientexSession(session.source()).paper.block(0).fields).toEqual(
      paper.block(0).fields,
    );
  }
  expect(paper.history(false)).toBe(true);
  expect(paper.block(0).fields[field]!.text).toBe("First ");
  expect(points.at(-1)).toEqual({ block: 0, field, caret: 6 });
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(source.replace("First", "First w"));
});

it.each(["enumerate", "itemize"])("splits and rejoins a slide %s inside its frame", (kind) => {
  const source = deck(
    "\\begin{frame}{Title}",
    "\\begin{block}{Block}",
    "\\begin{" + kind + "}",
    "  \\item FirstWord",
    "  \\item Last",
    "\\end{" + kind + "}",
    "\\end{block}",
    "\\end{frame}",
  );
  const session = createScientexSession(source);
  const { paper } = session;
  const field = paper.block(0).fields.findIndex((f) => f.text === "FirstWord");
  const first = { block: 0, field, caret: 5 };
  const second = { block: 0, field: field + 1, caret: 0 };
  const points: InkPoint[] = [];
  paper.subscribe((p) => points.push(p));
  expect(paper.transform!(paper.revision, first, 5, "split")).toBe(true);
  const split = source.replace("FirstWord", "First\r\n  \\item Word");
  expect(session.source()).toBe(split);
  expect(points.at(-1)).toEqual(second);
  expect(paper.block(0).fields).toEqual(createScientexSession(split).paper.block(0).fields);
  expect(paper.transform!(paper.revision, second, 0, "joinPrevious")).toBe(true);
  expect(points.at(-1)).toEqual(first);
  expect(session.source()).toBe(source);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(split);
  expect(paper.transform!(paper.revision, first, 5, "joinNext")).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("keeps an empty final item inside the frame and protects overlay markers", () => {
  const source = deck(
    "\\begin{frame}{Title}",
    "\\begin{itemize}",
    "  \\item<2-> Reveal",
    "  \\item Last",
    "\\end{itemize}",
    "\\end{frame}",
  );
  const session = createScientexSession(source);
  const { paper } = session;
  const point = (text: string) => ({
    block: 0,
    field: paper.block(0).fields.findIndex((f) => f.text === text),
    caret: text.length,
  });
  expect(paper.transform!(paper.revision, point("Title"), 5, "split")).toBe(false);
  expect(paper.transform!(paper.revision, point("Reveal"), 6, "split")).toBe(false);
  expect(paper.actions!({ ...point("Last"), caret: 0 })).not.toContain("joinPrevious");
  expect(paper.transform!(paper.revision, point("Last"), 4, "split")).toBe(true);
  expect(session.source()).toBe(source.replace("Last", "Last\r\n  \\item "));
  expect(paper.transform!(paper.revision, point(""), 0, "split")).toBe(false);
  expect(paper.transform!(paper.revision, point(""), 0, "joinPrevious")).toBe(true);
  expect(session.source()).toBe(source);
});
