import { latexDocumentPrograms, type DocumentProgram } from "./latexDocumentPrograms";
import type { DocumentMathMacro } from "./latexDocumentMacros";

export interface DocumentLoopExpansion {
  from: number;
  to: number;
  raw: string;
  expanded: string;
}

/** Locate one literal loop at document scope; nested environments own their adapters. */
export function expandLatexDocumentLoop(
  source: string,
  macros: Readonly<Record<string, DocumentMathMacro>>,
): DocumentLoopExpansion | null {
  const programs = latexDocumentPrograms(source);
  return programs.length === 1 ? expandIsolatedLoop(source, programs[0]!, macros) : null;
}

export function expandIsolatedLoop(
  source: string,
  program: DocumentProgram,
  macros: Readonly<Record<string, DocumentMathMacro>>,
): DocumentLoopExpansion | null {
  if (!program.counter || program.to - program.from > 24000) return null;
  const raw = source.slice(program.from, program.to);
  const match =
    /^\\([A-Za-z]+)\s*=\s*(\d+)\s*\\loop\s*\\advance\s*\\\1\s+by\s+1\s*([\s\S]*?)\\ifnum\s*\\\1\s*<\s*(\d+)\s*\\repeat$/u.exec(
      raw,
    );
  if (!match || match[1] !== program.counter) return null;
  const start = Number(match[2]),
    end = Number(match[4]);
  if (start >= end || end - start > 100 || end > 10000) return null;
  const counter = new RegExp(`\\\\${match[1]}(?![A-Za-z])`, "u");
  let template = match[3]!;
  const unsupported =
    /\\(?:loop|repeat|advance|if[A-Za-z]*|else|fi|newcount|newcommand|renewcommand|def|gdef|edef|xdef|let|catcode|input|include|directlua|write|foreach|ExplSyntaxOn|verb|begin\{(?:verbatim|lstlisting))\b/u;
  if (unsupported.test(template)) return null;
  // Expand only safe, zero-argument paragraph macros. Keep math calls intact.
  for (let depth = 0; depth < 8; depth++) {
    let changed = false;
    let remaining = 20000;
    template = template.replace(/\\([A-Za-z]+)\b[\t ]*/gu, (token, name: string) => {
      const macro = macros[name];
      if (!macro || macro.args !== 0 || !/\\par\b/u.test(macro.def)) return token;
      remaining -= macro.def.length + 1;
      if (remaining < 0) return token;
      changed = true;
      return macro.def + "\n";
    });
    if (remaining < 0 || template.length > 20000) return null;
    if (!changed) break;
    if (depth === 7) return null;
  }
  if (unsupported.test(template)) return null;
  const readCounter = new RegExp(`\\\\the\\s*\\\\${match[1]}(?![A-Za-z])`, "gu");
  const expanded = Array.from({ length: end - start }, (_, index) =>
    template.replace(readCounter, String(start + index + 1)),
  ).join("\n");
  if (expanded.length > 250000 || counter.test(expanded)) return null;
  return { from: program.from, to: program.to, raw, expanded };
}

/** A generated block points to its owning loop, never to invented physical offsets. */
export function documentLoopSourceRange(
  expansion: DocumentLoopExpansion,
  from: number,
  to: number,
) {
  const virtualEnd = expansion.from + expansion.expanded.length;
  if (to <= expansion.from) return { from, to };
  if (from >= virtualEnd) {
    const delta = expansion.to - virtualEnd;
    return { from: from + delta, to: to + delta };
  }
  return { from: expansion.from, to: expansion.to };
}
