import { latexSourceArgument } from "./latexSourceSyntax";

type Style = "text" | "strong" | "emphasis" | "code" | "source" | "math";
export interface ReadingRun {
  style: Style;
  text: string;
}
export interface ReadingBlock {
  layout: "paragraph" | "heading" | "code" | "quote" | "center" | "abstract";
  runs: ReadingRun[];
}

const formats = new Map<string, Style>([
  ["textbf", "strong"],
  ["emph", "emphasis"],
  ["textit", "emphasis"],
  ["textsl", "emphasis"],
  ["texttt", "code"],
  ["textrm", "text"],
  ["textnormal", "text"],
]);

// These runs are only a reading aid for an already protected block. They are
// never a document model, a source offset map, or input for a TeX engine.
export function readProtectedBlock(raw: string): ReadingBlock | null {
  if (raw.length > 16000) return null;
  let body = raw.trim();
  // Documentation packages use custom boxes for source examples. Show the
  // wrapper too: options, comments and nested commands are part of the example.
  const box =
    /^\\begin\{(codebox|compactcodebox|syntax)\}(?:\[[^\]\r\n]*\])?[ \t]*\r?\n([\s\S]+?)\r?\n[ \t]*\\end\{\1\}$/u.exec(
      body,
    );
  if (box) {
    if (!box[2]!.trim() || /\\(?:begin|end)\{(?:codebox|compactcodebox|syntax)\}/u.test(box[2]!))
      return null;
    return { layout: "code", runs: [{ style: "code", text: body }] };
  }
  const literal =
    /^\\begin\{(verbatim|Verbatim|lstlisting|LTXexample|codeexample|lcode|forestexample)\}(?:\[[^\]\r\n]*\])?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\\end\{\1\}$/u.exec(
      body,
    );
  if (literal) {
    if (!literal[2]!.trim() || literal[2]!.includes("\\end{" + literal[1] + "}")) return null;
    return { layout: "code", runs: [{ style: "code", text: literal[2]! }] };
  }
  let layout: ReadingBlock["layout"] = "paragraph";
  const environment = /^\\begin\{(abstract|quote|quotation|center)\}([\s\S]*?)\\end\{\1\}$/u.exec(
    body,
  );
  if (environment) {
    layout =
      environment[1] === "abstract" ? "abstract" : environment[1] === "center" ? "center" : "quote";
    body = environment[2]!.trim();
  }
  const heading =
    /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?=\s*[[{])/u.exec(
      body,
    );
  if (heading) {
    const option = latexSourceArgument(body, heading[0].length, "[", "]");
    if (option?.value.includes("%")) return null;
    const arg = latexSourceArgument(body, option?.end ?? heading[0].length);
    if (!arg || !/^\s*(?:\\label\{[^{}%\\]+\}\s*)?$/u.test(body.slice(arg.end))) return null;
    body = arg.value;
    layout = "heading";
  }
  const runs: ReadingRun[] = [];
  let plainLetters = 0;
  let formulas = 0;
  let standaloneCall = false;
  // No expansion, including when a user has changed the meaning of a name.
  // Keep unfamiliar calls verbatim and visibly separate from ordinary prose.
  for (let i = 0; i < body.length;) {
    if (runs.length >= 160) return null;
    // A documentation shorthand can enclose a command (including braces,
    // scripts or literal dollars). Keep both bars and all enclosed bytes
    // visible. No assumption about a package's active characters is needed.
    if (body[i] === "|") {
      const sample = /^\|[^|\r\n]{1,240}\|/u.exec(body.slice(i))?.[0];
      if (!sample || !sample.slice(1, -1).trim()) return null;
      runs.push({ style: "code", text: sample });
      i += sample.length;
      continue;
    }
    const plain = /^[^|\\{}$%&#^_]+/u.exec(body.slice(i))?.[0];
    if (plain) {
      plainLetters += plain.match(/\p{L}/gu)?.length ?? 0;
      runs.push({ style: "text", text: plain.replace(/\s+/gu, " ").replace(/~/gu, "\u00a0") });
      i += plain.length;
      continue;
    }
    const start = i;
    if (body[i] === "$") {
      const end = body.indexOf("$", i + 1);
      const value = body.slice(i + 1, end);
      // Small literal math only. Leave custom math and nested displays in source.
      if (
        end < 0 ||
        !value.trim() ||
        value.length > 160 ||
        ++formulas > 8 ||
        !/^[A-Za-z0-9=+*/^_ .,():<>-]+$/u.test(value)
      )
        return null;
      runs.push({ style: "math", text: body.slice(i, end + 1) });
      i = end + 1;
      continue;
    }
    const command = /^\\([a-zA-Z@]+|[%&_#$\\{}])/u.exec(body.slice(i));
    if (!command) return null;
    const name = command[1]!;
    i += command[0].length;
    if (name === "verb") {
      const delimiter = body[i];
      if (!delimiter || /[\s*a-zA-Z]/u.test(delimiter)) return null;
      const end = body.indexOf(delimiter, i + 1);
      if (end < 0 || /[\r\n]/u.test(body.slice(i, end))) return null;
      runs.push({ style: "code", text: body.slice(i + 1, end) });
      i = end + 1;
    } else if (/^[%&_#{}$]$/u.test(name)) {
      runs.push({ style: "text", text: name });
    } else {
      if (
        /^(?:begin|end|def|gdef|edef|xdef|if.*|else|fi|catcode|input|include|newcommand|renewcommand|providecommand|label|index|let|makeatletter|directlua|write|csname)$/u.test(
          name,
        )
      )
        return null;
      const modifier = body[i] === "+" || body[i] === "*";
      if (modifier) i++;
      const arg = body[i] === "{" ? latexSourceArgument(body, i) : null;
      if (!modifier && arg && formats.has(name) && !/[\\{}%$&#^_]/u.test(arg.value)) {
        runs.push({ style: formats.get(name)!, text: arg.value.replace(/~/gu, "\u00a0") });
        i = arg.end;
      } else {
        // Consume adjacent arguments as one opaque unit. Optional text must
        // never become simulated prose or formula ink. Do not expand the call.
        let braces = 0;
        let options = 0;
        while (body[i] === "{" || body[i] === "[") {
          const optional = body[i] === "[";
          const next = optional
            ? latexSourceArgument(body, i, "[", "]")
            : latexSourceArgument(body, i);
          if (!next || next.value.includes("%")) return null;
          if (optional) options++;
          else braces++;
          i = next.end;
        }
        standaloneCall =
          start === 0 &&
          i === body.length &&
          braces > 0 &&
          (braces > 1 || options > 0 || /^(?:cmddef|optiondef|abbrstyledef)$/u.test(name));
        runs.push({ style: "source", text: body.slice(start, i) });
      }
    }
  }
  if (
    !runs.length ||
    !body.trim() ||
    (!standaloneCall && plainLetters < 10 && runs.some((run) => run.style === "source"))
  )
    return null;
  if (layout === "paragraph" && plainLetters < 10 && runs.every((run) => run.style === "text"))
    return null;
  return { layout, runs };
}
