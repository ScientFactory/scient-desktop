import { applyDocumentSourcePatches, SourceText } from "@scientfactory/scient-document";
import { describe, expect, it } from "vitest";

import {
  carrySourcePatches,
  pierreForm,
  pierreLineEnding,
  pierrePosition,
  pierreText,
  sourceOffsetOfPierrePosition,
  sourcePatchesForPierreChanges,
  type PierreChange,
} from "./sourceLineEndings";

const edit = (source: string, changes: PierreChange[]) => {
  const patches = sourcePatchesForPierreChanges(SourceText.from(source), changes);
  if (patches === null) throw new Error("unmapped");
  return applyDocumentSourcePatches(source, patches);
};

describe("Pierre source changes", () => {
  it("keeps every untouched line ending of a mixed file", () => {
    // Pierre shows "one\ntwo\nthree\nfour"; "!" typed at the end of "two".
    expect(edit("one\r\ntwo\nthree\rfour", [{ start: 7, end: 7, text: "!" }])).toBe(
      "one\r\ntwo!\nthree\rfour",
    );
  });

  it("gives a typed line break the line ending of its line", () => {
    expect(edit("a\r\nb\nc", [{ start: 1, end: 1, text: "\n" }])).toBe("a\r\n\r\nb\nc");
    expect(edit("a\r\nb\nc", [{ start: 3, end: 3, text: "\n" }])).toBe("a\r\nb\n\nc");
  });

  it("deletes a whole CRLF as one line break", () => {
    expect(edit("a\r\nb\nc", [{ start: 1, end: 2, text: "" }])).toBe("ab\nc");
  });

  it("applies every change of one event against the text before it", () => {
    expect(
      edit("x\r\ny\nz", [
        { start: 0, end: 1, text: "X" },
        { start: 4, end: 5, text: "Z\n" },
      ]),
    ).toBe("X\r\ny\nZ\n");
  });

  it("refuses a change outside the shown source", () => {
    expect(
      sourcePatchesForPierreChanges(SourceText.from("a\nb"), [{ start: 9, end: 9, text: "x" }]),
    ).toBeNull();
  });

  it("carries an edit of the shown text into a newer one", () => {
    const carry = (start: number, end: number, replacement: string, newer: string) =>
      applyDocumentSourcePatches(
        newer,
        carrySourcePatches([{ start, end, replacement }], "one two", newer),
      );
    expect(carry(7, 7, "!", "zero one two")).toBe("zero one two!");
    expect(carry(7, 7, "!", "one two three")).toBe("one two three!");
    expect(carry(4, 7, "2", "one, two")).toBe("one, 2");
    // A word both of whose ends changed: the text composed inside it stays inside.
    expect(carry(5, 5, "你", "one \\textbf{two}")).toBe("one \\textbf{t你wo}");
    // The words it replaced are no longer there: both texts stay.
    expect(carry(4, 7, "2", "one six")).toBe("one six2");
  });

  it("writes Pierre's text with its one line ending", () => {
    expect(pierreText("a\r\nb\rc\n", "\r\n")).toBe("a\r\nb\r\nc\r\n");
    expect(pierreText("a\r\nb", "\n")).toBe("a\nb");
    expect(pierreLineEnding("a\r\nb\nc")).toBe("\r\n");
    expect(pierreLineEnding("abc")).toBe("\n");
    // Pierre writes the first line ending of the text it holds, so a uniform source stays itself.
    expect(pierreForm("a\nb\n")).toBe("a\nb\n");
    expect(pierreForm("a\r\nb\nc")).toBe("a\r\nb\r\nc");
    expect(pierreForm("a\nb\r\nc")).toBe("a\nb\nc");
  });

  it("converts between source offsets and Pierre positions", () => {
    const text = SourceText.from("ab\r\n😀c\rd");
    expect(pierrePosition(text, 6)).toEqual({ line: 1, character: 2 });
    expect(sourceOffsetOfPierrePosition(text, { line: 1, character: 2 })).toBe(6);
    expect(sourceOffsetOfPierrePosition(text, { line: 2, character: 1 })).toBe(9);
    expect(sourceOffsetOfPierrePosition(text, { line: 0, character: 3 })).toBeNull();
    expect(sourceOffsetOfPierrePosition(text, { line: 3, character: 0 })).toBeNull();
  });
});
