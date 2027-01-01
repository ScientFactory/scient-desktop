import {
  latexDocumentBoundary,
  latexLexicalFacts,
  latexLoopEnd,
  latexSourceArgument,
  maskLatexSource,
  type LatexSourceRange,
} from "./latexSourceSyntax";

export type DocumentProgram = LatexSourceRange & { counter?: string };

// Find complete source invocations only. A program can contain blank lines,
// displays and paragraphs that would otherwise become independent Ink fields.
// A missing delimiter never authorizes taking the rest of the document.
export function latexDocumentPrograms(source: string): DocumentProgram[] {
  if (source.length > 1_000_000 || !/\\(?:loop|foreach|ExplSyntaxOn|directlua)\b/u.test(source))
    return [];
  const { commands, uncertain } = latexLexicalFacts(source);
  const boundary = latexDocumentBoundary(source, commands);
  if (!boundary || uncertain.length) return [];
  const clean = maskLatexSource(source, { literals: true });
  const preamble = clean.slice(0, boundary.from);
  const literalCounters = !/\\(?:catcode|let|def|gdef|edef|xdef)\b/u.test(preamble);
  const counts = new Set<string>();
  for (const [i, cmd] of commands.entries()) {
    if (cmd.from >= boundary.from) break;
    const next = commands[i + 1];
    if (
      cmd.name === "newcount" &&
      !cmd.depth &&
      next &&
      !next.depth &&
      next.to <= boundary.from &&
      /^[A-Za-z]+$/u.test(next.name) &&
      !clean.slice(cmd.to, next.from).trim()
    )
      counts.add(next.name);
  }
  const uses = new Map<string, LatexSourceRange>();
  const body = commands.filter((cmd) => cmd.from >= boundary.bodyFrom && cmd.to <= boundary.bodyTo);
  for (const cmd of body) {
    if (!counts.has(cmd.name)) continue;
    const span = uses.get(cmd.name);
    if (span) span.to = cmd.to;
    else uses.set(cmd.name, { from: cmd.from, to: cmd.to });
  }

  const programs: DocumentProgram[] = [];
  const environments: string[] = [];
  let skip = boundary.bodyFrom;
  let conditional = 0;
  for (const [i, cmd] of body.entries()) {
    if (cmd.depth || cmd.from < skip || clean[cmd.from] !== "\\") continue;
    if (cmd.name === "begin" || cmd.name === "end") {
      const env = latexSourceArgument(clean, cmd.to);
      if (!env) break;
      if (cmd.name === "begin") environments.push(env.value);
      else if (environments.pop() !== env.value) break;
      continue;
    }
    if (environments.length) continue;
    if (cmd.name.startsWith("if") && body[i - 1]?.name !== "newif") conditional++;
    if (cmd.name === "fi" && conditional) conditional--;
    if (conditional) continue;

    let from = cmd.from,
      to: number | undefined,
      counter: string | undefined;
    if (cmd.name === "loop") {
      to = latexLoopEnd(clean, cmd.to) ?? undefined;
      if (!to) break;
      // Do not mistake an inner terminator for the closing token of an
      // incomplete or ungrouped nested loop.
      let nested = false;
      for (let j = i + 1; j < body.length && body[j]!.from < to; j++)
        if (!body[j]!.depth && body[j]!.name === "loop") nested = true;
      if (nested) break;
      const prev = body[i - 1];
      if (
        prev &&
        !prev.depth &&
        prev.from >= skip &&
        counts.has(prev.name) &&
        /^\s*=\s*\d+\s*$/u.test(clean.slice(prev.to, cmd.from))
      ) {
        from = prev.from;
        const span = uses.get(prev.name)!;
        // The physical register must be private to this invocation.
        if (span.from === from && span.to <= to && literalCounters) counter = prev.name;
      }
    } else if (cmd.name === "ExplSyntaxOn") {
      let depth = 1;
      for (let j = i + 1; j < body.length; j++) {
        const next = body[j]!;
        if (next.depth) continue;
        if (next.name === "ExplSyntaxOn") depth++;
        if (next.name === "ExplSyntaxOff" && !--depth) {
          to = next.to;
          break;
        }
      }
      if (!to) break;
    } else if (cmd.name === "directlua") {
      to = latexSourceArgument(clean, cmd.to)?.end;
    } else if (cmd.name === "foreach") {
      const head = /^\s*\\[A-Za-z]+\s+in\s*/u.exec(clean.slice(cmd.to));
      const list = head && latexSourceArgument(clean, cmd.to + head[0].length);
      if (list) to = latexSourceArgument(clean, list.end)?.end;
    }
    if (!to || to > boundary.bodyTo) continue;
    programs.push(counter ? { from, to, counter } : { from, to });
    skip = to;
  }
  return programs;
}
