import type { InkPoint } from "@scientfactory/scientex/display";
import { expect, it } from "vite-plus/test";
import { compileScientTeX } from "../latexVisualDocument";
import { createInkSession } from "./inkDocument";
import { article, resultProject, values } from "./inkResultFixture";

const call = "\\resultFitHr{}";
const value = {
  name: "resultFitHr",
  display: false,
  packages: [],
  preamble: "\\input{results/fit/values.tex}",
} as const;
const tableSource =
  "\\begin{table}[htbp]\n\\centering\n\\caption{table1}\n\\label{tab:table1}\n\\input{results/fit/table1.tex}\n\\end{table}";
const insertTable = {
  source: tableSource,
  display: true,
  packages: ["booktabs"],
} as const;
const figureSource =
  "\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.8\\textwidth]{results/fit/roc.png}\n\\caption{roc}\n\\label{fig:roc}\n\\end{figure}";
const insertFigure = {
  source: figureSource,
  display: true,
  packages: ["graphicx"],
} as const;

function project(sources: Record<string, string>) {
  const host = resultProject(sources);
  const { read, write } = host;
  const compile = () =>
    compileScientTeX(read().document.source, 0, read().editorSnapshot.setupSource);
  const session = createInkSession(compile(), read().editorSnapshot, {
    read,
    write,
    reveal: () => {},
  });
  const { paper } = session;
  /** The caret just after `text`, or a selection of it. */
  const at = (text: string, select = false): [InkPoint, number] => {
    for (let block = 0; block < paper.length; block++)
      for (const [field, { text: shown }] of paper.block(block).fields.entries()) {
        const from = shown.indexOf(text);
        if (from >= 0) {
          const end = from + text.length;
          return [{ block, field, caret: select ? from : end }, end];
        }
      }
    throw new Error("Nothing shows " + text);
  };
  const insert = (
    [point, end]: [InkPoint, number],
    result: Parameters<typeof session.insertSource>[1],
    expected = session.current(),
  ) => session.insertSource({ point, end }, result, expected);
  const inspect = (live: typeof session) =>
    Array.from({ length: live.paper.length }, (_, i) => ({
      range: live.blockSource(i),
      fields: live.paper.block(i).fields.map(({ text }) => text),
    }));
  /** The running page reads exactly as the files would when opened again. */
  const reopens = () => {
    expect(session.current()).toBe(read().editorSnapshot);
    const fresh = createInkSession(compile(), read().editorSnapshot, {
      read,
      write,
      reveal: () => {},
    });
    expect(inspect(session)).toEqual(inspect(fresh));
  };
  const shown = () => inspect(session).flatMap(({ fields }) => fields);
  const printed = () =>
    Array.from({ length: paper.length }, (_, i) => JSON.stringify(paper.block(i))).join("\n");
  return { ...host, session, paper, at, insert, reopens, shown, printed };
}

