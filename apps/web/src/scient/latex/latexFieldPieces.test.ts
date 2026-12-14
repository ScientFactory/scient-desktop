import { describe, expect, it } from "vite-plus/test";
import {
  latexFieldPieces,
  latexFieldPiecesEdit,
  latexFieldPrintedText,
  type LatexFieldPiece,
} from "./latexFieldPieces";
import { escapeText, metadataText } from "./latexVisualDocument";

// A declared field is its text runs and, between them, locked pieces shown as written or as
// their fixed print. Each run is an exact range of the argument: typing changes only its bytes.

const reading = (field: string, documentClass = "article") => ({
  own: new Set<string>(),
  plain: metadataText,
  escape: escapeText,
  documentClass,
  field,
});
const field = (text: string): LatexFieldPiece => ({ text, editable: true });
const locked = (text: string): LatexFieldPiece => ({ text, editable: false });

/**
 * Types `next` into the text field that shows `shown` (or the piece at that place), as the view
 * does, and returns the argument after the write, or null when it is refused. A write is
 * accepted only when the argument then prints what was typed.
 */
function type(
  value: string,
  shown: string | number,
  next: string,
  field = "author",
  documentClass = "article",
) {
  const read = reading(field, documentClass);
  const before = latexFieldPieces(value, read);
  const at =
    typeof shown === "number"
      ? shown
      : before.findIndex((piece) => piece.editable && piece.text === shown);
  expect(before[at]?.editable, `${value} has a field showing "${shown}"`).toBe(true);
  const after = before.map((piece, index) => (index === at ? { ...piece, text: next } : piece));
  const edit = latexFieldPiecesEdit(value, read, before, after);
  if (!edit) return null;
  const written = value.slice(0, edit.from) + edit.text + value.slice(edit.to);
  expect(latexFieldPrintedText(latexFieldPieces(written, read))).toBe(latexFieldPrintedText(after));
  return written;
}

describe("field boundaries", () => {
  // Each boundary: the argument, the class, the field and the text field's text.
  const boundaries = [
    ["two spaces at the end", "Ann  ", "article", "author", "Ann "],
    ["a line ending at the end", "Ann\n", "article", "author", "Ann "],
    ["a line ending in a REVTeX address", "Lab\n", "revtex4-2", "affiliation", "Lab "],
    ["spaces at the start", "  Ann", "article", "author", " Ann"],
    ["a note after the name", "Ann\\thanks{G}", "article", "author", "Ann"],
    [
      "a name between two notes",
      "Ann\\thanks{Grant}Bob\\thanks{Other}",
      "article",
      "author",
      "Bob",
    ],
    [
      "a name between an author break and a mark",
      "Ann\\inst{1} \\and Bob\\inst{2}",
      "llncs",
      "author",
      "Bob",
    ],
    ["a name before an author break", "Ann \\and Bob", "article", "author", "Ann"],
    ["text before a spaced line break", "A\\\\[2pt]Study", "article", "title", "A"],
    ["text after a spaced line break", "A\\\\[2pt]Study", "article", "title", "Study"],
    ["text after a line break and indentation", "A\\\\\n  B", "article", "title", "B"],
  ] as const;
  const writes: Record<string, readonly [string, string, string, string, string]> = {
    // Inserted after the field's whole run of source, spaces and line endings included.
    "two spaces at the end": ["Ann  X", "", "Ann   ", "Ann    ", "XAnn  "],
    "a line ending at the end": ["Ann\nX", "", "Ann\n ", "Ann\n  ", "XAnn\n"],
    "a line ending in a REVTeX address": ["Lab\nX", "", "Lab\n ", "Lab\n  ", "XLab\n"],
    // Typed before the shown space, text goes before the run it stands for.
    "spaces at the start": ["  AnnX", "", "  Ann ", "  Ann  ", "X  Ann"],
    "a note after the name": [
      "AnnX\\thanks{G}",
      "\\thanks{G}",
      "Ann \\thanks{G}",
      "Ann  \\thanks{G}",
      "XAnn\\thanks{G}",
    ],
    "a name between two notes": [
      "Ann\\thanks{Grant}BobX\\thanks{Other}",
      "Ann\\thanks{Grant}\\thanks{Other}",
      "Ann\\thanks{Grant}Bob \\thanks{Other}",
      "Ann\\thanks{Grant}Bob  \\thanks{Other}",
      "Ann\\thanks{Grant}XBob\\thanks{Other}",
    ],
    "a name between an author break and a mark": [
      "Ann\\inst{1} \\and BobX\\inst{2}",
      "Ann\\inst{1} \\and \\inst{2}",
      "Ann\\inst{1} \\and Bob \\inst{2}",
      "Ann\\inst{1} \\and Bob  \\inst{2}",
      "Ann\\inst{1} \\and XBob\\inst{2}",
    ],
    // The space before an author break prints nothing; typing at the name's end goes before it.
    "a name before an author break": [
      "AnnX \\and Bob",
      " \\and Bob",
      "Ann  \\and Bob",
      "Ann   \\and Bob",
      "XAnn \\and Bob",
    ],
    "text before a spaced line break": [
      "AX\\\\[2pt]Study",
      "\\\\[2pt]Study",
      "A \\\\[2pt]Study",
      "A  \\\\[2pt]Study",
      "XA\\\\[2pt]Study",
    ],
    "text after a spaced line break": [
      "A\\\\[2pt]StudyX",
      "A\\\\[2pt]",
      "A\\\\[2pt]Study ",
      "A\\\\[2pt]Study  ",
      "A\\\\[2pt]XStudy",
    ],
    "text after a line break and indentation": [
      "A\\\\\n  BX",
      "A\\\\\n  ",
      "A\\\\\n  B ",
      "A\\\\\n  B  ",
      "A\\\\\n  XB",
    ],
  };
  it.each(boundaries)(
    "writes only the typed bytes at %s",
    (name, value, documentClass, fieldName, shown) => {
      {
        const [append, clear, space, spaces, prepend] = writes[name]!;
        const at = (next: string) => type(value, shown, next, fieldName, documentClass);
        expect(at(`${shown}X`)).toBe(append);
        expect(at("")).toBe(clear);
        expect(at(`${shown} `)).toBe(space);
        expect(at(`${shown}  `)).toBe(spaces);
        expect(at(`X${shown}`)).toBe(prepend);
        // A cleared field stays a field where it stood, and filling it writes the text back.
        const place = latexFieldPieces(value, reading(fieldName, documentClass)).findIndex(
          (piece) => piece.editable && piece.text === shown,
        );
        const refilled = type(clear, place, shown, fieldName, documentClass);
        expect(refilled).not.toBeNull();
        expect(
          latexFieldPrintedText(latexFieldPieces(refilled!, reading(fieldName, documentClass))),
        ).toBe(latexFieldPrintedText(latexFieldPieces(value, reading(fieldName, documentClass))));
      }
    },
  );

  it("never writes a line break typed inside a field", () => {
    expect(type("A\\\\B", "B", "B\nC", "title")).toBeNull();
  });

  it("ends a command's name before a letter typed right after it", () => {
    expect(type("The \\LaTeX", "", "X", "title")).toBe("The \\LaTeX{}X");
  });

  it("ends a command's name before a digit typed right after it", () => {
    expect(type("The \\LaTeX", "", "2", "title")).toBe("The \\LaTeX{}2");
    expect(latexFieldPieces("The \\LaTeX{}2", reading("title")).at(-1)).toEqual({
      text: "2",
      editable: true,
    });
  });
});

