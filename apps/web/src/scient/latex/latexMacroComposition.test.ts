import { expect, it } from "vite-plus/test";
import { latexVisualNodeSourceRange } from "./latexVisualDocument";
import { article, crlf, project, resave, save, walk } from "./latexVisualDocument.testkit";

const face = String.raw`\newcommand{\bannerface}[1]{\textbf{#1}}`;
const banner = String.raw`\newcommand{\banner}[2]{{\bannerface{#1}\par}{#2\par}}`;

it("draws the helper's bold paragraph and keeps the outer banner as the source", () => {
  const call = String.raw`\banner{Title}{Subtitle}`;
  const source = article(call, [face, banner, ""].join("\n"));
  const { projection } = project(source);
  const block = projection.blocks[0]!;
  expect(block.source).toBe(call);
  expect(block.node.attrs?.layout).toMatchObject({ kind: "macroLayout", role: "heading" });
  expect(block.node.content?.map((field) => field.attrs?.layout)).toEqual([
    // `\textbf` reads its argument without `\long`; the group around the second takes paragraphs.
    { kind: "macroField", index: 0, weight: 700, short: true },
    { kind: "macroField", index: 1 },
  ]);
  expect(walk(block.node).flatMap((node) => node.text ?? [])).toEqual(["Title", "Subtitle"]);
  expect(resave(source, projection)?.source).toBe(source);
});

it.each([0, 1])("maps and edits only banner argument %i when both spellings match", (index) => {
  const word = "Echo";
  const call = "\\banner{Echo}% keep this gap\n  {Echo}";
  const source = crlf(article(call, [face, banner, ""].join("\n")));
  const { projection } = project(source);
  const block = projection.blocks[0]!;
  expect(block.node.attrs?.layout?.kind).toBe("macroLayout");
  // Enter the layout, field and paragraph. Each preceding field encloses one paragraph.
  const at = 3 + index * (word.length + 4);
  const from = index === 0 ? source.indexOf(word) : source.lastIndexOf(word);
  const to = from + word.length;
  expect(latexVisualNodeSourceRange(block, at, at + word.length, projection.setup!)).toEqual({
    from,
    to,
    precise: true,
  });
  const saved = save(source, (doc) => {
    const field = doc.content![0]!.content![index]!;
    const text = walk(field).find((node) => node.type === "text")!;
    expect(text.text).toBe(word);
    text.text = "Changed";
  });
  expect(saved).toBe(source.slice(0, from) + "Changed" + source.slice(to));
  const reopened = project(saved!).projection.blocks[0]!.node;
  expect(reopened.attrs?.layout?.kind).toBe("macroLayout");
  expect(walk(reopened).flatMap((node) => node.text ?? [])).toEqual(
    index === 0 ? ["Changed", word] : [word, "Changed"],
  );
});

it.each([
  {
    reason: "the body redefines the helper before the call",
    definitions: face,
    before: String.raw`\renewcommand{\bannerface}[1]{Hidden}`,
  },
  {
    reason: "two helpers call each other",
    definitions: String.raw`\newcommand{\bannerface}[1]{\otherface{#1}}
\newcommand{\otherface}[1]{\bannerface{#1}}`,
  },
  {
    reason: "the helper takes an optional default",
    definitions: String.raw`\newcommand{\bannerface}[1][default]{\textbf{#1}}`,
  },
  {
    reason: "the helper's built-in textbf command has been redefined",
    definitions: face + "\n" + String.raw`\renewcommand{\textbf}[1]{#1}`,
  },
])("declines the banner layout when $reason", ({ definitions, before }) => {
  const body = [before, String.raw`\banner{Title}{Subtitle}`].filter(Boolean).join("\n\n");
  const { content } = project(article(body, [definitions, banner, ""].join("\n")));
  expect(walk(content).some((node) => node.attrs?.layout?.kind === "macroLayout")).toBe(false);
});