it("adds a value and its preamble line as one step of undo", () => {
  const before = article("The ratio was x overall.\n\nEnd.");
  const f = project({ "main.tex": before });
  expect(f.insert(f.at("x", true), value)).toBe(true);
  const after = article(
    "The ratio was \\resultFitHr{} overall.\n\nEnd.",
    "\\input{results/fit/values.tex}\n",
  );
  expect(f.texts.get("main.tex")).toBe(after);
  expect(f.printed()).toContain("0.72");
  f.reopens();
  expect(f.paper.history(false)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(before);
  f.reopens();
  expect(f.paper.history(false)).toBe(false);
  expect(f.paper.history(true)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(after);
  f.reopens();
});

it("keeps typing before and after a value in the same history", () => {
  const before = article("The ratio was");
  const f = project({ "main.tex": before });
  const [caret] = f.at("was");
  expect(f.paper.replace(f.paper.revision, { ...caret, caret: 14 }, "The ratio was ")).toBe(true);
  expect(f.insert(f.at("was "), value)).toBe(true);
  expect(f.texts.get("main.tex")).toContain("The ratio was \\resultFitHr{}\n");
  expect(f.texts.get("results/fit/values.tex")).toBe(values);
  expect(f.paper.history(false)).toBe(true);
  expect(f.paper.history(false)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(before);
  expect(f.paper.history(true)).toBe(true);
  expect(f.paper.history(true)).toBe(true);
  expect(f.texts.get("main.tex")).toContain("The ratio was \\resultFitHr{}\n");
  f.reopens();
});

it.each(["The ratio was ", "The ratio was  overall", "The ratio was $x$"])(
  "leaves the caret after a value in %j",
  (text) => {
    const f = project({ "main.tex": article(text + "\n\nEnd.") });
    const points: InkPoint[] = [];
    f.paper.subscribe((point) => points.push(point));
    expect(f.insert(f.at("was "), value)).toBe(true);
    const caret = points.at(-1)!;
    const shown = f.paper.block(caret.block).fields[caret.field]!.text;
    const typed = shown.slice(0, caret.caret) + "!" + shown.slice(caret.caret);
    expect(f.paper.replace(f.paper.revision, caret, typed)).toBe(true);
    expect(f.texts.get("main.tex")).toContain(text.replace("was ", "was \\resultFitHr{}!"));
    f.reopens();
  },
);

it("leaves a place to type when the value replaces all the words in its field", () => {
  for (const body of [
    "sample",
    String.raw`\begin{itemize}\item sample\end{itemize}`,
    String.raw`\begin{tabular}{ll}sample & 41\\\end{tabular}`,
    String.raw`\begin{tabular}{ll}41 & sample\\\end{tabular}`,
    "\\begin{quote}\nsample\n\\end{quote}",
    "\\begin{proof}\nsample\n\\end{proof}",
    "\\begin{abstract}\nsample\n\\end{abstract}",
    "\\begin{tcolorbox}[title=Words]\nsample\n\\end{tcolorbox}",
    "\\begin{minipage}{.4\\textwidth}\nsample\n\\end{minipage}",
    "\\begin{multicols}{2}\nsample\n\\end{multicols}",
  ]) {
    const before = article(body);
    const f = project({ "main.tex": before });
    const points: InkPoint[] = [];
    f.paper.subscribe((point) => points.push(point));
    expect(f.insert(f.at("sample", true), value), body).toBe(true);
    expect(f.printed(), body).toContain("0.72");
    const location = points.at(-1)!;
    const field = f.paper.block(location.block).fields[location.field]!;
    expect(field?.text, body).toBe("");
    expect(f.paper.replace(f.paper.revision, { ...location, caret: 8 }, " overall"), body).toBe(
      true,
    );
    expect(f.texts.get("main.tex"), body).toBe(
      article(body.replace("sample", "\\resultFitHr{} overall"), value.preamble + "\n"),
    );
    f.reopens();
    expect(f.paper.history(false), body).toBe(true);
    expect(f.paper.history(false), body).toBe(true);
    expect(f.texts.get("main.tex")).toBe(before);
  }
});

it.each([
  ["Ratio here.", "Ratio"],
  [
    String.raw`\begin{table}\caption{Patients}\begin{tabular}{ll}Drug & 41 \\\end{tabular}\end{table}`,
    "Drug",
  ],
  [
    String.raw`\begin{table}\caption{Patients}\begin{tabular}{ll}Drug & 41 \\\end{tabular}\end{table}`,
    "41",
  ],
])("keeps the caret before existing space in %j after inserting another value", (body, word) => {
  const preamble = value.preamble + "\n";
  const f = project({ "main.tex": article(body, preamble) });
  const points: InkPoint[] = [];
  f.paper.subscribe((point) => points.push(point));
  expect(f.insert(f.at(word), { ...value, preamble: undefined })).toBe(true);
  const position = () => f.session.offsetOfPoint(points.at(-1)!)!.from;
  const end = f.session.current().source.lastIndexOf(call) + call.length;
  expect(f.texts.get("main.tex")).toBe(article(body.replace(word, word + " " + call), preamble));
  expect(position()).toBe(end);
  expect(f.paper.history(false)).toBe(true);
  expect(position()).toBe(end - call.length - 1);
  expect(f.paper.history(true)).toBe(true);
  expect(position()).toBe(end);
  f.reopens();
});

it("keeps a value at the start of a Beamer frame out of the subtitle", () => {
  const source = article("\\begin{frame}{T}\nPoint words.\n\\end{frame}").replace(
    "article",
    "beamer",
  );
  const f = project({ "main.tex": source });
  const [start] = f.at("Point", true);
  expect(f.insert([start, start.caret], value)).toBe(true);
  expect(f.texts.get("main.tex")).toContain("\\begin{frame}{T}\n" + call + "Point words.");
  expect(f.paper.block(start.block).slide?.subtitle).toBeUndefined();
  expect(f.printed()).toContain("0.72");
  f.reopens();
});

it.each([
  "\\begin{itemize}\n\\item Alpha\n\\begin{lstlisting}\ncode\n\\end{lstlisting}\n\\end{itemize}",
  "\\begin{frame}[fragile]{T}\nPoint\n\\begin{lstlisting}\ncode\n\\end{lstlisting}\n\\end{frame}",
])("leaves the source untouched inside nested code in %j", (body) => {
  const main = article(body).replace("article", body.includes("frame") ? "beamer" : "article");
  const f = project({ "main.tex": main });
  expect(f.insert(f.at("code"), value)).toBe(false);
  expect(f.texts.get("main.tex")).toBe(main);
  expect(f.writes).toEqual([]);
});

it("declares a value once", () => {
  const f = project({
    "main.tex": article("One.\n\nTwo.", "\\input{results/fit/values.tex}\n"),
  });
  expect(f.insert(f.at("One"), { ...value, preamble: undefined })).toBe(true);
  expect(f.texts.get("main.tex")).toBe(
    article("One \\resultFitHr{}.\n\nTwo.", "\\input{results/fit/values.tex}\n"),
  );
});

it("keeps typing in the title of a color box", () => {
  const main = article("\\begin{tcolorbox}[title=Trial]\nOutcome\n\\end{tcolorbox}");
  const f = project({ "main.tex": main });
  const [at] = f.at("Trial", true);
  const points: InkPoint[] = [];
  f.paper.subscribe((point) => points.push(point));
  expect(f.insert([at, at.caret], value)).toBe(true);
  expect(f.printed()).toContain("0.72");
  const end = points.at(-1)!;
  expect(f.paper.replace(f.paper.revision, { ...end, caret: 1 }, "7Trial")).toBe(true);
  expect(f.texts.get("main.tex")).toContain("title=" + call + "7Trial");
  f.reopens();
});

it("writes a value to its chapter and the declaration to the root together", () => {
  const main = article("Start.\n\n\\input{chapter}\n\nEnd.");
  const chapter = "Ratio here.\n";
  const f = project({ "main.tex": main, "chapter.tex": chapter });
  expect(f.insert(f.at("Ratio"), value)).toBe(true);
  expect(f.writes).toEqual([["chapter.tex", "main.tex"]]);
  expect(f.texts.get("chapter.tex")).toBe("Ratio \\resultFitHr{} here.\n");
  expect(f.texts.get("main.tex")).toBe(
    article("Start.\n\n\\input{chapter}\n\nEnd.", "\\input{results/fit/values.tex}\n"),
  );
  expect(f.printed()).toContain("0.72");
  f.reopens();
  expect(f.paper.history(false)).toBe(true);
  expect([f.texts.get("main.tex"), f.texts.get("chapter.tex")]).toEqual([main, chapter]);
  f.reopens();
  expect(f.paper.history(true)).toBe(true);
  expect(f.printed()).toContain("0.72");
});

it.each([
  ["Before.\n\nAfter.", "Before", "Before.\n\n" + tableSource + "\n\nAfter."],
  ["\\section{Results}\nAfter.", "Results", "\\section{Results}\n\n" + tableSource + "\n\nAfter."],
  ["Only.", "Only", "Only.\n\n" + tableSource],
])("places a table between paragraphs of %j", (body, caret, expected) => {
  const before = article(body);
  const f = project({ "main.tex": before });
  expect(f.insert(f.at(caret), insertTable)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(article(expected, "\\usepackage{booktabs}\n"));
  expect(f.shown()).toEqual(expect.arrayContaining(["Drug", "41"]));
  f.reopens();
  expect(f.paper.history(false)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(before);
  f.reopens();
});

it("opens a placed table's own file from the page, and the paper for its text", () => {
  const f = project({
    "main.tex": article("Start.\n\n\\input{chapter}\n\nEnd."),
    "chapter.tex": "Body.",
  });
  expect(f.insert(f.at("Body"), insertTable)).toBe(true);
  expect(f.texts.get("chapter.tex")).toBe("Body.\n\n" + tableSource);
  const cell = f.session.offsetOfPoint(f.at("Drug")[0])!;
  expect(f.pathAt(cell.from)).toBe("results/fit/table1.tex");
  const caption = f.session.offsetOfPoint(f.at("table1")[0])!;
  expect(f.pathAt(caption.from)).toBe("chapter.tex");
});

it.each([
  ["fig:roc", insertFigure],
  ["tab:table1", insertTable],
] as const)("keeps references intact when placing the same float twice for %s", (label, result) => {
  const body = `First. See \\ref{${label}} and \\ref{${label}-2}.\n\nLast.`;
  const original = article(body);
  const f = project({ "main.tex": original });
  for (const [text, suffix] of [
    ["First", "-3"],
    ["Last", "-4"],
  ] as const) {
    expect(f.insert(f.at(text), result)).toBe(true);
    expect(f.texts.get("main.tex")).toContain(result.source.replace(label, label + suffix));
    expect(f.texts.get("main.tex")).toContain(body.split("\n")[0]!);
    f.reopens();
  }
  expect(f.paper.history(false)).toBe(true);
  expect(f.texts.get("main.tex")).not.toContain(label + "-4");
  expect(f.paper.history(false)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(original);
  f.reopens();
});

it("uses the first free figure label across chapters", () => {
  const main = article(figureSource + "\n\n\\input{chapter}", "\\usepackage{graphicx}\n");
  const f = project({ "main.tex": main, "chapter.tex": "Body." });
  expect(f.insert(f.at("Body"), insertFigure), f.refusals.join()).toBe(true);
  expect(f.texts.get("main.tex")).toBe(main);
  expect(f.texts.get("chapter.tex")).toBe(
    "Body.\n\n" + figureSource.replace("fig:roc", "fig:roc-2"),
  );
  f.reopens();
});

it.each(["123", ""])(
  "puts a result in the whole numeric cell %j and keeps the caret inside its group",
  (original) => {
    const body = `\\begin{tabular}{lS}Drug & ${original}\\\\\\end{tabular}`;
    const before = article(body, "\\usepackage{siunitx}\n");
    const f = project({
      "main.tex": before,
      "results/fit/values.tex": values.replace("0.72", "\\textminus{}0.35"),
    });
    const points: InkPoint[] = [];
    f.paper.subscribe((point) => points.push(point));
    const field = f.paper.block(0).fields.findIndex((item) => item.cell?.column === 1);
    expect(f.insert([{ block: 0, field, caret: 0 }, original.length], value)).toBe(true);
    const after = f.texts.get("main.tex")!;
    expect(after).toContain(`{${call}}`);
    expect(f.printed()).toContain("−");
    expect(f.printed()).toContain("0.35");
    expect(f.printed()).not.toContain("⬚");
    const pos = () => f.session.offsetOfPoint(points.at(-1)!)!.from;
    const offset = f.session.current().source.lastIndexOf(call) + call.length;
    expect(pos()).toBe(offset);
    f.reopens();
    expect(f.paper.history(false)).toBe(true);
    expect(f.texts.get("main.tex")).toBe(before);
    expect(f.paper.history(true)).toBe(true);
    expect(pos()).toBe(offset);
    expect(f.paper.replace(f.paper.revision, { ...points.at(-1)!, caret: 2 }, " g")).toBe(true);
    expect(f.texts.get("main.tex")).toContain(`{${call} g}`);
    f.reopens();
  },
);

it("refuses a partial replacement that would break a numeric column", () => {
  const before = article(
    String.raw`\begin{tabular}{lS}Drug & 123\\\end{tabular}`,
    "\\usepackage{siunitx}\n",
  );
  const f = project({ "main.tex": before });
  expect(f.insert(f.at("2", true), value)).toBe(false);
  expect(f.texts.get("main.tex")).toBe(before);
  expect(f.writes).toEqual([]);
});

it("does not mistake a second group after an S cell's text for part of its braces", () => {
  const main = article(
    String.raw`\begin{tabular}{lS}Beta & {\drug} \\\end{tabular}`,
    "\\usepackage{siunitx}\n\\newcommand{\\drug}{Aspirin}\n",
  );
  const f = project({ "main.tex": main });
  const field = f.paper.block(0).fields.findIndex((item) => item.cell?.column === 1);
  expect(field).toBeGreaterThanOrEqual(0);
  expect(f.insert([{ block: 0, field, caret: 0 }, 0], value)).toBe(false);
  expect(f.writes).toEqual([]);
});

it("adds a figure with Windows line ends, before hyperref", () => {
  const crlf = (text: string) => text.replaceAll("\n", "\r\n");
  const f = project({ "main.tex": crlf(article("Before.\n\nAfter.", "\\usepackage{hyperref}\n")) });
  expect(f.insert(f.at("Before"), insertFigure)).toBe(true);
  expect(f.texts.get("main.tex")).toBe(
    crlf(
      article(
        "Before.\n\n" + figureSource + "\n\nAfter.",
        "\\usepackage{graphicx}\n\\usepackage{hyperref}\n",
      ),
    ),
  );
  f.reopens();
});

it("refuses a place that cannot show the result and changes nothing", () => {
  const body =
    "Text $y$.\n\n\\begin{verbatim}\ncode\n\\end{verbatim}\n\n\\begin{lstlisting}\nlisting\n\\end{lstlisting}";
  const f = project({ "main.tex": article(body) });
  for (const text of ["y", "code", "listing"])
    expect(f.insert(f.at(text), value), text).toBe(false);
  expect(f.insert(f.at("Text"), value, { ...f.session.current() })).toBe(false);
  expect(f.texts.get("main.tex")).toBe(article(body));
  expect(f.paper.history(false)).toBe(false);

  const slide = "\\begin{frame}{Plan}\nPoint.\n\\end{frame}";
  const talk = article(slide).replace("article", "beamer");
  const deck = project({ "main.tex": talk });
  expect(deck.insert(deck.at("Point"), insertFigure)).toBe(false);
  expect(deck.texts.get("main.tex")).toBe(talk);
});

it("leaves both files alone when the root has changed since the page was read", () => {
  const f = project({ "main.tex": article("Start.\n\n\\input{chapter}"), "chapter.tex": "Body." });
  const changed = article("Start again.\n\n\\input{chapter}");
  f.outside("main.tex", changed);
  expect(f.insert(f.at("Body"), value)).toBe(false);
  expect(f.texts.get("main.tex")).toBe(changed);
  expect(f.texts.get("chapter.tex")).toBe("Body.");
  expect(f.writes).toEqual([]);
});
