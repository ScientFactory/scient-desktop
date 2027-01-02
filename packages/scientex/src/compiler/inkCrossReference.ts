import { latexSourceArgument, latexWithoutComments } from "../latexSourceSyntax";
import type { LatexVisualSetup } from "./model";
import type { InkContext } from "./inkProse";
import { readLabel } from "./inkReferenceReads";
import { labelListParts } from "../latexLabelKeys";

type CrossReferenceContext = Pick<InkContext, "preamble" | "setup" | "labels" | "reads">;

// Names as English cleveref and hyperref print them. Statement names come from the document.
const CLEVER: Readonly<Record<string, readonly [short: string, full: string]>> = {
  equation: ["eq.", "equation"],
  figure: ["fig.", "figure"],
  table: ["table", "table"],
  algorithm: ["algorithm", "algorithm"],
  chapter: ["chapter", "chapter"],
  section: ["section", "section"],
  appendix: ["appendix", "appendix"],
};
const AUTO: Readonly<Record<string, string>> = {
  equation: "Equation",
  figure: "Figure",
  table: "Table",
  chapter: "chapter",
  section: "section",
  subsection: "subsection",
  subsubsection: "subsubsection",
  appendix: "Appendix",
  theorem: "Theorem",
};

interface ReferenceNames {
  readonly capitalise: boolean;
  readonly abbreviate: boolean;
  readonly lower: ReadonlyMap<string, string>;
  readonly upper: ReadonlyMap<string, string>;
  readonly auto: ReadonlyMap<string, string>;
}
const plain = (value: string) => !/[\\{}%#$&_^]/u.test(value);
const lowerFirst = (value: string) => value.charAt(0).toLowerCase() + value.slice(1);
const upperFirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const names = new WeakMap<LatexVisualSetup, ReferenceNames>();
function referenceNames(context: CrossReferenceContext): ReferenceNames {
  const known = context.setup && names.get(context.setup);
  if (known) return known;
  const source = latexWithoutComments(context.preamble);
  const options =
    /\\usepackage\s*\[([^\]]*)\]\s*\{[^{}]*\bcleveref\b[^{}]*\}/u.exec(source)?.[1] ?? "";
  const lower = new Map<string, string>();
  const upper = new Map<string, string>();
  for (const match of source.matchAll(/\\([cC])refname(?![A-Za-z@])\s*/gu)) {
    const type = latexSourceArgument(source, match.index + match[0].length);
    const name = type && latexSourceArgument(source, type.end);
    if (name && plain(name.value))
      (match[1] === "c" ? lower : upper).set(type.value.trim(), name.value.trim());
  }
  const auto = new Map<string, string>();
  for (const match of source.matchAll(
    /\\(?:def|(?:re)?newcommand\*?|providecommand\*?)\s*\{?\s*\\([A-Za-z]+)autorefname\s*\}?\s*(?=\{)/gu,
  )) {
    const name = latexSourceArgument(source, match.index + match[0].length);
    if (name && plain(name.value)) auto.set(match[1]!, name.value.trim());
  }
  const result = {
    capitalise: /\bcapitali[sz]e\b/u.test(options),
    abbreviate: !/\bnoabbrev\b/u.test(options),
    lower,
    upper,
    auto,
  };
  if (context.setup) names.set(context.setup, result);
  return result;
}

function referenceName(command: string, type: string, context: CrossReferenceContext): string {
  const { capitalise, abbreviate, lower, upper, auto } = referenceNames(context);
  const declaration = context.setup?.declarations.environments.get(type);
  const heading = type.replace(/^appendix-/u, "");
  if (command === "autoref") {
    // hyperref names a statement after its counter, and prints no name for a counter it
    // does not know. Lemmas that share the theorem counter really do read "Theorem 2".
    const counter = declaration?.counter ?? heading;
    return auto.get(counter) ?? (Object.hasOwn(AUTO, counter) ? AUTO[counter]! : "");
  }
  // A level without a name of its own takes the one above it: a subsection reads as a section,
  // and everything after `\appendix` as an appendix.
  const types =
    heading !== type
      ? ["appendix"]
      : type === "subsubsection"
        ? [type, "subsection", "section"]
        : type === "subsection"
          ? [type, "section"]
          : [type];
  const capital = command === "Cref";
  for (const candidate of types) {
    // `\Crefname` and `\crefname` each supply the other's missing name by changing its case.
    const small = lower.get(candidate);
    const large = upper.get(candidate);
    if (capital ? (large ?? small) : (small ?? large))
      return capital
        ? (large ?? upperFirst(small!))
        : (small ?? (capitalise ? large! : lowerFirst(large!)));
  }
  const base = types.at(-1)!;
  const builtin = Object.hasOwn(CLEVER, base) ? CLEVER[base]! : undefined;
  const name = builtin
    ? builtin[capital || !abbreviate ? 1 : 0]
    : (declaration?.title ?? type).toLowerCase();
  return capital || capitalise ? upperFirst(name) : name;
}

/** Read a reference, preserving its destination even if the printed page is unknown. */
export function crossReferenceText(
  command: string,
  argument: string,
  context: CrossReferenceContext,
) {
  if (
    command === "ref" ||
    command === "eqref" ||
    command === "refeq" ||
    command === "subref" ||
    command === "pageref"
  ) {
    const target = readLabel(context, argument);
    const number = command === "subref" ? target?.subfigure : target?.number;
    // Virtual pagination has no bearing on the printed page label.
    if (command === "pageref") return { text: `[${argument}]`, target, resolved: !!target };
    const value = number || "?";
    const text = command === "eqref" ? "(" + value + ")" : value;
    return { text, target, resolved: !!number };
  }
  if (command !== "cref" && command !== "Cref" && command !== "autoref") return;
  const keys = command === "autoref" ? [argument] : labelListParts(argument);
  const targets = keys.map((key) => readLabel(context, key.trim()));
  const parts = targets.map((target) => {
    if (!target?.number) return "?";
    const { number, type } = target;
    const name = type ? referenceName(command, type, context) : "";
    const value = type === "equation" && command !== "autoref" ? `(${number})` : number;
    return name ? `${name}\u00a0${value}` : value;
  });
  // Each target keeps its own name. A group has no single link destination.
  return {
    text: parts.join(", "),
    target: targets.length === 1 ? targets[0] : undefined,
    resolved: targets.every((target) => !!target?.number),
  };
}
