import { latexDisplayMathKind } from "./latexDisplayMathKinds";

/** Keep the math body intact when switching between display layouts. */
export function alignedMathBody(tex: string, environment?: string | null): string {
  if (environment === "align" || environment === "align*") return tex;
  const aligned = /^\\begin\{aligned\}([\s\S]*)\\end\{aligned\}$/u.exec(tex.trim());
  if (aligned) return aligned[1]!.trim();
  // Only align at a top-level equals sign, never inside a matrix or argument.
  let depth = 0;
  let environments = 0;
  for (let at = 0; at < tex.length; at++) {
    if (tex[at] === "\\") {
      const command = /^\\(begin|end)\{[^{}]+\}/u.exec(tex.slice(at));
      if (command) {
        environments += command[1] === "begin" ? 1 : -1;
        at += command[0].length - 1;
      } else at++;
    } else if (tex[at] === "{") depth++;
    else if (tex[at] === "}") depth--;
    else if (tex[at] === "=" && depth === 0 && environments === 0) {
      return [tex.slice(0, at) + "&" + tex.slice(at), "{} & {}"].join(" " + String.raw`\\` + "\n");
    }
  }
  return [tex + " & {}", "{} & {}"].join(" " + String.raw`\\` + "\n");
}

export function isAlignedMath(tex: string, environment?: string | null): boolean {
  return (
    environment === "align" ||
    environment === "align*" ||
    /^\\begin\{aligned\}[\s\S]*\\end\{aligned\}$/u.test(tex.trim())
  );
}

/** The math field's value: an outer display's rows inside the field's own wrapper. */
export function mathFieldSource(tex: string, environment: string | null): string {
  const inner = latexDisplayMathKind(environment)?.field;
  return inner ? `${inner.opening}${tex}${inner.closing}` : tex;
}

export function mathEnvironmentBody(tex: string, environment: string | null): string {
  const inner = latexDisplayMathKind(environment)?.field;
  return inner && tex.startsWith(inner.opening) && tex.endsWith(inner.closing)
    ? tex.slice(inner.opening.length, -inner.closing.length).trim()
    : tex;
}

/**
 * A formula after a placement change (inline, bracket, `$$`, aligned or another environment).
 * Null when its rows would put one outer display inside another, which does not compile:
 * a multline only changes its star.
 */
export function mathPlacementAttributes(
  tex: string,
  environment: string | null,
  placement: string,
): {
  readonly tex: string;
  readonly environment: string | null;
  readonly wrapper: "paren" | "dollar" | "bracket" | "double-dollar";
} | null {
  const align = placement === "aligned-equations";
  const next = align
    ? "align*"
    : placement.startsWith("environment:")
      ? placement.slice("environment:".length)
      : null;
  const family = (name: string | null) => name?.replace(/\*$/u, "") ?? null;
  if (latexDisplayMathKind(environment)?.fieldIsOuter && family(next) !== family(environment))
    return null;
  const field = mathFieldSource(tex, environment);
  return {
    tex: align ? alignedMathBody(field) : mathEnvironmentBody(field, next),
    environment: next,
    wrapper:
      placement === "inline-dollar"
        ? "dollar"
        : placement === "display-dollar"
          ? "double-dollar"
          : placement.startsWith("inline-")
            ? "paren"
            : "bracket",
  };
}
