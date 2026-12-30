import { describe, expect, it } from "vite-plus/test";

import {
  blockEvidence,
  custom,
  excelWouldConvert,
  general,
  type NumberFormat,
  readTyped,
  type Reading,
  type ReadingContext,
  regionFromLocale,
} from "./index.ts";

// Expected results come from Excel's documentation and real identifiers, never from this code's output:
// DATEVALUE and "Excel specifications and limits" on support.microsoft.com, and the gene names and RIKEN clone IDs
// Excel is known to change (doi 10.1186/s13059-016-1044-7 and 10.1186/1471-2105-5-80).

const us = regionFromLocale("en-US");
const uk = regionFromLocale("en-GB");
const israel = regionFromLocale("he-IL");
const germany = regionFromLocale("de-DE");
const france = regionFromLocale("fr-FR");

function typed(input: string, context: Partial<ReadingContext> = {}): Reading {
  return readTyped(input, { region: us, apostrophe: true, year: 2026, ...context });
}

function pattern(reading: Reading): string | number | undefined {
  const format: NumberFormat | undefined = reading.format;
  return format?.kind === "custom" ? format.pattern : format?.id;
}

describe("identifiers stay exactly as typed", () => {
  it.each([
    ["00123", "leading zeros"],
    ["050-1234567", "phone number with a dash"],
    ["+972501234567", "international phone number"],
    ["2310009E13", "RIKEN clone"],
    ["1e5", "digits, E, digits"],
    ["1234567890123456", "16 digits"],
    ["89014103211118510720", "SIM number"],
    ["SEPT2", "gene"],
    ["MARCH1", "gene"],
    ["DEC1", "gene"],
    ["Oct4", "gene"],
    ["BRCA1", "gene"],
    ["1/2", "ratio"],
    ["2-5", "range"],
    ["1 1/2", "mixed fraction"],
    ["1:10", "dilution"],
    ["1:1000", "dilution"],
    ["2-5-26", "code that looks like a short date"],
    ["4MAR26", "batch"],
    ["1.2.3", "version"],
    ["978-3-16-148410-0", "ISBN-13 with dashes"],
    ["10-0001", "CAS-like number"],
    ["7732-18-5", "CAS number of water"],
    ["S-001", "sample code"],
    ["P1", "plate"],
    ["(5)", "brackets"],
    [" BRCA1 ", "spaces around it"],
    ["2026-03-04T10:00:00Z", "time zone, which a cell cannot hold"],
    ["2026-03-04T10:00:00+02:00", "time zone, which a cell cannot hold"],
    ["2026", "year is a number, checked below"],
  ])("%s (%s)", (input, what) => {
    const reading = typed(input);
    if (what.startsWith("year")) expect(reading.value).toEqual({ kind: "number", value: 2026 });
    else expect(reading.value).toEqual({ kind: "text", value: input });
  });

  it("marks text Excel would convert if it were entered again", () => {
    for (const input of [
      "00123",
      "2310009E13",
      "SEPT2",
      "MARCH1",
      "1/2",
      "2-5",
      "1:10",
      "=x",
      "+97250",
    ])
      expect(excelWouldConvert(input), input).toBe(true);
    for (const input of ["BRCA1", "Control", "S-001", "5 mg", "שלום", "MARCHF1"])
      expect(excelWouldConvert(input), input).toBe(false);
  });

  it("offers the number that was not made, showing what would be lost", () => {
    expect(typed("00123").others.map((one) => one.label)).toEqual(["123"]);
    expect(typed("2310009E13").others.map((one) => one.label)).toEqual(["2.310009E+19"]);
    expect(typed("1234567890123456789").others.map((one) => one.label)).toEqual([
      "1234567890123456800",
    ]);
  });

  it("offers the dates Excel would have made of short codes", () => {
    expect(typed("1/2").others.map((one) => one.label)).toEqual(["2 Jan 2026", "1 Feb 2026"]);
    expect(typed("1/2", { region: uk }).others[0]?.label).toBe("1 Feb 2026");
    expect(typed("SEPT2").others.map((one) => one.label)).toEqual(["2 Sep 2026"]);
  });

  it("an apostrophe says text while typing, and is a character in pasted data", () => {
    expect(typed("'123")).toMatchObject({ value: { kind: "text", value: "123" }, protect: true });
    expect(typed("'tis", { apostrophe: false }).value).toEqual({ kind: "text", value: "'tis" });
  });
});

