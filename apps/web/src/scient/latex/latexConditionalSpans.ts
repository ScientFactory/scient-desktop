import { type LatexOwnText, latexConditionalHere } from "./latexOwnText";
import { maskLatexSource } from "./latexSourceSyntax";

/**
 * The end of the conditional `\if…` at `at` opens, past its `\fi` and the spaces TeX skips
 * after it; null when no `\fi` in `source` closes it or a loop's `\if` stands inside. `own` is
 * the document's own text, which says which names are conditionals; one not proved either way
 * is read as one, so its span stays as written.
 */
export function latexConditionalEnd(source: string, at: number, own: LatexOwnText): number | null {
  const masked = maskLatexSource(source, { literals: true });
  const tokens = /\\([A-Za-z@]+)/gu;
  tokens.lastIndex = at;
  let depth = 0;
  for (let token; (token = tokens.exec(masked));) {
    const name = token[1]!;
    const after = token.index + token[0].length;
    if (depth === 0 && token.index !== at) return null;
    if (name === "loop") return null;
    if (name === "newif") {
      tokens.lastIndex = after + (/^\s*\\[A-Za-z@]+/u.exec(masked.slice(after))?.[0].length ?? 0);
    } else if (name === "fi") {
      if (--depth === 0)
        return after + /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(after))![0].length;
    } else if (latexConditionalHere(name, masked, after, own) !== false) depth++;
  }
  return null;
}

/**
 * A list's setup before its first item with each conditional in it cut out: `rest` is read as
 * setup, each piece kept as written. Null when a conditional there is not closed there.
 */
export function latexLeadConditionals(
  lead: string,
  own: LatexOwnText,
): { rest: string; pieces: string[] } | null {
  const masked = maskLatexSource(lead, { literals: true });
  let rest = "";
  const pieces: string[] = [];
  let cursor = 0;
  for (const word of masked.matchAll(/\\([A-Za-z@]+)/gu)) {
    if (word.index < cursor) continue;
    if (latexConditionalHere(word[1]!, masked, word.index + word[0].length, own) === false)
      continue;
    const end = latexConditionalEnd(lead, word.index, own);
    if (end === null) return null;
    rest += lead.slice(cursor, word.index);
    pieces.push(lead.slice(word.index, end).trimEnd());
    cursor = end;
  }
  return { rest: rest + lead.slice(cursor), pieces };
}
