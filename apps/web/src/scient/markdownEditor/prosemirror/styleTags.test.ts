/**
 * Underline, subscript, superscript and small caps in the Markdown editor: the exact HTML forms
 * read and written, the commands, and the source left untouched around them.
 */
import { TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vite-plus/test";
import { runScientMarkdownCommand, type ScientMarkdownCommand } from "./commands";
import { ScientProseMirrorSession } from "./session";

function open(source: string) {
  return new ScientProseMirrorSession({ source, revision: "r0" });
}

/** Select the text of the first paragraph between two text offsets. */
function select(session: ScientProseMirrorSession, from: number, to: number) {
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, 1 + from, 1 + to)),
    "user",
  );
}

function run(session: ScientProseMirrorSession, command: ScientMarkdownCommand) {
  runScientMarkdownCommand(command, session.state, (tr) => session.applyTransaction(tr, "user"));
}

function markedText(session: ScientProseMirrorSession, markName: string) {
  const found: string[] = [];
  session.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === markName)) {
      found.push(node.text ?? "");
    }
  });
  return found;
}

const SMALL_CAPS = '<span style="font-variant:small-caps">';

describe("Markdown style tags", () => {
  it("reads the four exact forms as marks", () => {
    const session = open(`a <u>b</u> H<sub>2</sub>O 10<sup>3</sup> ${SMALL_CAPS}Smith</span>\n`);
    expect(markedText(session, "underline")).toEqual(["b"]);
    expect(markedText(session, "subscript")).toEqual(["2"]);
    expect(markedText(session, "superscript")).toEqual(["3"]);
    expect(markedText(session, "small_caps")).toEqual(["Smith"]);
  });

  it.each([
    "<U>x</U>",
    '<u class="a">x</u>',
    "<ins>x</ins>",
    "<u>unclosed",
    "stray </sub> close",
    '<span style="font-variant: small-caps">x</span>',
    '<span style="font-variant:small-caps;color:red">x</span>',
    "<u>x `</u>` y</u>",
  ])("leaves other HTML as source: %s", (source) => {
    const session = open(`${source}\n`);
    for (const mark of ["underline", "subscript", "superscript", "small_caps"])
      expect(markedText(session, mark)).toEqual([]);
    expect(session.session.draftSource).toBe(`${source}\n`);
  });

  it.each([
    "a <u>x <u>y</u> z</u>\n",
    "<sup>a<sub>b</sub>c</sup>\n",
    "<u>a *b</u> c* z\n",
    '<u>a <b title="</u>">t</b> c</u> d\n',
    // The formula holds the first `</u>`; the editor does not read this `$…$` as math.
    "a <u>f $\\text{</u>}y$ g</u> end\n",
    "a *x <u>a* b *c</u> y* end\n",
    "a <u>b <u-widget>c</u-widget> d</u> end\n",
  ])("keeps a paragraph as source when a tag pair cannot be read faithfully: %s", (source) => {
    const session = open(`${source}\nnext\n`);
    expect(session.state.doc.firstChild!.type.name).toBe("raw_block");
    session.applyTransaction(
      session.state.tr.insertText("!", session.state.doc.content.size - 1),
      "user",
    );
    expect(session.session.draftSource).toBe(`${source}\nnext!\n`);
  });

  it("keeps the spaces a tag holds when the paragraph is edited", () => {
    const session = open("a<u> b</u> end\n");
    select(session, 0, 1);
    run(session, "bold");
    expect(session.session.draftSource).toBe("**a**<u> b</u> end\n");
    expect(markedText(open(session.session.draftSource), "underline")).toEqual([" b"]);
  });

  it("underlines a selection across bold as one tag", () => {
    const session = open("a **two** three\n");
    select(session, 0, 11);
    run(session, "underline");
    expect(session.session.draftSource).toBe("<u>a **two** three</u>\n");
    expect(markedText(open(session.session.draftSource), "underline").join("")).toBe("a two three");
  });

  it("keeps a paragraph with an unclosed tag as rich text", () => {
    const session = open("a <u>b c\n");
    expect(session.state.doc.firstChild!.type.name).toBe("paragraph");
    expect(markedText(session, "underline")).toEqual([]);
  });

  it("keeps the whole pair literal in a list item, inner tag included", () => {
    const source = "- <sup>a<sub>b</sub>c</sup>\n";
    const session = open(source);
    expect(markedText(session, "subscript")).toEqual([]);
    expect(session.session.draftSource).toBe(source);
  });

  it.each([
    ["p < 0.05", "<u>p \\< 0.05</u>\n"],
    ["use the ` key", "<u>use the \\` key</u>\n"],
  ])("underlines text the writer escapes: %s", (text, written) => {
    const session = open(`${text}\n`);
    select(session, 0, text.length);
    run(session, "underline");
    expect(session.session.draftSource).toBe(written);
    expect(markedText(open(written), "underline")).toEqual([text]);
  });

  it("keeps an escaped style tag pair byte for byte when another paragraph changes", () => {
    const source = "<u>p \\< 0.05</u> and <u>use the \\` key</u>\n\nx\n";
    const session = open(source);
    session.applyTransaction(
      session.state.tr.insertText("y", session.state.doc.content.size - 1),
      "user",
    );
    expect(session.session.draftSource).toBe(source.replace("x\n", "xy\n"));
  });

  it.each(["2*3 x", "~5 x", "_a x", "[x y", "f(x](y"])(
    "reads its own underline back around characters Markdown treats as syntax: %s",
    (text) => {
      const session = open(`${text}\n`);
      select(session, 0, text.length);
      run(session, "underline");
      expect(markedText(open(session.session.draftSource), "underline").join("")).toBe(text);
    },
  );

  it("never puts a style tag mark on code, even when added directly as a paste would", () => {
    const session = open("a `code` b\n");
    const underline = session.state.schema.marks.underline!.create();
    session.applyTransaction(session.state.tr.addMark(1, 9, underline), "user");
    expect(markedText(session, "code")).toEqual(["code"]);
    // The live document drops style marks from whitespace at a style change, as the file does.
    expect(markedText(session, "underline")).toEqual(["a", "b"]);
    expect(session.session.draftSource).toBe("<u>a</u> `code` <u>b</u>\n");
  });

  it.each([
    ["underline", "<u>two</u>"],
    ["subscript", "<sub>two</sub>"],
    ["superscript", "<sup>two</sup>"],
    ["small-caps", `${SMALL_CAPS}two</span>`],
  ] as const)("applies and removes %s on a selection, writing the exact form", (command, tag) => {
    const session = open("one two three\n");
    select(session, 3, 8);
    run(session, command);
    expect(session.session.draftSource).toBe(`one ${tag} three\n`);
    expect(open(session.session.draftSource).session.draftSource).toBe(`one ${tag} three\n`);
    run(session, command);
    expect(session.session.draftSource).toBe("one two three\n");
  });

  it("replaces superscript with subscript, as Word does", () => {
    const session = open("x2\n");
    select(session, 1, 2);
    run(session, "superscript");
    run(session, "subscript");
    expect(session.session.draftSource).toBe("x<sub>2</sub>\n");
  });

  it("combines with bold and a font size, and reads the result back the same", () => {
    const session = open("one two three\n");
    select(session, 4, 7);
    run(session, "bold");
    run(session, "underline");
    run(session, "font-size-14");
    const written = session.session.draftSource;
    expect(written).toContain("<u>");
    expect(written).toContain("**");
    const reopened = open(written);
    expect(markedText(reopened, "underline")).toEqual(["two"]);
    expect(markedText(reopened, "strong")).toEqual(["two"]);
    expect(markedText(reopened, "font_size")).toEqual(["two"]);
    expect(reopened.session.draftSource).toBe(written);
  });

  it("skips inline code, which the file cannot wrap in a tag", () => {
    const session = open("a `code` b\n");
    select(session, 0, 8);
    run(session, "underline");
    expect(session.session.draftSource).toBe("<u>a</u> `code` <u>b</u>\n");
  });

  it("drops the style tags when the text becomes inline code", () => {
    const session = open("a <u>b</u> c\n");
    select(session, 2, 3);
    run(session, "inline-code");
    expect(session.session.draftSource).toBe("a `b` c\n");
  });

  it("removes the style tags with Clear formatting", () => {
    const session = open(`<u>a</u> <sup>b</sup> ${SMALL_CAPS}c</span>\n`);
    select(session, 0, 5);
    run(session, "clear-formatting");
    expect(session.session.draftSource).toBe("a b c\n");
  });

  it("keeps a style inside a list item and a table cell", () => {
    const source = "- H<sub>2</sub>O\n\n| a |\n| - |\n| <u>b</u> |\n";
    const session = open(source);
    expect(markedText(session, "subscript")).toEqual(["2"]);
    expect(markedText(session, "underline")).toEqual(["b"]);
    expect(session.session.draftSource).toBe(source);
  });

  it("styles Hebrew text the same way", () => {
    const session = open("שלום עולם\n");
    select(session, 5, 9);
    run(session, "underline");
    expect(session.session.draftSource).toBe("שלום <u>עולם</u>\n");
  });
});

