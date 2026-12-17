import { describe, expect, it } from "vite-plus/test";
import {
  latexFieldPieces,
  latexFieldPiecesEdit,
  latexFieldPrintedText,
  type LatexFieldPiece,
} from "./latexFieldPieces";
import { typedPiece } from "./latexTitleBlock.testkit";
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
  const after = before.map((piece, index) => (index === at ? typedPiece(piece, next) : piece));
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

  // Round 7, decision 4: a typed line break is `\\` in a title or byline, a space elsewhere.
  it("writes a line break typed in a title as a break between two fields", () => {
    expect(type("Long title", "Long title", "Long\ntitle", "title")).toBe("Long\\\\title");
    expect(latexFieldPieces("Long\\\\title", reading("title"))).toEqual([
      field("Long"),
      locked("\n"),
      field("title"),
    ]);
    expect(type("A\\\\B", "B", "B\n[C]", "author")).toBe("A\\\\B\\\\{}[C]");
    // Elsewhere a typed line end is a space.
    const read = reading("keywords");
    const before = latexFieldPieces("x,y", read);
    expect(latexFieldPiecesEdit("x,y", read, before, [typedPiece(before[0]!, "x,\ny")])).toEqual({
      from: 2,
      to: 2,
      text: " ",
    });
  });

  it("ends a command's name before a letter typed right after it", () => {
    expect(type("The \\LaTeX", "", "X", "title")).toBe("The \\LaTeX{}X");
  });

  // Round 7, decision 2: a digit ends a command's name; only a letter or a space needs a group.
  it("writes a digit right after a command's name as it is", () => {
    expect(type("The \\LaTeX", "", "2", "title")).toBe("The \\LaTeX2");
    expect(latexFieldPieces("The \\LaTeX2", reading("title")).at(-1)).toEqual({
      text: "2",
      editable: true,
    });
  });
});

// Round 7, decision 2: the spaces or empty group that end a bare command's name are the
// command's; the writer adds a group where typed text would join or be skipped as that end.
describe("text beside a bare command", () => {
  it("saves text typed after \\today, ending the name only where TeX needs it", () => {
    expect(latexFieldPieces("\\today", reading("date"))).toEqual([
      field(""),
      locked("\\today"),
      field(""),
    ]);
    expect(type("\\today", 2, ", Paris", "date")).toBe("\\today, Paris");
    expect(type("\\today", 2, "X", "date")).toBe("\\today{}X");
    expect(type("\\today", 2, " Paris", "date")).toBe("\\today{} Paris");
  });

  it("saves a word or one space typed after a logo", () => {
    expect(type("A \\LaTeX", 2, " Guide", "title")).toBe("A \\LaTeX{} Guide");
    expect(type("A \\LaTeX", 2, " ", "title")).toBe("A \\LaTeX{} ");
  });

  it("keeps a command's end when the text after it is cleared, and fills it again exactly", () => {
    expect(type("ECG \\sep 68T07", "68T07", "", "keywords")).toBe("ECG \\sep ");
    expect(type("ECG \\sep ", 2, "68T07", "keywords")).toBe("ECG \\sep 68T07");
    expect(type("\\today{}, Paris", ", Paris", "", "date")).toBe("\\today{}");
    expect(type("\\today, Paris", ", Paris", "", "date")).toBe("\\today");
    expect(type("\\today", 2, ", Paris", "date")).toBe("\\today, Paris");
  });

  it("ends the name when a deletion leaves a letter or a space after it", () => {
    expect(type("\\today, Paris", ", Paris", "Paris", "date")).toBe("\\today{}Paris");
    expect(type("\\today, Paris", ", Paris", " Paris", "date")).toBe("\\today{} Paris");
  });
});