describe("numbers", () => {
  it.each([
    ["5", 5, 0],
    ["-5", -5, 0],
    ["\u22125", -5, 0],
    ["+5", 5, 0],
    ["0", 0, 0],
    ["0.5", 0.5, 0],
    [".5", 0.5, 0],
    ["12.5", 12.5, 0],
    ["1.50", 1.5, "0.00"],
    ["1.5e-3", 0.0015, "0.0E+00"],
    ["6.02E+23", 6.02e23, "0.00E+00"],
    ["1E+05", 100000, "0E+00"],
    ["1,234,567", 1234567, "#,##0"],
    ["1,234.50", 1234.5, "#,##0.00"],
    ["9789651234567", 9789651234567, 1],
    ["123456789012345", 123456789012345, 1],
    ["12%", 0.12, "0%"],
    ["12.5%", 0.125, "0.0%"],
    ["$5", 5, '"$"#,##0'],
    ["$1,234.50", 1234.5, '"$"#,##0.00'],
    ["0.30000000000000004", 0.30000000000000004, 0],
  ])("%s in the United States", (input, value, format) => {
    const reading = typed(input);
    expect(reading.value).toEqual({ kind: "number", value });
    expect(pattern(reading)).toBe(format);
  });

  it.each([
    ["1,5", germany, 1.5],
    ["-0,25", germany, -0.25],
    ["1.234,5", germany, 1234.5],
    ["1.234.567", germany, 1234567],
    ["1,5e-3", germany, 0.0015],
    ["1.5e-3", germany, 0.0015],
    ["12,5 %", germany, 0.125],
    ["5 €", germany, 5],
    // Thousands apart by spaces of any kind.
    ["1 234,5", france, 1234.5],
    ["1\u00a0234,5", france, 1234.5],
    ["1\u202f234,5", france, 1234.5],
    ["12,34,567", regionFromLocale("en-IN"), 1234567],
    // With direction marks, as in numbers copied from Hebrew pages.
    ["\u200e-12.5\u200f", israel, -12.5],
  ])("%s elsewhere", (input, region, value) => {
    expect(typed(input, { region }).value).toEqual({ kind: "number", value });
  });

  it("a number written the way another region does stays text, one click from the number", () => {
    // Excel makes 15 of 1,5 in the United States, and 12 May of 12.5 in Germany.
    expect(typed("1,5")).toMatchObject({ as: "text", others: [{ value: { value: 1.5 } }] });
    expect(typed("12.5", { region: germany })).toMatchObject({
      as: "text",
      others: [{ value: { value: 12.5 } }],
    });
  });

  it("shows both readings of 1,234 and 1.234", () => {
    expect(typed("1,234")).toMatchObject({
      value: { value: 1234 },
      others: [{ value: { value: 1.234 } }, { value: { value: "1,234" } }],
    });
    expect(typed("1.234", { region: germany })).toMatchObject({
      value: { value: 1234 },
      others: [{ value: { value: 1.234 } }, { value: { value: "1.234" } }],
    });
    expect(typed("1.234").others).toEqual([]);
  });

  it.each([
    ["1.234e-3", 0.001234, 1.234],
    ["-1.234E+5", -123400, -123400000],
    ["1.234%", 12.34, 0.01234],
    ["$1.234", 1234, 1.234],
    ["1.234 €", 1234, 1.234],
  ])("never picks one reading of %s without offering the other", (input, first, second) => {
    // With an exponent the decimal reading goes first, for that is how instruments write.
    const both = { as: "number", value: { value: first }, others: [{ value: { value: second } }] };
    expect(typed(input, { region: germany })).toMatchObject({
      ...both,
      others: [...both.others, { as: "text" }],
    });
    expect(typed(input.replace(".", ","))).toMatchObject({
      ...both,
      others: [...both.others, { as: "text" }],
    });
    expect(typed(input).others).toEqual([]);
    expect(typed(input.replace(".", ","), { region: germany }).others).toEqual([]);
  });

  it("a sum of money in percents is neither", () => {
    for (const input of ["$12%", "5€%", "$5€"])
      expect(typed(input).value).toEqual({ kind: "text", value: input });
  });

  it("no thousands start with a zero", () => {
    const read = (input: string) => typed(input, { region: germany });
    expect(read("0.123")).toMatchObject({ as: "text", others: [{ value: { value: 0.123 } }] });
    expect(read("0.123e-3")).toMatchObject({ value: { value: 0.000123 }, others: [] });
  });

  it("says so when a decimal number has more digits than a cell can hold", () => {
    const reading = typed("0.1234567890123456789");
    expect(reading.as).toBe("number");
    expect(reading.others).toMatchObject([{ as: "text" }]);
  });

  it("numbers too large or small for a cell stay text", () => {
    for (const input of ["1.0e400", "1e-400"])
      expect(typed(input).value).toEqual({ kind: "text", value: input });
  });

  it("keeps the number format the cell has, and leaves a date format", () => {
    expect(typed("12.5", { format: custom("0.000") }).format).toBeUndefined();
    expect(typed("5", { format: custom("d mmm yyyy") }).format).toEqual(general);
  });

  it("a percent cell reads as Excel documents it: 10 and 0.1 are both 10%", () => {
    const percent = { format: { kind: "builtin", id: 9 } } as const;
    expect(typed("10", percent)).toMatchObject({ value: { value: 0.1 } });
    expect(typed("0.1", percent)).toMatchObject({ value: { value: 0.1 } });
    expect(typed("0.1", percent).others[0]?.label).toBe("0.1%");
  });
});

