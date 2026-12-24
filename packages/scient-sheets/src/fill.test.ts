import { describe, expect, it } from "vite-plus/test";

import { custom, fillLine, type FillCell, general, parseDelimited } from "./index.ts";

const number = (value: number, format = general): FillCell => ({
  value: { kind: "number", value },
  format,
});
const text = (value: string): FillCell => ({ value: { kind: "text", value }, format: general });
const date = custom("d mmm yyyy");

function filled(source: readonly FillCell[], count: number, options = {}) {
  return fillLine(source, count, options).map((one) => {
    const value = one.kind === "next" ? one.value : source[one.from]?.value;
    return value && "value" in value ? value.value : undefined;
  });
}

describe("fill", () => {
  it("continues equal steps", () => {
    expect(filled([number(1), number(2)], 3)).toEqual([3, 4, 5]);
    expect(filled([number(10), number(8)], 3)).toEqual([6, 4, 2]);
    expect(filled([number(0.1), number(0.2)], 3)).toEqual([0.3, 0.4, 0.5]);
    expect(filled([number(1), number(2)], 2, { backwards: true })).toEqual([0, -1]);
  });

  it("copies when there is no pattern", () => {
    expect(filled([number(1)], 2)).toEqual([1, 1]);
    expect(filled([text("BRCA1")], 2)).toEqual(["BRCA1", "BRCA1"]);
    expect(filled([number(1), number(2), number(5)], 4)).toEqual([1, 2, 5, 1]);
    expect(filled([number(7), number(7)], 2)).toEqual([7, 7]);
    expect(filled([text("a"), text("b")], 3, { backwards: true })).toEqual(["b", "a", "b"]);
  });

  it("continues codes and keeps their zeros", () => {
    expect(filled([text("S001"), text("S002")], 2)).toEqual(["S003", "S004"]);
    expect(filled([text("S098"), text("S099")], 2)).toEqual(["S100", "S101"]);
    expect(filled([text("00009"), text("00010")], 1)).toEqual(["00011"]);
    expect(filled([text("P-9"), text("P-10")], 1)).toEqual(["P-11"]);
    expect(filled([text("BRCA1"), text("BRCA2")], 1)).toEqual(["BRCA3"]);
    expect(filled([text("BRCA1"), text("TP53")], 2)).toEqual(["BRCA1", "TP53"]);
  });

  it("changes on request", () => {
    expect(filled([number(1)], 2, { how: "series" })).toEqual([2, 3]);
    expect(filled([number(1), number(2)], 2, { how: "copy" })).toEqual([1, 2]);
  });

  it("dates go on by day, week or month", () => {
    // 31 Jan, 28 Feb, 31 Mar 2026.
    expect(filled([number(46053, date), number(46081, date)], 2)).toEqual([46112, 46142]);
    expect(filled([number(46085, date), number(46092, date)], 2)).toEqual([46099, 46106]);
    expect(filled([number(46085, date)], 2)).toEqual([46085, 46085]);
  });
});

describe("copied cells and CSV", () => {
  it("reads quotes, line breaks and separators inside fields", () => {
    expect(parseDelimited('a\tb\r\n"x\ny"\t"say ""hi"""\r\n')).toEqual([
      ["a", "b"],
      ["x\ny", 'say "hi"'],
    ]);
    expect(parseDelimited('id;name\n1;"Cohen; Levi"\n')).toEqual([
      ["id", "name"],
      ["1", "Cohen; Levi"],
    ]);
  });

  it("does not take a decimal comma for a separator", () => {
    expect(parseDelimited("a;b\n1,5;2,5\n3,5;4,5")).toEqual([
      ["a", "b"],
      ["1,5", "2,5"],
      ["3,5", "4,5"],
    ]);
  });

  it("keeps empty cells and rows, and a quote that is only a character", () => {
    expect(parseDelimited("a\t\n\t\nb\tc", "\t")).toEqual([
      ["a", ""],
      ["", ""],
      ["b", "c"],
    ]);
    expect(parseDelimited('5" pipe\t"half', "\t")).toEqual([['5" pipe', '"half']]);
    expect(parseDelimited("\ufeffid,x\n1,2")).toEqual([
      ["id", "x"],
      ["1", "2"],
    ]);
  });
});
