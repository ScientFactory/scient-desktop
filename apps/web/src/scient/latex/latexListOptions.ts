import { latexLayoutLength } from "./latexPageLayouts";

const listCounters = {
  arabic: "decimal",
  alph: "lower-alpha",
  Alph: "upper-alpha",
  roman: "lower-roman",
  Roman: "upper-roman",
} as const;

/** enumitem's spacing switches and the lengths each sets to zero. */
const spacingFlags = {
  nosep: ["topsep", "partopsep", "itemsep", "parsep"],
  nolistsep: ["topsep", "partopsep", "itemsep", "parsep"],
  noitemsep: ["itemsep", "parsep"],
} as const;

/** Recognize enumitem's ordinary numbering options without executing label macros. */
export function parseLatexListOptions(source: string) {
  let start = 1;
  let resume = false;
  let label: string | null = null;
  const seen = new Set<string>();
  const layout: Record<string, string> = {};
  for (const option of source.split(",")) {
    const value = option.trim();
    if (!value && !source.trim()) continue;
    const key = value.split("=", 1)[0]!.trim();
    if (seen.has(key)) return null;
    seen.add(key);
    if (value === "resume") resume = true;
    else if (/^start\s*=\s*\d+$/u.test(value)) start = Number(value.split("=")[1]);
    else if (/^label\s*=/u.test(value)) {
      const raw = value.slice(value.indexOf("=") + 1).trim();
      label = raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1, -1) : raw;
      if (!latexListLabelPresentation(label)) return null;
    } else if (Object.hasOwn(spacingFlags, value)) {
      // Later options override earlier ones, as in enumitem. Own keys only:
      // an option named after an inherited property is an unknown option.
      for (const name of spacingFlags[value as keyof typeof spacingFlags]) layout[name] = "0pt";
    } else if (["leftmargin", "itemsep", "topsep", "parsep", "partopsep"].includes(key)) {
      const length = value.slice(value.indexOf("=") + 1).trim();
      if (!value.includes("=") || !latexLayoutLength(length) || length.startsWith("-")) return null;
      layout[key] = length;
    } else return null;
  }
  if (!Number.isSafeInteger(start) || start < 1 || (resume && seen.has("start"))) return null;
  return { start, resume, label, layout };
}

export function latexListLabelPresentation(label: string) {
  const match = /^([([]?)\\(arabic|alph|Alph|roman|Roman)\*([)\].:]?)$/u.exec(label);
  if (!match) return null;
  const counter = match[2] as keyof typeof listCounters;
  return { style: listCounters[counter], prefix: match[1]!, suffix: match[3]! };
}

export function latexListOptionsSource(
  original: string | null | undefined,
  start: number,
  resume: boolean,
): string | null {
  const parsed = parseLatexListOptions(original ?? "");
  if (!parsed) return null;
  if (parsed.start === start && parsed.resume === resume) return original ? `[${original}]` : "";
  const options = latexListOptionsWith(original ?? "", { start, resume, label: parsed.label });
  return options ? `[${options}]` : "";
}

/**
 * Rewrites only the numbering options. Spacing and other options keep their
 * source spelling, so changing the numbering never drops `nosep` or a margin.
 */
export function latexListOptionsWith(
  original: string,
  next: { start: number; resume: boolean; label: string | null },
): string {
  const options = original
    .split(",")
    .map((option) => option.trim())
    .filter(Boolean);
  const numbering = (option: string) => option === "resume" || /^(?:start|label)\s*=/u.test(option);
  const label = options.find((option) => /^label\s*=/u.test(option));
  return [
    ...(next.resume ? ["resume"] : next.start !== 1 ? [`start=${next.start}`] : []),
    ...(next.label === null
      ? []
      : [
          label && parseLatexListOptions(label)?.label === next.label
            ? label
            : `label=${next.label}`,
        ]),
    ...options.filter((option) => !numbering(option)),
  ].join(",");
}
