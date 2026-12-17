export const tex = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;

export function addPackage(source: string, name: string) {
  const start = source.indexOf("\\begin{document}");
  return {
    source,
    patches: [{ start, end: start, expected: "", replacement: "\\usepackage{" + name + "}\n" }],
  };
}

// Both the planner and the open chapter's session must preserve these native endings.
export const chapterEdges = [
  ["Ending.", "append", "Ending. More."],
  ["Ending.\n", "append", "Ending. More.\n"],
  ["Ending.\r\n", "append", "Ending. More.\r\n"],
  ["Ending.", "prepend", "New Ending."],
  ["Ending.\n", "prepend", "New Ending.\n"],
  ["Ending.\r\n", "prepend", "New Ending.\r\n"],
] as const;

// The ownership walker and preflight must both account for these package and class loads.
export const literalDependencies = [
  ['\\input{"defs.dtx"}', "defs.dtx"],
  ["\\newcommand{\\runsetup}{\\input defs.dtx }\\runsetup", "defs.dtx"],
  ["\\RequirePackageWithOptions{defs}", "defs.sty"],
  ["\\LoadClassWithOptions{base}", "base.cls"],
] as const;
