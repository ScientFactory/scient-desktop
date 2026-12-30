import { describe, expect, it } from "vite-plus/test";

import {
  type CellValue,
  checkRule,
  general,
  type ReadReference,
  readRules,
  readTyped,
  regionFromLocale,
  ruleAt,
} from "./index.ts";

const sheet = `<?xml version="1.0"?><worksheet xmlns="m" xmlns:x14="n" xmlns:xm="o"><sheetData><row r="1"><c r="A1"/></row></sheetData>
<dataValidations count="6">
<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="A2:A9 C2"><formula1>"Control,Treated,1/2"</formula1></dataValidation>
<dataValidation type="whole" showErrorMessage="1" error="0 to 120 only" sqref="B2:B9"><formula1>0</formula1><formula2>120</formula2></dataValidation>
<dataValidation type="date" operator="lessThan" showErrorMessage="1" sqref="D2:D9"><formula1>46100</formula1></dataValidation>
<dataValidation type="custom" showErrorMessage="1" sqref="E2"><formula1>ISNUMBER(E2)</formula1></dataValidation>
<dataValidation type="whole" errorStyle="warning" showErrorMessage="1" operator="greaterThan" sqref="F2"><formula1>5</formula1></dataValidation>
<dataValidation type="list" showDropDown="1" sqref="G2"><formula1>"a,b"</formula1></dataValidation>
</dataValidations>
<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"><x14:dataValidation type="list" showErrorMessage="1"><x14:formula1><xm:f>Lists!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>H2:H9</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>`;

const rules = readRules(sheet);
const context = { region: regionFromLocale("en-US"), year: 2026 };
const lists: ReadReference = (reference) =>
  reference === "Lists!$A$1:$A$3"
    ? [
        { value: { kind: "text", value: "00123" }, shown: "00123" },
        { value: { kind: "text", value: "Liver" }, shown: "Liver" },
        { value: { kind: "number", value: 7 }, shown: "7", format: general },
        { value: { kind: "number", value: 7.349 }, shown: "7.35", format: general },
        { value: { kind: "text", value: "2.50" }, shown: "2.50" },
        { value: { kind: "number", value: 2.5 }, shown: "2.5", format: general },
      ]
    : undefined;

function enter(col: number, input: string, how: { item?: number; value?: CellValue } = {}) {
  const rule = ruleAt(rules, { row: 1, col });
  if (!rule) throw new Error("no rule here");
  const { value, ...item } = how;
  const reading = readTyped(input, context);
  const entered = value ? { reading: { ...reading, value } } : { input, ...item, reading };
  return checkRule(rule, entered, lists, context);
}

describe("rules the file sets", () => {
  it("a list accepts its items as they are written", () => {
    expect(enter(0, "Treated")).toMatchObject({ kind: "ok" });
    expect(enter(0, "1/2")).toMatchObject({ kind: "ok", reading: { value: { value: "1/2" } } });
    // Excel compares a list typed into the rule by case.
    expect(enter(0, "treated")).toEqual({
      kind: "refused",
      reason: "Allowed: Control, Treated, 1/2",
    });
    expect(enter(0, "")).toMatchObject({ kind: "ok" });
  });

  it("a list kept in cells gives the value of the cell", () => {
    expect(enter(7, "00123")).toMatchObject({
      reading: { value: { kind: "text", value: "00123" } },
    });
    expect(enter(7, "liver")).toMatchObject({
      reading: { value: { kind: "text", value: "liver" } },
    });
    expect(enter(7, "7")).toMatchObject({ reading: { value: { kind: "number", value: 7 } } });
    expect(enter(7, "123")).toMatchObject({ kind: "refused" });
    // 7.349 is shown as 7.35: chosen it is meant, typed it is not.
    expect(enter(7, "7.35")).toMatchObject({ kind: "refused" });
    expect(enter(7, "7.35", { item: 3 })).toMatchObject({ reading: { value: { value: 7.349 } } });
    const value = { kind: "number", value: 2.5 } as const;
    expect(enter(7, "2.50", { value })).toMatchObject({ kind: "ok", reading: { value } });
  });

  it("limits", () => {
    expect(enter(1, "120")).toMatchObject({ kind: "ok" });
    for (const input of ["121", "-1", "1.5", "x"])
      expect(enter(1, input)).toEqual({ kind: "refused", reason: "0 to 120 only" });
  });

  it("a limit settles a doubtful date", () => {
    // 46100 is 19 Mar 2026: 3 April is not allowed, 4 March is.
    expect(enter(3, "4/3/2026")).toMatchObject({ kind: "ok", reading: { label: "4 Mar 2026" } });
  });

  it("does not pretend to have checked what it could not", () => {
    expect(enter(4, "x")).toMatchObject({ kind: "unchecked" });
    expect(enter(5, "3")).toMatchObject({ kind: "unchecked" });
  });

  it("lets anything in where the author switched the check off", () => {
    expect(enter(6, "z")).toMatchObject({ kind: "ok" });
  });
});
