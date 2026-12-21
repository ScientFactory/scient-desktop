import { describe, expect, it } from "vite-plus/test";

import {
  alignFieldText,
  captionFieldSourceOffsets,
  fieldOffsetForSourceOffset,
  fieldText,
  mathFieldSourceOffsets,
  withLineEndsOf,
} from "./nestedFieldSource";

/** The offsets for the equation written as `equation`, its first occurrence from `after`. */
function offsetsAt(source: string, equation: string, tex: string, after = 0) {
  const from = source.indexOf(equation, after);
  return { from, offsets: mathFieldSourceOffsets(source, from, from + equation.length, tex) };
}

describe("equation TeX in its source", () => {
  it("maps inline TeX between single dollars, inside Hebrew text", () => {
    const source = "הנוסחה $a^2 + b^2 = c^2$ נכונה";
    const { from, offsets } = offsetsAt(source, "$a^2 + b^2 = c^2$", "a^2 + b^2 = c^2");
    expect(offsets).not.toBeNull();
    expect(offsets![0]).toBe(from + 1);
    expect(offsets![9]).toBe(from + 10);
    expect(offsets!.at(-1)).toBe(from + 16);
  });

  it("maps backslash delimiters and display dollars on their own lines", () => {
    const inline = "See \\(x+1\\) here.";
    expect(offsetsAt(inline, "\\(x+1\\)", "x+1").offsets).toEqual([6, 7, 8, 9]);
    const bracket = "\\[\ny = 2\n\\]\n";
    expect(mathFieldSourceOffsets(bracket, 0, bracket.length, "y = 2")?.[0]).toBe(3);
    const display = "$$\nE = mc^2\n$$\n\n";
    const offsets = mathFieldSourceOffsets(display, 0, display.length, "E = mc^2");
    expect(offsets?.[0]).toBe(3);
    expect(offsets?.at(-1)).toBe(11);
  });

  it("counts a CRLF line end as one TeX newline", () => {
    const source = "$$\r\na \\\\\r\nb\r\n$$\r\n";
    const offsets = mathFieldSourceOffsets(source, 0, source.length, "a \\\\\nb");
    expect(offsets).toEqual([4, 5, 6, 7, 8, 10, 11]);
    // Between the CR and the LF: before that line end.
    expect(fieldOffsetForSourceOffset(offsets!, 9)).toBe(4);
  });

  it("maps each of two identical equations by its own span", () => {
    const source = "First $x$ then $x$.";
    const second = source.indexOf("$x$", 8);
    expect(mathFieldSourceOffsets(source, second, second + 3, "x")).toEqual([
      second + 1,
      second + 2,
    ]);
  });

  it("gives up where the source holds more than the TeX shows", () => {
    // A quoted display equation: the continued line carries a `> ` the TeX does not.
    const quoted = "> $$\n> a\n> b\n> $$";
    expect(mathFieldSourceOffsets(quoted, 2, quoted.length, "a\nb")).toBeNull();
    // Not the TeX the editor holds (a field ahead of the document).
    expect(mathFieldSourceOffsets("$a+b$", 0, 5, "a+bz")).toBeNull();
    expect(mathFieldSourceOffsets("plain", 0, 5, "plain")).toBeNull();
  });

  it("clamps source offsets in the delimiters to the TeX's ends", () => {
    const offsets = mathFieldSourceOffsets("$$x$$", 0, 5, "x")!;
    expect(fieldOffsetForSourceOffset(offsets, 1)).toBe(0);
    expect(fieldOffsetForSourceOffset(offsets, 3)).toBe(1);
    expect(fieldOffsetForSourceOffset(offsets, 4)).toBe(1);
  });
});

describe("caption titles in their source", () => {
  it("maps a title in double quotes, single quotes or parentheses", () => {
    const double = 'See ![A](p.png "Cap here") now';
    const end = double.indexOf(" now");
    expect(captionFieldSourceOffsets(double, 4, end, "Cap here")?.[0]).toBe(double.indexOf("Cap"));
    const single = "![A](p.png 'Single')";
    expect(captionFieldSourceOffsets(single, 0, single.length, "Single")?.[0]).toBe(12);
    const paren = "![A](p.png (Paren))";
    expect(captionFieldSourceOffsets(paren, 0, paren.length, "Paren")).toEqual([
      12, 13, 14, 15, 16, 17,
    ]);
    // A quote of the other kind inside the title is plain text.
    const mixed = `![A](p.png 'say "hi"')`;
    expect(captionFieldSourceOffsets(mixed, 0, mixed.length, 'say "hi"')?.[0]).toBe(12);
  });

  it("maps a caption written across CRLF lines", () => {
    const source = '![A](p.png "one\r\ntwo")';
    expect(captionFieldSourceOffsets(source, 0, source.length, "one\ntwo")).toEqual([
      12, 13, 14, 15, 17, 18, 19, 20,
    ]);
  });

  it("gives up on escapes, entities, references and missing titles", () => {
    const escaped = '![A](p.png "Esc \\" q")';
    expect(captionFieldSourceOffsets(escaped, 0, escaped.length, 'Esc " q')).toBeNull();
    const entity = '![A](p.png "a &amp; b")';
    expect(captionFieldSourceOffsets(entity, 0, entity.length, "a & b")).toBeNull();
    expect(captionFieldSourceOffsets("![A][ref]", 0, 9, "Ref title")).toBeNull();
    const untitled = "![A](p.png)";
    expect(captionFieldSourceOffsets(untitled, 0, untitled.length, "p.png")).toBeNull();
    // The destination's tail is not a title: no space before the quote.
    const glued = '![A](p"x")';
    expect(captionFieldSourceOffsets(glued, 0, glued.length, "x")).toBeNull();
  });
});

describe("field text and line ends", () => {
  it("aligns code between boundaries the parser gives, CRLF as one LF", () => {
    const source = "```js\r\nlet a;\r\nb();\r\n```";
    expect(alignFieldText(source, 7, 19, "let a;\nb();")).toEqual([
      7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19,
    ]);
    expect(alignFieldText(source, 7, 19, "let a;\nb()")).toBeNull();
  });

  it("shows LF and writes back the original's CRLF", () => {
    expect(fieldText("a\r\nb\rc")).toBe("a\nb\nc");
    expect(withLineEndsOf("a\nbz", "a\r\nb")).toBe("a\r\nbz");
    expect(withLineEndsOf("a\nbz", "a\nb")).toBe("a\nbz");
    // Mixed line ends: the field's value as entered.
    expect(withLineEndsOf("a\nb\nc", "a\r\nb\nc")).toBe("a\nb\nc");
    expect(withLineEndsOf("ab", "a")).toBe("ab");
  });
});