describe("Style tags are written outside bold and italic, inside size tags and links", () => {
  const SIZE = '<span style="font-size:14pt">';
  it.each([
    ["unbel<u>iev</u>able", 2, 8, "bold", "un**bel**<u>**iev**</u>able"],
    ["unbel<sup>iev</sup>able", 2, 8, "italic", "un*bel*<sup>*iev*</sup>able"],
    ["un**believ**able", 4, 7, "underline", "un**be**<u>**lie**</u>**v**able"],
    ["un*believ*able", 4, 7, "small-caps", `un*be*${SMALL_CAPS}*lie*</span>*v*able`],
    ["**H2O**", 1, 2, "subscript", "**H**<sub>**2**</sub>**O**"],
    [`un${SIZE}believ</span>able`, 4, 6, "superscript", `un${SIZE}be<sup>li</sup>ev</span>able`],
    ["[abc](https://x.example)", 1, 2, "underline", "[a<u>b</u>c](https://x.example)"],
  ] as const)("in %s", (source, from, to, command, expected) => {
    const session = open(`${source}\n`);
    select(session, from, to);
    run(session, command);
    expect(session.pendingWriteback).toBeNull();
    expect(session.session.draftSource).toBe(`${expected}\n`);
  });

  it("writes a size tag outside an underline", () => {
    const session = open("a <u>bcd</u> e\n");
    select(session, 3, 4);
    run(session, "font-size-14");
    expect(session.session.draftSource).toBe(`a <u>b</u>${SIZE}<u>c</u></span><u>d</u> e\n`);
  });
});
