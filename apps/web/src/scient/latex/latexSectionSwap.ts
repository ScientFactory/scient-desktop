import { latexLiteralBlock } from "./latexLiteral";
import {
  latexDocumentBoundary,
  latexSourceArgument,
  latexSourceCommands,
  latexSourcePatches,
} from "./latexSourceSyntax";
import { latexLabelInventory } from "./latexLabelAuthoring";
import { latexSwapPreservesOwners } from "./latexLabelOwners";
import type { VisualProjectSource } from "./latexProjectRanges";
import { bindProjectSpan } from "./latexProjectRanges";

// Move an intact root section over its neighbour. An included section
// remains in its own file. The two patches touch the root only.
export function planSectionSwap(
  source: string,
  project: VisualProjectSource | null,
  path: string,
  titles: readonly string[],
  index: number,
) {
  const bounds = latexDocumentBoundary(source);
  if (
    !bounds ||
    index < 0 ||
    index + 1 >= titles.length ||
    !source.startsWith("\\end{document}", bounds.bodyTo)
  )
    return null;
  const inventory = latexLabelInventory(source);
  if (inventory.incomplete || inventory.targets.some((t) => t.duplicate)) return null;
  const stack: string[] = [];
  const sections: number[] = [];
  let stop = bounds.bodyTo;
  for (const token of latexSourceCommands(source)) {
    if (token.from < bounds.bodyFrom || token.from >= bounds.bodyTo) continue;
    if (
      /^(?:appendix|chapter|part|include|input|setcounter|addtocounter|numberwithin|counterwithin|newcommand|newtheorem|newenvironment|def|let|if.*|else|fi|endinput|catcode|begingroup|endgroup)$/u.test(
        token.name,
      )
    )
      return null;
    if (token.name === "begin" || token.name === "end") {
      const env = latexSourceArgument(source, token.to)?.value;
      if (!env) return null;
      if (token.name === "begin") {
        // The lexer emits the opening command of a literal only.
        if (latexLiteralBlock(source, token.from)) continue;
        if (env === "thebibliography") stop = token.from;
        stack.push(env);
      } else if (env !== stack.pop()) return null;
    }
    if (token.name === "bibliography" || token.name === "printbibliography") return null;
    if (token.name !== "section") continue;
    const title = latexSourceArgument(source, token.to);
    if (
      stack.length ||
      token.depth ||
      source[token.from - 1] !== "\n" ||
      !title ||
      title.value !== titles[sections.length] ||
      !title.value ||
      /[\\{}%$]/u.test(title.value) ||
      token.from >= stop
    )
      return null;
    // Include-owned comments travel with the chapter, never with the preceding section.
    const span = project?.document.spans.find((s) => s.from <= token.from && token.from < s.to);
    if (span && span.path !== path) {
      if (
        !span.path ||
        span.sourceFrom !== 0 ||
        !/^(?:[ \t]*(?:%[^\r\n]*)?\r?\n)*$/u.test(source.slice(span.from, token.from)) ||
        project!.document.spans.filter((s) => s.path === span.path).length !== 1 ||
        project!.files.get(span.path)?.truncated
      )
        return null;
      sections.push(span.from);
    } else sections.push(token.from);
  }
  if (stack.length || sections.length !== titles.length || new Set(titles).size !== titles.length)
    return null;
  const a = sections[index]!,
    b = sections[index + 1]!,
    c = sections[index + 2] ?? stop;
  if (source[c - 1] !== "\n") return null;
  const fits = (from: number, to: number) => {
    if (!project) return true;
    const { document, files } = project;
    if (
      document.source !== source ||
      document.incomplete ||
      document.changesIncludes ||
      !document.cleanEnd ||
      document.missing.length ||
      document.errors.length
    )
      return false;
    const span = document.spans.find((s) => s.path === path && s.from <= from && to <= s.to);
    return (
      !!span &&
      new Set(document.spans.filter((s) => s.path === path).map((s) => s.occurrence)).size === 1 &&
      !!bindProjectSpan(document, files, span, { from, to })?.owner
    );
  };
  const first = source.slice(a, b),
    second = source.slice(b, c);
  const after = source.slice(0, a) + second + first + source.slice(c);
  if (!latexSwapPreservesOwners(source, after, a, b, c)) return null;
  if (fits(a, b) && fits(c, c))
    return {
      source,
      patches: latexSourcePatches(source, [
        { from: a, to: b, value: "" },
        { from: c, to: c, value: first },
      ]),
    };
  if (fits(b, c) && fits(a, a))
    return {
      source,
      patches: latexSourcePatches(source, [
        { from: a, to: a, value: second },
        { from: b, to: c, value: "" },
      ]),
    };
  return null;
}
