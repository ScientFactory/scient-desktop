import { describe, expect, it } from "vite-plus/test";

import { convert, pruneComment } from "./effect-diagnostics-migration.ts";

const OLD = "// @effect-diagnostics globalTimers:off -- polls outside Effect";
const NEW = "// oxlint-disable effecttsgo/global-timers -- polls outside Effect";

describe("convert", () => {
  it("rewrites a real comment", () => {
    const { output, report } = convert("a.ts", `${OLD}\nsetTimeout(run, 1);\n`, undefined);
    expect(output).toBe(`${NEW}\nsetTimeout(run, 1);\n`);
    expect(report.converted).toBe(1);
  });

  it("leaves JSX text that looks like a directive", () => {
    const text = `export const Help = () => (\n  <p>\n    ${OLD}\n  </p>\n);\n`;
    const { output, report } = convert("Help.tsx", text, undefined);
    expect(output).toBe(text);
    expect(report.converted).toBe(0);
  });

  it("leaves JSX text that directly follows an opening tag", () => {
    const text = `export const Help = () => <p>${OLD}\n</p>;\n`;
    expect(convert("Help.tsx", text, undefined).output).toBe(text);
  });

  it("rewrites a comment inside a JSX expression", () => {
    const text = `export const Help = () => (\n  <p>\n    {\n      ${OLD}\n      setTimeout(run, 1)\n    }\n  </p>\n);\n`;
    expect(convert("Help.tsx", text, undefined).output).toBe(text.replace(OLD, NEW));
  });

  it("leaves strings and templates", () => {
    const text = [
      `const single = "${OLD}";`,
      `const plain = \`${OLD}\`;`,
      `const split = \`\n${OLD}\n\${value}\n${OLD}\n\`;`,
      "",
    ].join("\n");
    const { output, report } = convert("strings.ts", text, undefined);
    expect(output).toBe(text);
    expect(report.converted).toBe(0);
  });
});

describe("pruneComment", () => {
  // Hebrew takes two UTF-8 bytes per letter, so after this line Oxlint's byte offsets run 100
  // ahead of string indexes: the old offset lookup landed on the global-date directive two
  // lines below the unused one and deleted it. The line number does not drift.
  const greeting = `const greeting = "${Array.from({ length: 25 }, () => "שלום").join(" ")}";`;
  const lines = [
    greeting,
    "// oxlint-disable-next-line effecttsgo/global-timers -- no longer needed",
    "const count = 1;",
    "// oxlint-disable-next-line effecttsgo/global-date -- stamps the export",
    "const stamp = Date.now();",
    "",
  ];
  const text = lines.join("\n");

  it("removes the directive on the reported line after non-ASCII text", () => {
    const directive = text.indexOf("// oxlint-disable-next-line effecttsgo/global-timers");
    const byteOffset = Buffer.byteLength(text.slice(0, directive));
    const misread = text.slice(text.lastIndexOf("\n", byteOffset - 1) + 1).split("\n")[0];
    expect(misread).toBe(lines[3]);
    expect(pruneComment(text, 2, "all")).toBe(lines.toSpliced(1, 1).join("\n"));
  });

  it("removes only the unused rule from a directive", () => {
    const shared = text.replace(
      "effecttsgo/global-date --",
      "effecttsgo/global-date, effecttsgo/global-timers --",
    );
    expect(pruneComment(shared, 4, ["effecttsgo/global-timers"])).toBe(text);
  });

  it("changes nothing on a line without a directive", () => {
    expect(pruneComment(text, 3, "all")).toBeUndefined();
    expect(pruneComment(text, 40, "all")).toBeUndefined();
  });
});
