import { latexBodyDefinitionRun } from "./latexDocumentMacros";

// This recognizes counter effects only. It grants no source ownership.
export function literalCounterCommands(preamble: string) {
  const commands = new Set<string>();
  for (const op of preamble.matchAll(
    /\\DeclareMathOperator\*?\s*\{\\([A-Za-z]+)\}\s*\{[A-Za-z ]+\}/gu,
  )) {
    commands.add(op[1]!);
  }
  for (const match of preamble.matchAll(/\\newcommand\b/gu)) {
    const def = latexBodyDefinitionRun(preamble, match.index, 1)?.definitions[0];
    if (!def || !def.body.includes("\\begin{tikzpicture}")) continue;
    const body = def.body.replace(/\\(?:begin|end)\{tikzpicture\}/gu, "");
    const names = new Set([
      "draw",
      "fill",
      "filldraw",
      "raisebox",
      "foreach",
      "path",
      "coordinate",
    ]);
    for (const loop of body.matchAll(/\\foreach\s*\\([A-Za-z]+)\/\\([A-Za-z]+)\s+in\b/gu)) {
      names.add(loop[1]!);
      names.add(loop[2]!);
    }
    if ([...body.matchAll(/\\([A-Za-z@]+)/gu)].every((m) => names.has(m[1]!)))
      commands.add(def.name);
  }
  return commands;
}

const neutral = new Set([
  "centering",
  "textwidth",
  "coordinate",
  "path",
  "draw",
  "fill",
  "boldsymbol",
  "rightarrow",
  "caption",
  "subcaption",
  "label",
  "ref",
  "cite",
  "sum",
  "ge",
  "pi",
  "in",
  "operatorname",
  "frac",
  "sqrt",
  "left",
  "right",
  "hline",
  "footnotesize",
  "multirow",
  "cline",
  "vspace",
  "hfill",
  "endfirsthead",
  "endhead",
  "par",
  "multicolumn",
]);

export function rawCounterEffect(
  raw: string,
  statements: ReadonlySet<string>,
  commands: ReadonlySet<string>,
) {
  const text = raw.trim();
  const stack: string[] = [];
  let statement: string | undefined;
  const rest = text
    .replace(/\\renewcommand\s*\{\\arraystretch\}\s*\{[\d.]+\}/gu, "")
    .replace(/\\setlength\s*\{\\tabcolsep\}\s*\{[\d.]+pt\}/gu, "")
    .replace(/\\captionsetup\[table\]\s*\{margin=[\d.]+pt\}/gu, "");
  const tokens = /\\(?:begin|end)\s*\{([\w*]+)\}|\\([a-zA-Z@]+|.)/gu;
  for (const m of rest.matchAll(tokens)) {
    if (m[1]) {
      const name = m[1];
      if (m[0].startsWith("\\end")) {
        if (stack.pop() !== name) return null;
      } else {
        if (statements.has(name)) {
          if (m.index !== 0 || !text.endsWith("\\end{" + name + "}")) return null;
          statement = name;
        } else if (
          !/^(?:figure|table|subfigure|center|tabular|longtable|tikzpicture|small|equation\*?)$/u.test(
            name,
          )
        ) {
          return null;
        }
        stack.push(name);
      }
    } else if (!neutral.has(m[2]!) && !commands.has(m[2]!) && !/^[\\{} ,;!]$/u.test(m[2]!)) {
      return null;
    }
  }
  if (stack.length) return null;
  // Only a leading label can belong unambiguously to the outer statement.
  const label = statement
    ? /^\\begin\s*\{\w+\}\s*(?:\[(?:[^[\]]|\[[^[\]]*\])*\]\s*)?\\label\{([^{}\\\s]+)\}/u.exec(
        text,
      )?.[1]
    : undefined;
  return { statement, label };
}