describe("dates", () => {
  it.each([
    ["2026-01-01", us, 46023],
    ["2026-12-25", israel, 46381],
    ["2026/12/25", us, 46381],
    ["25/12/2026", us, 46381],
    ["25/12/2026", israel, 46381],
    ["12/25/2026", israel, 46381],
    ["4/3/2026", us, 46115],
    ["4/3/2026", uk, 46085],
    ["4/3/2026", israel, 46085],
    ["4.3.2026", germany, 46085],
    ["4.3.2026", us, 46085],
    ["4.3.26", israel, 46085],
    ["4-3-2026", uk, 46085],
    ["4/3/26", us, 46115],
    ["4 Mar 2026", us, 46085],
    ["4-Mar-2026", us, 46085],
    ["4-Mar-26", us, 46085],
    ["March 4, 2026", us, 46085],
    ["Mar 4 2026", germany, 46085],
    ["4. März 2026", germany, 46085],
    ["4 mars 2026", france, 46085],
    ["4 במרץ 2026", israel, 46085],
    ["4 מרץ 2026", israel, 46085],
    ["1/1/1900", us, 1],
    ["1/1/2000", us, 36526],
    ["2/28/1900", us, 59],
    ["3/1/1900", us, 61],
    ["2026-03-04 12:00", us, 46085.5],
    ["2026-03-04T18:00:00", us, 46085.75],
    ["4/3/2026 6:00 PM", uk, 46085.75],
  ])("%s", (input, region, value) => {
    expect(typed(input, { region })).toMatchObject({
      as: "date",
      value: { kind: "number", value },
    });
  });

  it("shows the month as a word, and ISO as ISO", () => {
    expect(pattern(typed("4/3/2026"))).toBe("d mmm yyyy");
    expect(typed("4/3/2026").label).toBe("3 Apr 2026");
    expect(pattern(typed("2026-03-04"))).toBe("yyyy-mm-dd");
  });

  it("offers the other reading only when there is one", () => {
    expect(typed("4/3/2026").others.map((one) => one.label)).toEqual(["4 Mar 2026", "4/3/2026"]);
    expect(typed("4/4/2026").others).toEqual([]);
    expect(typed("25/12/2026").others).toEqual([]);
  });

  it("dates Excel cannot hold, and days that do not exist, stay text", () => {
    for (const input of ["31/12/1899", "31/02/2026", "1850-05-01", "2/29/1900", "2026-13-01"])
      expect(typed(input).value, input).toEqual({ kind: "text", value: input });
  });

  it("files that count from 1904", () => {
    expect(typed("2026-01-01", { date1904: true })).toMatchObject({
      value: { value: 46023 - 1462 },
    });
  });

  it("times", () => {
    expect(typed("12:00:00")).toMatchObject({ as: "time", value: { value: 0.5 } });
    expect(typed("6:00 PM")).toMatchObject({ value: { value: 0.75 } });
    expect(typed("36:00:00")).toMatchObject({ value: { value: 1.5 } });
    expect(pattern(typed("36:00:00"))).toBe("[h]:mm:ss");
    expect(typed("6:00", { times: true })).toMatchObject({ value: { value: 0.25 } });
    expect(typed("1:10").others).toMatchObject([{ as: "time" }]);
  });
});

describe("formulas, logical values and errors", () => {
  it("reads them as Excel does", () => {
    expect(typed("=SUM(A1:A3)").value).toEqual({ kind: "formula", formula: "SUM(A1:A3)" });
    expect(typed("=").value).toEqual({ kind: "text", value: "=" });
    expect(typed("TRUE").value).toEqual({ kind: "bool", value: true });
    expect(typed("True").others).toMatchObject([{ value: { value: "True" } }]);
    expect(typed("#N/A").value).toEqual({ kind: "error", value: "#N/A" });
    expect(typed("").value).toEqual({ kind: "empty" });
  });
});

