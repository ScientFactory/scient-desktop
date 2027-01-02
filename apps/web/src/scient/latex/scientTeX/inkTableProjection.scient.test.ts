import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

it("does not replace a containing block, hidden branch or macro argument with its grid", () => {
  const grid = "\\begin{tabular}{c}Secret\\end{tabular}";
  for (const body of [
    "\\begin{unknown}Before " + grid + " After\\end{unknown}",
    "\\begin{table}\\iffalse " + grid + "\\fi\\end{table}",
    "\\begin{table}\\phantom{" + grid + "}\\end{table}",
    "\\begin{table}\\begin{hidden}" + grid + "\\end{hidden}\\end{table}",
    "\\begin{table}\\caption{" + grid + "}\\end{table}",
  ]) {
    const src = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
    const s = createScientexSession(src);
    expect(s.paper.block(0).table, body).toBeUndefined();
    expect(
      s.paper.block(0).fields.some((f) => f.text === "Secret"),
      body,
    ).toBe(false);
    expect(s.source()).toBe(src);
  }
});

it.each([
  "\\endhead",
  "\\midrule\\endfirsthead\r\nRepeat&Labels\\\\\\endhead\r\n\\bottomrule\\endlastfoot",
])("retains editable body cells after a wrapped longtable header (%#)", (marker) => {
  const source = [
    "\\documentclass{beamer}",
    "\\begin{document}",
    "\\begin{frame}",
    "\\begin{longtable}{ll}",
    "A&B\\\\" + marker,
    "\\multirow{2}{*}{North}&12\\\\\\cline{2-2}",
    "&13\\\\",
    "\\end{longtable}",
    "\\end{frame}",
    "\\end{document}",
  ].join("\r\n");
  const session = createScientexSession(source);
  const paper = session.paper;
  const block = paper.block(0);
  const item = block.slide?.items.find((part) => part.kind === "block" && part.block.table);
  const table = item?.kind === "block" ? item.block.table : block.table;
  expect(table?.cells).toHaveLength(3);
  if (marker.includes("endlastfoot")) {
    expect(table?.rules?.[1]).toBe("thin");
    expect(table?.rules?.[3]).toBe("thick");
  }
  expect(table?.cells[1]?.[0]?.rowSpan).toBe(2);
  expect(table?.cells[2]?.map((c) => c.column)).toEqual([1]);
  expect(table?.spacing?.[2]?.partial).toMatchObject([{ first: 1, last: 1 }]);
  expect(block.fields.map((f) => f.text)).toEqual(["A", "B", "North", "12", "13"]);
  const point = { block: 0, field: 4, caret: 2 };
  expect(paper.selection!(0, { ...point, caret: 0 }, point)).toBe("13");
  expect(paper.replace(0, point, "19")).toBe(true);
  expect(session.source()).toBe(source.replace("&13", "&19"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});
