import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

/** A caption, or an environment by what it holds, at its offsets in the block's source. */
interface ScientificPart {
  readonly role: string;
  readonly from: number;
  readonly to: number;
}

const environments = new Map(
  [
    ["align aligned alignedat alignat gather split eqnarray", "alignment"],
    ["matrix bmatrix pmatrix vmatrix Vmatrix Bmatrix smallmatrix", "matrix"],
    ["cases dcases", "cases"],
    ["table longtable tabular tabularx", "table"],
    ["proof", "proof"],
    ["theorem thm lemma corollary claim proposition conjecture", "statement"],
    ["figure subfigure", "figure"],
    ["tikzpicture picture", "drawing"],
    ["verbatim Verbatim lstlisting minted", "verbatim"],
  ].flatMap(([names, role]) => names!.split(" ").map((name) => [name, role!] as const)),
);

// Semantic regions describe the existing node views. They grant no write
// permission. Unmatched environments stay in the original source fallback.
export function scientificParts(source: string): ScientificPart[] {
  if (
    !source.includes("\\begin") &&
    !source.includes("\\caption") &&
    !source.includes("\\subcaption")
  )
    return [];
  const result: ScientificPart[] = [];
  const stack: { name: string; from: number }[] = [];
  for (const { name, from, to } of latexSourceCommands(source)) {
    if (name === "caption" || name === "subcaption") {
      const option = latexSourceArgument(source, to, "[", "]");
      const arg = latexSourceArgument(source, option?.end ?? to);
      if (arg) result.push({ role: "caption", from: arg.from, to: arg.to });
      continue;
    }
    if (name !== "begin" && name !== "end") continue;
    const arg = latexSourceArgument(source, to);
    if (!arg) continue;
    const env = arg.value.replace(/\*$/u, "");
    // The lexer skips the entire literal body and its closing command.
    if (name === "begin" && environments.get(env) === "verbatim") {
      const closing = "\\end{" + arg.value + "}";
      const end = source.indexOf(closing, arg.end);
      if (end < 0) return [];
      result.push({ role: "verbatim", from, to: end + closing.length });
      continue;
    }
    if (name === "begin") {
      stack.push({ name: arg.value, from });
      continue;
    }
    const open = stack.pop();
    if (!open || open.name !== arg.value) return [];
    const role = environments.get(env);
    if (role) result.push({ role, from: open.from, to: arg.end });
  }
  return stack.length ? [] : result;
}
