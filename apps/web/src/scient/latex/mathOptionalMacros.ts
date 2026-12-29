import type { DocumentMathMacro } from "./latexDocumentMacros";
import { unsupportedQuantity } from "./mathQuantities";
import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

// MathLive takes fixed arity calls. Compile a default form and a distinct
// explicit form. Only recognize templates with a provable inverse.
export const optionalPrefix = "scientExplicitOption";
export type OptionalMathForm = "fraction" | "evaluation";

/** Accept a single argument under a bounded chain of reversible native commands. */
export function argumentShells(template: string, parameter: string) {
  const shells: string[] = [];
  while (template !== parameter) {
    const shell =
      /^\\(?:sqrt|overline|underline|mathrm|mathsf|mathbb|mathcal|mathfrak|mathbf|mathit|mathtt)(?=\{)/u.exec(
        template,
      )?.[0];
    if (!shell || shells.length >= 8) return null;
    const group = latexSourceArgument(template, shell.length);
    if (group?.end !== template.length) return null;
    shells.push(shell);
    template = group.value;
  }
  return shells;
}

export function optionalMathDefinition(body: string, fallback: string, args: number) {
  if (args !== 2) return null;
  const fraction = /^(\\[dt]?(?:frac|binom))\{#1\}\{(.*)\}$/u.exec(body.trim());
  if (fraction && /^[A-Za-z0-9]{1,32}$/u.test(fallback) && argumentShells(fraction[2]!, "#2")) {
    return {
      def: fraction[0].replace("#1", fallback).replace("#2", "#1"),
      optional: "fraction" as const,
    };
  }
  // The AMS evaluation-bar idiom compares one token with \right. Match the
  // complete definition, including the false path, without executing TeX.
  if (
    fallback.trim() === "\\right" &&
    (/^\s*\\relax\s*\\ifx\s*#1\\right\s*\\relax\s*\\left\s*\.\\fi\s*#2#1\\rvert\s*$/u.test(body) ||
      /^\s*(?:\\relax\s*)?\\ifx\s*#1\\right\s*(?:\\relax\s*)?\\left\s*\.\s*#2\\right\s*\\rvert\s*\\else\s*#2#1\\rvert\s*\\fi\s*$/u.test(
        body,
      ))
  ) {
    return { def: "\\left.#1\\right\\rvert", optional: "evaluation" as const };
  }
  return null;
}

export function withOptionalForms(macros: Readonly<Record<string, DocumentMathMacro>>) {
  const forms: Record<string, DocumentMathMacro> = { ...macros };
  forms.allowbreak ??= { def: "\\kern0pt", args: 0, expand: false, captureSelection: true };
  for (const [name, macro] of Object.entries(macros)) {
    if (!macro.optional || Object.hasOwn(macros, optionalPrefix + name)) continue;
    const def =
      macro.optional === "evaluation"
        ? "#2#1\\rvert"
        : macro.def.replace("#1", "#2").replace(/\{[A-Za-z0-9]+\}/u, "{#1}");
    forms[optionalPrefix + name] = { def, args: 2, captureSelection: true, expand: false };
  }
  return forms;
}

function formOf(value: unknown) {
  return value && typeof value === "object" && "optional" in value ? value.optional : null;
}

export function validMathOption(form: unknown, option: string) {
  // A multi-token value would change what \ifx consumes. Keep it in Source.
  return form === "evaluation"
    ? /^(?:[0-9]|\\(?:big|Big|bigg|Bigg)r)$/u.test(option)
    : form === "fraction" && /^[A-Za-z0-9]{1,32}$/u.test(option);
}

export function unsupportedMathOption(
  source: string,
  macros: Readonly<Record<string, DocumentMathMacro>>,
) {
  if (unsupportedQuantity(source, macros)) return true;
  if (!source.includes("[")) return false;
  return latexSourceCommands(source).some(({ name, to }) => {
    const form = macros[name]?.optional;
    if (!form || !/^\s*\[/u.test(source.slice(to))) return false;
    const option = latexSourceArgument(source, to, "[", "]");
    return (
      !option || !validMathOption(form, option.value) || !latexSourceArgument(source, option.end)
    );
  });
}

export function optionalMathInput(source: string, macros?: Readonly<Record<string, unknown>>) {
  if (!macros || !source.includes("[")) return source;
  for (const { name, from, to } of latexSourceCommands(source).toReversed()) {
    const form = formOf(macros[name]);
    if (!form || Object.hasOwn(macros, optionalPrefix + name)) continue;
    const option = latexSourceArgument(source, to, "[", "]");
    if (!option || !validMathOption(form, option.value) || !latexSourceArgument(source, option.end))
      continue;
    source =
      source.slice(0, from) +
      "\\" +
      optionalPrefix +
      name +
      "{" +
      option.value +
      "}" +
      source.slice(option.end);
  }
  return source;
}
