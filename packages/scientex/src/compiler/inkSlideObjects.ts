import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { matchingEnvironmentEnd } from "./syntax";
import { latexListOverlayShown, type LatexBeamerSetup } from "../latexBeamer";

// The graphic lives outside the frame. Never map its offsets into the editable fields.
export function slideTitlePicture(deck: LatexBeamerSetup, graphic = deck.titleGraphic) {
  if (!graphic) return;
  const source = maskLatexSource(graphic)
    .trim()
    .replace(/^(?:\\(?:selectlanguage\{[\w-]+\}|vspace\*?\{[-.\d]+[a-z]+\})\s*)+/u, "")
    .replace(/\\selectlanguage\{[\w-]+\}\s*$/u, "");
  const object = slideObject(source, deck);
  if (object?.name === "tikzpicture") return source.slice(object.from, object.to);
}

// Locate one complete object inside a stack of layout-only wrappers.
// Bounds always refer to the original slide, including comments and CRLF.
// A caption or any second object requires a full float reader instead.
export function slideObject(source: string, deck: LatexBeamerSetup) {
  const syntax = maskLatexSource(source);
  let fontScale = 1;
  let from = 0,
    to = source.length;
  for (let depth = 0; depth < 10; depth++) {
    const part = syntax.slice(from, to);
    const trimmed = part.trim();
    from += part.length - part.trimStart().length;
    to = from + trimmed.length;
    const reveal = /^\\(only|uncover|visible|onslide)\s*(<[^<>{}\r\n]+>)/u.exec(trimmed);
    if (reveal) {
      if (deck.redefined.has(reveal[1]!) || !latexListOverlayShown(reveal[2]!, deck)) return null;
      const group = latexSourceArgument(syntax, from + reveal[0].length);
      if (!group || group.end !== to) return null;
      const language = /^\s*\\selectlanguage\s*\{[a-zA-Z-]+\}/u.exec(group.value);
      if (language && deck.redefined.has("selectlanguage")) return null;
      from = group.from + (language?.[0].length ?? 0);
      to = group.to;
      continue;
    }
    const scale = /^\\scalebox\s*\{\s*(\d+(?:\.\d*)?|\.\d+)\s*\}/u.exec(trimmed);
    if (scale) {
      if (deck.redefined.has("scalebox")) return null;
      const group = latexSourceArgument(syntax, from + scale[0].length);
      if (!group || group.end !== to) return null;
      fontScale *= Number(scale[1]);
      from = group.from;
      to = group.to;
      continue;
    }
    const env = /^\\begin\{(figure\*?|minipage|center|tikzpicture|algorithm|algorithmic)\}/u.exec(
      trimmed,
    );
    if (!env || matchingEnvironmentEnd(source, from) !== to) return null;
    const name = env[1]!;
    if (deck.redefined.has(name.replace(/\*$/u, ""))) return null;
    if (name === "algorithm" || name === "algorithmic" || name === "tikzpicture")
      return { name, from, to, fontScale };
    from += env[0].length;
    to -= ("\\end{" + name + "}").length;
    const option = latexSourceArgument(syntax, from, "[", "]");
    if (option) from = option.end;
    if (name === "minipage") {
      const width = latexSourceArgument(syntax, from);
      if (
        !width ||
        !/^\s*(?:\d*\.?\d+)?(?:\\(?:line|text|column)width|pt|cm|in|mm)\s*$/u.test(width.value)
      )
        return null;
      from = width.end;
    }
    const prefix = /^(?:\s*\\(?:centering\b|[hv]space\*?\s*\{[^{}]*\}))*/u.exec(
      syntax.slice(from, to),
    );
    from += prefix?.[0].length ?? 0;
    const label = /\\label\s*\{[^{}\\\s]+\}\s*$/u.exec(syntax.slice(from, to));
    if (label) to = from + label.index;
    if (to <= from) return null;
  }
  return null;
}

// Starred captions have no printed algorithm number. Parse their argument
// independently, leaving the caption command and the label outside the body.
export function unnumberedAlgorithm(source: string) {
  const head = /^\\begin\{algorithm\}(?:\[[htbpH!]+\])?\s*\\caption\*/u.exec(source);
  if (!head) return null;
  const caption = latexSourceArgument(source, head[0].length);
  if (!caption) return null;
  const meta = /^\s*(?:\\label\{[^\\{}\s]+\}\s*)?(?=\\begin\{algorithmic\})/u.exec(
    source.slice(caption.end),
  );
  if (!meta) return null;
  const from = caption.end + meta[0].length;
  const to = matchingEnvironmentEnd(source, from);
  if (!to || source.slice(to).trim() !== "\\end{algorithm}") return null;
  const text = caption.value.startsWith("\\text{")
    ? latexSourceArgument(source, caption.from + 5)
    : null;
  return { caption: text?.end === caption.to ? text : caption, from, to };
}