// Round 7, decision 1: an edit is the input's changes, placed through the units its field showed.
describe("an input's own changes", () => {
  /**
   * Writes one input to the text field at `index`: the field showed `base`, and `same` are the
   * runs of it the new text `next` keeps. The argument after the write, or null.
   */
  function input(
    value: string,
    index: number,
    base: string,
    next: string,
    same: readonly (readonly [number, number, number])[],
    field = "author",
  ) {
    const read = reading(field);
    const before = latexFieldPieces(value, read);
    const after = before.map((piece, at) =>
      at === index ? { ...piece, text: next, edit: { base, same } } : piece,
    );
    const edit = latexFieldPiecesEdit(value, read, before, after);
    return edit && value.slice(0, edit.from) + edit.text + value.slice(edit.to);
  }

  it("deletes the text that was selected, not an equal spelling of it", () => {
    const value = 'M\u00fcller, M\\"uller';
    expect(latexFieldPieces(value, reading("author"))).toEqual([field("M\u00fcller, M\u00fcller")]);
    expect(input(value, 0, "M\u00fcller, M\u00fcller", "M\u00fcller", [[8, 0, 6]])).toBe(
      'M\\"uller',
    );
  });

  it("writes two changes of one input each where it stands, keeping what lies between", () => {
    const value = 'A M\\"uller\nStudy';
    const shown = "A M\u00fcller Study";
    expect(input(value, 0, shown, `X${shown}Y`, [[0, 1, shown.length]], "title")).toBe(
      `X${value}Y`,
    );
  });

  it("types after a space it saved without writing the space again", () => {
    const value = "Ann\\\\Bob";
    const spaced = input(value, 0, "Ann", "Ann ", [[0, 0, 3]])!;
    expect(spaced).toBe("Ann \\\\Bob");
    // The source reads Ann; the field still shows the space it typed.
    expect(latexFieldPieces(spaced, reading("author"))[0]).toEqual(field("Ann"));
    expect(input(spaced, 0, "Ann ", "Ann Lee", [[0, 0, 4]])).toBe("Ann Lee\\\\Bob");
    expect(input("Ann \\and Bo", 0, "Ann ", "Ann Lee ", [[0, 0, 4]])).toBe("Ann Lee \\and Bo");
  });

  it("types after a space it saved at a line's start, after a comment", () => {
    const value = "%% one\n%% two\nkey";
    const read = reading("keywords");
    expect(latexFieldPieces(value, read)).toEqual([
      field(""),
      locked(""),
      field(""),
      locked(""),
      field("key"),
    ]);
    const spaced = input(value, 2, "", " ", [], "keywords")!;
    expect(spaced).toBe("%% one\n %% two\nkey");
    expect(input(spaced, 2, " ", " Study", [[0, 0, 1]], "keywords")).toBe(
      "%% one\n Study%% two\nkey",
    );
  });

  it("keeps the spelling inside a brace when a selection crosses its edge", () => {
    expect(
      input('{M\\"uller} Smith', 0, "Müller Smith", "MülleSmith", [
        [0, 0, 5],
        [7, 5, 5],
      ]),
    ).toBe('{M\\"ulle}Smith');
    expect(
      input('Ann {M\\"uller}', 0, "Ann Müller", "Annüller", [
        [0, 0, 3],
        [5, 3, 5],
      ]),
    ).toBe('Ann{\\"uller}');
  });

  it("keeps the original whitespace after a live space before a break", () => {
    for (const gap of [" ", "\n", "\r\n  "]) {
      const original = "Ann" + gap + "\\\\Bob";
      const spaced = input(original, 0, "Ann", "Ann ", [[0, 0, 3]])!;
      expect(spaced).toBe("Ann " + gap + "\\\\Bob");
      const read = reading("author");
      const live = latexFieldPieces(spaced, read);
      live[0] = field("Ann ");
      const cleared = live.map((piece, at) => (at === 0 ? typedPiece(piece, "Ann") : piece));
      expect(latexFieldPiecesEdit(spaced, read, live, cleared)).toEqual({
        from: 3,
        to: 4,
        text: "",
      });
      expect(input(spaced, 0, "Ann ", "Ann Lee", [[0, 0, 4]])).toBe("Ann Lee" + gap + "\\\\Bob");
    }
  });

  it("deletes an extra live space without replacing the printed line end it touches", () => {
    const read = reading("title");
    const original = "Ann\r\n  Lee";
    const base = "Ann Lee";
    for (const [at, offset] of [
      [3, 3],
      [4, 7],
    ] as const) {
      const value = original.slice(0, offset) + " " + original.slice(offset);
      const live = {
        ...field("Ann  Lee"),
        edit: {
          base,
          same: [
            [0, 0, at],
            [at, at + 1, base.length - at],
          ] as const,
        },
      };
      const next = {
        ...field(base),
        edit: {
          base: live.text,
          same: [
            [0, 0, at],
            [at + 1, at, base.length - at],
          ] as const,
        },
      };
      expect(latexFieldPiecesEdit(value, read, [live], [next])).toEqual({
        from: offset,
        to: offset + 1,
        text: "",
      });
      // Without the previous input's kept space there is no proved byte to remove.
      expect(latexFieldPiecesEdit(value, read, [field(live.text)], [next])).toBeNull();
    }
  });

  it("refills the same place between line breaks or spaced separators", () => {
    for (const [value, name, text] of [
      ["ECG \\sep test \\sep Study", "keywords", "test"],
      ["Lab\\\\\nPittsburgh, USA \\\\mail", "author", "Pittsburgh, USA"],
    ] as const) {
      const clear = type(value, 2, "", name)!;
      expect(clear).toBe(value.replace(text, ""));
      expect(type(clear, 2, text, name)).toBe(value);
    }
  });

  it("writes a field the input did not describe whole, keeping its braces paired", () => {
    expect(input("{A}nn\\\\Bo", 0, "Ann", "Eve", [])).toBe("Eve\\\\Bo");
    expect(input("{A}nn\\\\Bo", 0, "Ann", "Annie", [[0, 0, 3]])).toBe("{A}nnie\\\\Bo");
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
