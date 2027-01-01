import { expect, it } from "vite-plus/test";
import { latexVisualNodeSourceRange } from "./latexVisualDocument";
import { article, crlf, project, resave, save, walk } from "./latexVisualDocument.testkit";

const face = String.raw`\newcommand{\bannerface}[1]{\textbf{#1}}`;
const banner = String.raw`\newcommand{\banner}[2]{{\bannerface{#1}\par}{#2\par}}`;

it.each([0, 1])("maps and edits only banner argument %i when both spellings match", (index) => {
  const word = "Echo";
  const call = "\\banner{Echo}% keep this gap\n  {Echo}";
  const source = crlf(article(call, [face, banner, ""].join("\n")));
  const { projection } = project(source);
  const block = projection.blocks[0]!;
  expect(block.source).toBe(crlf(call));
  expect(block.node.attrs?.layout).toMatchObject({ kind: "macroLayout", role: "heading" });
  // `\textbf` reads its argument without `\long`; the group around the second takes paragraphs.
  expect(
    block.node.content?.map((field) => [field.attrs?.layout?.index, !!field.attrs?.layout?.short]),
  ).toEqual([
    [0, true],
    [1, false],
  ]);
  expect(resave(source, projection)?.source).toBe(source);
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
  // A second paragraph is a blank line, which only the second argument can hold.
  const split = save(source, (doc) => {
    const field = doc.content![0]!.content![index]!;
    field.content!.push({ type: "paragraph", content: [{ type: "text", text: "More" }] });
  });
  if (index === 0) expect(split).toBeNull();
  else expect(split).toBe(source.slice(0, to) + "\r\n\r\nMore" + source.slice(to));
});
