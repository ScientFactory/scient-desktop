import { describe, expect, it } from "vite-plus/test";

import type { Table } from "./names.ts";
import { withTablesSpelled } from "./tableSpelling.ts";

const box = { top: 0, left: 0, bottom: 2, right: 2 };
const doses: Table = {
  sheet: "Data",
  box,
  body: box,
  columns: ["age", "dose (mg)", "a#b", "gain", "gain "],
};
const spelled = (formula: string) => withTablesSpelled(formula, new Map([["t", doses]]));

describe("a table in a typed formula", () => {
  it.each([
    ["T[@Age]*2", "T[[#This Row],[Age]]*2"],
    ["T[@[Dose (mg)]]+T[ @Age ]", "T[[#This Row],[Dose (mg)]]+T[[#This Row],[Age]]"],
    ["SUM(T[@[Age]:[Dose (mg)]])", "SUM(T[[#This Row],[Age]:[Dose (mg)]])"],
    ["SUM(T[@])", "SUM(T[#This Row])"],
    ["SUM(T, 1)*ROWS(t)", "SUM(T[], 1)*ROWS(t[])"],
    ["COUNTA(T[#all])", "COUNTA(T[#All])"],
  ])("is written as Excel keeps it: %s", (typed, kept) => {
    expect(spelled(typed)).toBe(kept);
    expect(spelled(kept)).toBe(kept);
  });

  it.each([
    "SUM(T[Age],T[[Age]:[Dose (mg)]],T[[#Totals],[Age]],T[])",
    "COUNTA(T[[#Headers],[#Data],[Age]])",
    "SUM(T[a'#b],T[[#Data],[a'#b]])",
    "SUM(T[Gain],T[[#Data],[Gain ]])",
    "SUM(T1,$T$1,$T1,T:T,T(1),TT,A.T)",
    "\"T\"&'T'!A1&T!A1&Data!T",
    "[1]Data!A1+{1,2}",
  ])("is left alone where it already is, or is no table: %s", (formula) => {
    expect(spelled(formula)).toBe(formula);
  });

  it.each([
    "SUM(T[Weight])",
    "T[@Weight]",
    "SUM(Other[Age])",
    "SUM(T[[Age],[Dose (mg)]])",
    "SUM(T[[#All],[#Headers]])",
    "SUM(T[[#Half],[Age]])",
    "SUM(T[[#Data],])",
    "SUM(Data!T[Age])",
    "SUM(T[Gain ])",
    "T[@Gain ]*2",
  ])("is refused where Excel would drop it or find the file damaged: %s", (formula) => {
    expect(spelled(formula)).toBeUndefined();
  });
});
