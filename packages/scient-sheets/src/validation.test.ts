import { describe, expect, it } from "vite-plus/test";

import {
  type CellRule,
  checkRule,
  general,
  listValues,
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
      ]
    : undefined;

function enter(col: number, input: string) {
  const rule = ruleAt(rules, { row: 1, col });
  if (!rule) throw new Error("no rule here");
  return checkRule(rule, input, readTyped(input, context), lists, context);
}

describe("rules the file sets", () => {
  it("reads ordinary and extension rules", () => {
    expect(rules).toHaveLength(7);
    expect(ruleAt(rules, { row: 1, col: 2 })?.type).toBe("list");
    expect(ruleAt(rules, { row: 9, col: 0 })).toBeUndefined();
    expect(rules.map((rule: CellRule) => rule.dropDown)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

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
      reading: { value: { kind: "text", value: "Liver" } },
    });
    expect(enter(7, "7")).toMatchObject({ reading: { value: { kind: "number", value: 7 } } });
    expect(enter(7, "123")).toMatchObject({ kind: "refused" });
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

  it("gives the items for the drop-down", () => {
    const [literal] = rules;
    const extension = rules.at(-1);
    expect(literal && listValues(literal, lists)?.map((one) => one.shown)).toEqual([
      "Control",
      "Treated",
      "1/2",
    ]);
    expect(extension && listValues(extension, lists)?.map((one) => one.shown)).toEqual([
      "00123",
      "Liver",
      "7",
    ]);
  });
});