describe("a pasted column is read as a whole", () => {
  function column(values: readonly string[], region = us): Reading[] {
    const evidence = blockEvidence(values, region);
    return values.map((value) => typed(value, { region, apostrophe: false, ...evidence }));
  }
  const stored = (readings: readonly Reading[]) =>
    readings.map(({ value }) =>
      value.kind === "empty" ? null : value.kind === "formula" ? value.formula : value.value,
    );

  it("one certain date settles the others", () => {
    expect(stored(column(["Date", "4/3/2026", "25/3/2026"]))).toEqual(["Date", 46085, 46106]);
    expect(stored(column(["4/3/2026", "3/25/2026"], israel))).toEqual([46115, 46106]);
    expect(column(["4/3/2026", "25/3/2026"])[0]?.format).toEqual(custom("d mmm yyyy"));
  });

  it("dates that contradict each other leave the doubtful ones as text", () => {
    expect(stored(column(["4/3/2026", "25/3/2026", "3/25/2026"]))).toEqual([
      "4/3/2026",
      46106,
      46106,
    ]);
  });

  it("one certain decimal settles the others, whatever the region", () => {
    expect(stored(column(["1.234", "2.5", "0.87"], germany))).toEqual([1.234, 2.5, 0.87]);
    expect(stored(column(["1,234", "2,5"]))).toEqual([1.234, 2.5]);
    expect(stored(column(["1,234", "1,234.5"]))).toEqual([1234, 1234.5]);
  });

  it("the decimal sign of 1.234e-3 is certain, and settles the others", () => {
    for (const region of [germany, us]) {
      const readings = column(["1.234e-3", "5.678E+2", "1.234"], region);
      expect(stored(readings)).toEqual([0.001234, 567.8, 1.234]);
      expect(readings.flatMap(({ others }) => others)).toEqual([]);
    }
    expect(stored(column(["1,234e-3", "5,678"]))).toEqual([0.001234, 5.678]);
    expect(stored(column(["1.234e-3", "2,5"], germany))).toEqual(["1.234e-3", "2,5"]);
  });

  it("thousands that are certain settle the others too, or contradict them", () => {
    expect(stored(column(["1.234.567", "5.678"], germany))).toEqual([1234567, 5678]);
    expect(stored(column(["1.234.567", "5.678"]))).toEqual([1234567, 5678]);
    for (const [region, sign] of [
      [germany, "."],
      [us, ","],
    ] as const) {
      const values = ["1.234e-3 €", "1.234.567 €", "5.678 €"].map((one) =>
        one.replaceAll(".", sign),
      );
      expect(stored(column(values, region))).toEqual(values);
    }
    const india = regionFromLocale("en-IN");
    expect(stored(column(["12,34,567.89", "1,234"], india))).toEqual([1234567.89, 1234]);
    // Data from elsewhere has other groups there, and is as doubtful alone as it is anywhere.
    const international = column(["1,234,567", "123,456", "1,234"], india);
    expect(stored(international)).toEqual([1234567, 123456, 1234]);
    expect(column(["123,456"], india)).toEqual(column(["123,456"]));
  });

  it.each(["$1.234.567%", "€1.234.567 €", "1.234e-3%", "-$1,5%"])(
    "%s is no number, and settles nothing for the others",
    (value) => {
      const alone = column(["5.678", "5,678"]);
      expect(column([value, "5.678", "5,678"])).toEqual([...column([value]), ...alone]);
      expect(stored(column([value]))).toEqual([value]);
    },
  );

  it("percents with thousands parted the other way settle the doubtful ones", () => {
    expect(stored(column(["1.234,50%", "5.678%"]))).toEqual([12.345, 56.78]);
    expect(stored(column(["1,234.50%", "5,678%"], germany))).toEqual([12.345, 56.78]);
  });

  it("both decimal signs in one column stay text", () => {
    expect(stored(column(["1.5", "2,5", "7"]))).toEqual(["1.5", "2,5", 7]);
  });

  it("identifiers keep their short members", () => {
    expect(stored(column(["ID", "00012", "00123", "10000"]))).toEqual([
      "ID",
      "00012",
      "00123",
      "10000",
    ]);
    expect(stored(column(["2310009E13", "2310009"]))).toEqual(["2310009E13", "2310009"]);
  });

  it("measurements are not identifiers", () => {
    expect(stored(column(["1.5", "20", "1e-5"]))).toEqual([1.5, 20, 0.00001]);
  });

  it("a percent column is all percents or all fractions", () => {
    const format = { kind: "builtin", id: 9 } as const;
    const values = ["0.5", "1.2", "0.8"];
    const evidence = blockEvidence(values, us, format);
    expect(values.map((value) => typed(value, { format, ...evidence }).value)).toEqual([
      { kind: "number", value: 0.005 },
      { kind: "number", value: 0.012 },
      { kind: "number", value: 0.008 },
    ]);
  });
});
