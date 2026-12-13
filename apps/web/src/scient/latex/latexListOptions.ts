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

/** Top-level options with their trimmed source spans; commas inside braces stay in their option. */
function optionTokens(source: string): { from: number; to: number; text: string }[] {
  const tokens: { from: number; to: number; text: string }[] = [];
  let depth = 0;
  let begin = 0;
  for (let at = 0; at <= source.length; at++) {
    const character = source[at];
    if (character === "\\" && at + 1 < source.length) at++;
    else if (character === "{") depth++;
    else if (character === "}") depth--;
    else if (at === source.length || (character === "," && depth === 0)) {
      const raw = source.slice(begin, at);
      const text = raw.trim();
      if (text) {
        const from = begin + raw.length - raw.trimStart().length;
        tokens.push({ from, to: from + text.length, text });
      }
      begin = at + 1;
    }
  }
  return tokens;
}

/**
 * Changes only the numbering options' own text. Every other option, the order,
 * the gaps and the line breaks between options keep their source bytes; a
 * removed option takes one separator with it and a new one goes first.
 */
export function latexListOptionsWith(
  original: string,
  next: { start: number; resume: boolean; label: string | null },
): string {
  const tokens = optionTokens(original);
  const resume = tokens.find((token) => token.text === "resume");
  const start = tokens.find((token) => /^start\s*=/u.test(token.text));
  const label = tokens.find((token) => /^label\s*=/u.test(token.text));
  const edits: { from: number; to: number; value: string }[] = [];
  const removed = new Set<(typeof tokens)[number]>();
  const inserts: string[] = [];
  const wantStart = !next.resume && next.start !== 1;
  const startOption = `start=${next.start}`;
  if (next.resume) {
    if (!resume && start) edits.push({ from: start.from, to: start.to, value: "resume" });
    else if (!resume) inserts.push("resume");
    else if (start) removed.add(start);
  } else {
    if (resume && wantStart && !start)
      edits.push({ from: resume.from, to: resume.to, value: startOption });
    else if (resume) removed.add(resume);
    if (start && !wantStart) removed.add(start);
    else if (start) {
      const digits = /\d+$/u.exec(start.text);
      if (!digits || Number(digits[0]) !== next.start)
        edits.push(
          digits
            ? { from: start.to - digits[0].length, to: start.to, value: String(next.start) }
            : { from: start.from, to: start.to, value: startOption },
        );
    } else if (wantStart && !resume) inserts.push(startOption);
  }
  if (label && next.label === null) removed.add(label);
  else if (label && parseLatexListOptions(label.text)?.label !== next.label) {
    const value = /^label\s*=\s*/u.exec(label.text)![0].length + label.from;
    const braced = original[value] === "{" && original[label.to - 1] === "}";
    edits.push(
      braced
        ? { from: value + 1, to: label.to - 1, value: next.label! }
        : { from: value, to: label.to, value: listLabelValue(next.label!) },
    );
  } else if (!label && next.label !== null) inserts.push(`label=${listLabelValue(next.label)}`);
  const kept = tokens.filter((token) => !removed.has(token));
  if (kept.length === 0) return inserts.join(",");
  for (const token of removed) {
    const index = tokens.indexOf(token);
    const following = tokens[index + 1];
    const previous = kept.findLast((candidate) => candidate.to <= token.from);
    edits.push(
      following
        ? { from: token.from, to: following.from, value: "" }
        : { from: previous!.to, to: token.to, value: "" },
    );
  }
  if (inserts.length)
    edits.push({ from: kept[0]!.from, to: kept[0]!.from, value: `${inserts.join(",")},` });
  // Removal ranges of neighbouring options can touch or overlap; merge them.
  const merged: typeof edits = [];
  for (const edit of edits.toSorted(
    (left, right) => left.from - right.from || left.to - right.to,
  )) {
    const last = merged.at(-1);
    if (last && !last.value && !edit.value && edit.from <= last.to)
      last.to = Math.max(last.to, edit.to);
    else merged.push({ ...edit });
  }
  let result = original;
  for (const edit of merged.toReversed())
    result = result.slice(0, edit.from) + edit.value + result.slice(edit.to);
  return result;
}

/** A label containing option syntax needs braces to stay one option. */
function listLabelValue(label: string): string {
  return /[,=[\]]/u.test(label) ? `{${label}}` : label;
}