describe("field pieces", () => {
  const pieces = (value: string, fieldName = "author", documentClass = "article") =>
    latexFieldPieces(value, reading(fieldName, documentClass));

  it("keeps an empty field between neighbouring locked pieces", () => {
    expect(pieces("Ann\\inst{1} \\and \\inst{2}", "author", "llncs")).toEqual([
      field("Ann"),
      locked("¹"),
      field(""),
      locked("\n"),
      field(""),
      locked("²"),
      field(""),
    ]);
    expect(pieces("Ann. \\thanks{G}")).toEqual([field("Ann. "), locked("\\thanks{G}"), field("")]);
  });

  it("locks a line break with its spacing as one piece and keeps both sides fields", () => {
    expect(pieces("A\\\\[2pt]Study", "title")).toEqual([
      field("A"),
      locked("\\\\[2pt]"),
      field("Study"),
    ]);
    expect(pieces("Ann\\\\*[2pt] Lab")).toEqual([
      field("Ann"),
      locked("\\\\*[2pt] "),
      field("Lab"),
    ]);
  });

  it("draws only the fixed prints and shows every other command as written", () => {
    expect(pieces("O(2\\textsuperscript{n})", "title")).toEqual([
      field("O(2"),
      locked("\\textsuperscript{n}"),
      field(")"),
    ]);
    expect(pieces("The \\LaTeX\\ Way", "title")).toEqual([
      field("The "),
      locked("LaTeX"),
      field(" Way"),
    ]);
    expect(pieces("Ann\\inst{1,2} \\and Bo\\inst{a}", "author", "llncs")).toEqual([
      field("Ann"),
      locked("¹˒²"),
      field(""),
      locked("\n"),
      field("Bo"),
      locked("\\inst{a}"),
      field(""),
    ]);
    expect(pieces("Ann \\AND Bo")).toEqual([field("Ann "), locked("\\AND "), field("Bo")]);
    expect(pieces("ECG \\sep calibration", "keywords", "elsarticle")).toEqual([
      field("ECG"),
      locked(", "),
      field("calibration"),
    ]);
    expect(pieces("planning \\and grounding", "keywords", "llncs")).toEqual([
      field("planning "),
      locked("\\and "),
      field("grounding"),
    ]);
  });
});
