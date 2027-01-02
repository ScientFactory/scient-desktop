import { latexSourceArgument } from "./latexSourceSyntax";

/** The fences of a `\DeclarePairedDelimiter` command, as written. */
export type MathDelimiters = readonly [left: string, right: string];

// One delimiter token that a fixed or automatic size can be given to.
const delimiter =
  /^(?:[()[\]|/]|\\(?:[{}|]|[lr]?(?:vert|Vert)|[lr](?:brace|brack|ceil|floor|angle))(?![A-Za-z]))/u;

/** The two fences after the name in `\DeclarePairedDelimiter\abs{\lvert}{\rvert}`. */
export function declaredDelimiters(source: string, from: number) {
  let at = from;
  const readFence = () => {
    while (/\s/u.test(source[at] ?? "")) at++;
    const group = latexSourceArgument(source, at);
    const text = group ? group.value.trim() : source.slice(at);
    const token = delimiter.exec(text)?.[0];
    if (!token || (group && token !== text)) return null;
    at = group?.end ?? at + token.length;
    return token;
  };
  const left = readFence();
  const right = left && readFence();
  return left && right ? { fences: [left, right] as const, end: at } : null;
}

const fenced = ([left, right]: MathDelimiters, open: string, close: string) =>
  `${open}${left}#1${close}${right}`;

export const unscaledDelimiters = (fences: MathDelimiters) => fenced(fences, "", "");

/**
 * What the star or size after a call makes of its definition: `\abs{x}`, `\abs*{x}` or
 * `\abs[\big]{x}`. Null for any other option, whose delimiters are not known.
 */
export function pairedDelimiterForm(fences: MathDelimiters, source: string, at: number) {
  const option = /(?:\*|\[\s*(?:\\([bB]igg?)\s*)?\])?\s*/uy;
  option.lastIndex = at;
  const match = option.exec(source);
  if (!match || source[option.lastIndex] === "[") return null;
  const size = match[1];
  const def = match[0].startsWith("*")
    ? fenced(fences, "\\left", "\\right")
    : size
      ? fenced(fences, `\\${size}l`, `\\${size}r`)
      : unscaledDelimiters(fences);
  return { def, end: option.lastIndex };
}
