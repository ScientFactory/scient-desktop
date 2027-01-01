import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { rangeFixture } from "../scientTeXRangeFixture";
import { createInkSession } from "./inkDocument";

const article = (figure: string, preamble = "") =>
  [
    "\\documentclass{article}",
    "\\usepackage{graphicx,subcaption,tikz}",
    preamble,
    "\\begin{document}",
    "\\section{Setup}\\label{sec:setup}",
    "",
    figure,
    "",
    "\\end{document}",
    "",
  ].join("\r\n");
const image = (caption: string) =>
  `\\begin{figure}[t]\r\n\\includegraphics[width=.5\\linewidth]{plot.png}\r\n\\caption{${caption}}\r\n\\label{fig:a}\r\n\\end{figure}`;
const panels = (
  first: string,
  outer: string,
  body = "\\includegraphics[width=\\linewidth]{a.png}",
) =>
  [
    "\\begin{figure}",
    "\\begin{subfigure}{.5\\linewidth}",
    body,
    `\\caption{${first}}\\label{fig:one}`,
    "\\end{subfigure}",
    `\\caption{${outer}}`,
    "\\end{figure}",
  ].join("\r\n");

function open(source: string) {
  const session = createScientexSession(source);
  const block = Array.from({ length: session.paper.length }, (_, i) => i).find((i) =>
    session.blockSource(i)!.source.startsWith("\\begin{figure"),
  )!;
  const view = () => session.paper.block(block);
  return {
    ...session,
    view,
    texts: () => view().fields.flatMap((field) => (field.text.trim() ? [field.text] : [])),
    type(text: string, value: string) {
      const field = view().fields.findIndex((item) => item.text === text);
      expect(field, text).toBeGreaterThanOrEqual(0);
      return session.paper.replace(
        session.paper.revision,
        { block, field, caret: value.length },
        value,
      );
    },
  };
}

it.each([
  [
    "a tie before a reference",
    "Setup of Section~\\ref{sec:setup}, again.",
    ["Setup of Section", ", again."],
  ],
  ["a citation with no entry", "Data from~\\cite{smith}.", ["Data from", "."]],
  ["an escape", "About 50\\% of runs", ["About 50", " of runs"]],
  ["several lines", "\r\n  Two\r\n  lines.\r\n", ["Two", "  lines."]],
  ["a comment", "Before % not } text\r\n after", ["Before ", " after"]],
  ["a short caption", "Long~one", ["Long", "one"]],
  ["styled text", "\\textbf{Left:} raw, $y$", ["Left:", " raw, ", "y"]],
])("edits a figure caption with %s and keeps every other byte", (name, caption, texts) => {
  const figure = image(caption);
  const source = article(
    name === "a short caption" ? figure.replace("\\caption", "\\caption[S~1]") : figure,
  );
  const f = open(source);
  expect(f.view().protectedBlock).toBeUndefined();
  expect(f.view().figurePrefix).toBe("Figure 1: ");
  expect(f.texts()).toEqual(texts);
  for (const text of texts) {
    const at = source.indexOf(text, source.indexOf("\\caption"));
    expect(f.type(text, text + "q")).toBe(true);
    expect(f.source()).toBe(
      source.slice(0, at + text.length) + "q" + source.slice(at + text.length),
    );
    // What the page shows after the edit is what a fresh open would show.
    expect(f.texts()).toEqual(open(f.source()).texts());
    expect(f.paper.history(false)).toBe(true);
    expect(f.source()).toBe(source);
  }
});

it.each(["Plot", "\r\n  Plot\r\n"])("types a new word at the end of the caption %j", (caption) => {
  const source = article(image(caption));
  const f = open(source);
  expect(f.type("Plot", "Plot ")).toBe(true);
  expect(f.type("Plot ", "Plot b")).toBe(true);
  expect(f.source()).toBe(source.replace("Plot", "Plot b"));
});

it("keeps an unsupported caption command as an exact chip beside the editable text", () => {
  const source = article(image("Uses \\unknown{a~b} here"));
  const f = open(source);
  expect(JSON.stringify(f.view().tree)).toContain("\u2b1a");
  expect(f.type(" here", " there")).toBe(true);
  expect(f.source()).toBe(source.replace(" here", " there"));
});

it.each([
  [
    "plain captions over two lines",
    "One\r\nmore",
    "Both\r\nparts",
    ["One", "more", "Both", "parts"],
  ],
  [
    "references and math",
    "See~\\cite{k}",
    "Panel~\\subref{fig:one}, $x$",
    ["See", "Panel", ", ", "x"],
  ],
  [
    "rich captions on their own lines",
    "\r\n  See~\\cite{k}\r\n",
    "\r\n  $x$ both\r\n",
    ["See", "x", " both"],
  ],
])("shows every caption of a panel figure with %s", (_name, first, outer, texts) => {
  const source = article(panels(first, outer));
  const f = open(source);
  expect(f.view().figureLayout).toMatchObject({
    panels: [{ width: "50%", label: "(a)", caption: {} }],
    caption: {},
  });
  expect(f.texts()).toEqual(texts);
  expect(f.type(texts[0]!, "Q" + texts[0]!)).toBe(true);
  expect(f.source()).toBe(source.replace(texts[0]!, "Q" + texts[0]!));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it.each([
  ["\\renewcommand{\\caption}[1]{X}", panels("See~\\cite{k}", "All")],
  ["\\renewcommand{\\cite}[1]{X}", panels("See~\\cite{k}", "All")],
  ["\\renewcommand{\\includegraphics}[2][]{X}", panels("See~\\cite{k}", "All")],
  ["\\catcode`\\~=12", panels("See~\\cite{k}", "All")],
  ["\\renewcommand{\\cite}[1]{X}", image("A % comment\r\n\\cite{k}")],
])("leaves a figure as source when the document has %s", (preamble, figure) => {
  // The same figure opens without the definition, so only the definition closes it.
  expect(open(article(figure)).view().protectedBlock).toBeUndefined();
  const f = open(article(figure, preamble));
  expect(f.view().protectedBlock?.label).toBe("Figure");
  expect(f.source()).toBe(article(figure, preamble));
});

it("leaves a cited panel as source when it has text instead of an image", () => {
  const f = open(article(panels("See~\\cite{k}", "All", "\\fbox{Text in place of an image}")));
  expect(f.view().protectedBlock?.label).toBe("Figure");
});

it("sizes a panel's image by its own options inside the panel", () => {
  const f = rangeFixture(
    panels("One", "All", "\\includegraphics[width=.9\\linewidth,trim=1 2 3 4]{a.png}"),
  );
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  expect(session.artwork(0, "p0")).toMatchObject({
    path: "a.png",
    options: "width=.9\\linewidth,trim=1 2 3 4",
    width: "",
  });
});
