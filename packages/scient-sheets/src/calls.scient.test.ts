import { expect, it } from "vite-plus/test";

import { powersIn } from "./calls.ts";

it.each([
  ["A1^2", [["A1", "2"]]],
  ["(-8)^(1/3)", [["(-8)", "(1/3)"]]],
  ["-8^(1/3)", [["-8", "(1/3)"]]],
  ["2-8^(1/3)", [["8", "(1/3)"]]],
  ["SUM(-8^B1, 2)", [["-8", "B1"]]],
  ["SUM(A1:A3)^-0.5+1", [["SUM(A1:A3)", "-0.5"]]],
  [
    "2^3^A1",
    [
      ["2", "3"],
      ["2^3", "A1"],
    ],
  ],
  ["'a^b (c)'!A1 ^ 50%", [["'a^b (c)'!A1", "50%"]]],
  ['"x^2"&A1^LEN(")")', [["A1", 'LEN(")")']]],
])("finds the powers in %s", (formula, powers) => {
  expect(powersIn(formula).map(({ args }) => args.map(({ text }) => text))).toEqual(powers);
});
