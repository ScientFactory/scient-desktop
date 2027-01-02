import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const template = [
  "\\setbeamertemplate{title page}{%",
  "  \\ifx\\inserttitle\\@empty\\else\\usebeamertemplate*{title}\\fi",
  "  \\usebeamertemplate{date}",
  "  \\usebeamertemplate*{author}",
  "}",
].join("\n");

function deck(setup: string) {
  return [
    "\\documentclass{beamer}",
    "\\author{Sam}\\date{Today}\\subtitle{Omitted}",
    setup,
    "\\begin{document}",
    "\\title{Original}",
    "\\frame[plain]{\\titlepage}",
    "\\end{document}",
  ].join("\n");
}

it("updates the named components of a custom title page without editing generated text", () => {
  const source = deck(template);
  const edit = createScientexSession(source);
  const { paper } = edit;
  const title = () => {
    const frame = paper.block(1);
    expect(frame.fields).toHaveLength(0);
    const item = frame.slide?.items[0];
    return item?.kind === "block" && item.block.title;
  };
  expect(title()).toEqual(["Original", "Today", "Sam"]);
  const from = { block: 0, field: 0, caret: 0 };
  expect(paper.replaceSelection!(0, from, { ...from, caret: 8 }, "Updated")).toBe(true);
  expect(edit.source()).toBe(source.replace("Original", "Updated"));
  expect(title()).toEqual(["Updated", "Today", "Sam"]);
  expect(paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source);
  expect(title()).toEqual(["Original", "Today", "Sam"]);
  expect(paper.history(true)).toBe(true);
  expect(title()).toEqual(["Updated", "Today", "Sam"]);
});

it.each([
  "\\setbeamertemplate{title page}{Custom artwork}",
  template + "\n\\setbeamertemplate{title page}{Different}",
  template + "\n\\renewcommand{\\inserttitle}{Different}",
  template.replace("\\usebeamertemplate*{title}", "% \\usebeamertemplate*{title}\n"),
])("keeps ambiguous title templates protected (%#)", (setup) => {
  const frame = createScientexSession(deck(setup)).paper.block(1);
  const item = frame.slide?.items[0];
  expect(item?.kind === "block" && item.block.protectedBlock).toBeTruthy();
  expect(frame.fields).toHaveLength(0);
});
