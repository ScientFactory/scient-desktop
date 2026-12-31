import { describe, expect, it } from "vite-plus/test";

import { numberOf } from "./arithmetic.ts";

const cells: Record<string, number> = { A1: 4, $B$2: 0.5, "'My data'!C3": 10 };
const value = (text: string) => numberOf(text, (reference) => cells[reference]);

describe("what a sum in an argument comes to", () => {
  // As Excel works them out: a minus goes before a power, and powers go from the left.
  it.each([
    ["-2^2", 4],
    ["2^3^2", 64],
    ["1+2*3-4/2", 5],
    ["(1+2)*3", 9],
    ["-(A1-1)", -3],
    ["A1*$B$2", 2],
    ["'My data'!C3/A1", 2.5],
    ["50%*A1", 2],
    [" 1.5E+2 ", 150],
    [".5+1", 1.5],
  ])("%s", (text, result) => expect(value(text)).toBe(result));

  it.each([
    "",
    "SUM(A1)",
    "A1:A4",
    "Z9",
    "Total",
    '"4"',
    "1/0",
    "(1",
    "1 2",
    "A1&1",
    "{1,2}",
    "A1B",
  ])("is not known for %s", (text) => expect(value(text)).toBeUndefined());
});
