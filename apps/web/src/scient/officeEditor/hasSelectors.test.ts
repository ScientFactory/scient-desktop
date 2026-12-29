import { describe, expect, it } from "vite-plus/test";

import { unwrapHasSelector, unwrapHasSelectors } from "../../../vite/hasSelectors";

describe("unwrapHasSelector", () => {
  it.each([
    [
      String.raw`.group-has-checked\:opacity-100:is(:where(.group):has(:checked) *)`,
      String.raw`:where(.group):has(:checked) .group-has-checked\:opacity-100`,
    ],
    [
      String.raw`:is(.a\:has-\[x\]:has(> [x]) > *)[data-b]::before`,
      String.raw`.a\:has-\[x\]:has(> [x]) > [data-b]::before`,
    ],
    [":is(.a:has(b) *):is(input)", ".a:has(b) :is(input)"],
    [".x:is(.dark, .dark *):is(.a:has(b) *)", ".a:has(b) .x:is(.dark, .dark *)"],
    [":is(.a:has(b) > *)", ".a:has(b) > *"],
    [".x:is(.a:has(b) *) *", ".a:has(b) .x *"],
    [
      ":is(.a:where(:dir(rtl), [dir=rtl] *):has(b) *):is(input)",
      ".a:where(:dir(rtl), [dir=rtl] *):has(b) :is(input)",
    ],
    [":is(.x:is(.a:has(b) *) *)[c]", ".a:has(b) .x [c]"],
  ])("rewrites %s", (from, to) => {
    expect(unwrapHasSelector(from)).toBe(to);
  });
  it.each([
    ".x:is(.a:has(b) *, c)",
    ".p .x:is(.a:has(b) *)",
    ".x:has(b)",
    ".x:is(.a *)",
    // A browser that does not know this would drop the whole rule.
    ".x:is(.a:has(:-new-thing) *)",
    ".x:is(.a:dir(rtl):has(b) *)",
    ".x:is(.a:has(b)::before *)",
    "& .x:is(.a:has(b) *)",
  ])("leaves %s", (selector) => {
    expect(unwrapHasSelector(selector)).toBe(selector);
  });
});

describe("unwrapHasSelectors", () => {
  it("rewrites a minified stylesheet as it does a formatted one", () => {
    const css = `@media (hover:hover){.a{b:url("x{;")}.x\\:y:is(.g:has(>b) *),.z{c:d;&:is(.g:has(b) *){e:f}}}`;
    expect(unwrapHasSelectors(css)).toBe(
      `@media (hover:hover){.a{b:url("x{;")}.g:has(>b) .x\\:y,.z{c:d;.g:has(b) &{e:f}}}`,
    );
    expect(unwrapHasSelectors("/* :is( { */\n.x:is(.g:has(b) *) {\n  c: d;\n}\n")).toBe(
      "/* :is( { */\n.g:has(b) .x {\n  c: d;\n}\n",
    );
  });

  it.each([
    // `.a` can be above `.parent` here.
    ".parent { .x:is(.a:has(.b) *) { color: red } }",
    ".parent { :is(.a:has(.b) *) { color: red } }",
    ".parent { @media print { .x:is(.a:has(.b) *) { color: red } } }",
    ".parent { &.x:is(.a:has(.b) *) { color: red } }",
    "@scope (.parent) { .x:is(.a:has(.b) *) { color: red } }",
  ])("leaves %s", (css) => {
    expect(unwrapHasSelectors(css)).toBe(css);
  });
});
