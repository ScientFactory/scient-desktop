import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

/** A label is a literal argument, not an identifier. Inner groups survive in
 * the key. Decline control sequences, active characters and TeX's ^^ escapes. */
export function literalLabelKey(value: string): string | undefined {
  if (!value.trim() || /[\\%#~]|\^\^/u.test(value)) return;
  if (/[{}]/u.test(value) && latexSourceArgument(`{${value}}`, 0)?.value !== value) return;
  return value.replace(/\s+/gu, " ");
}

/** Split only at commas outside groups. Preserve spelling for source edits. */
export function labelListParts(value: string): string[] {
  if (!value.includes(",") || !value.includes("{")) return value.split(",");
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\") i++;
    else if (value[i] === "{") {
      const group = latexSourceArgument(value, i);
      if (!group) break;
      i = group.end - 1;
    } else if (value[i] === ",") {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/** One reference, including an existing key with internal spaces. Never turn
 * the input into a second argument, command, or multi-reference list. */
export function canInsertLabelKey(key: string, known: boolean) {
  return (
    literalLabelKey(key) === key &&
    !/[\u0000-\u001f\u007f]/u.test(key) &&
    (known || (!/\s/u.test(key) && labelListParts(key).length === 1))
  );
}

/** Read the argument after the \label token, including cleveref's optional type. */
export function labelArgument(source: string, at: number) {
  const type = latexSourceArgument(source, at, "[", "]");
  return latexSourceArgument(source, type?.end ?? at);
}

export function leadingLabel(source: string, from: number, to: number) {
  const prefix = /^\s*\\label(?![A-Za-z@])/u.exec(source.slice(from, to));
  if (!prefix) return;
  const argument = labelArgument(source, from + prefix[0].length);
  if (!argument || argument.end > to) return;
  const key = literalLabelKey(argument.value);
  if (key) return { key, end: argument.end };
}

export function labelsIn(source: string): string[] {
  const keys: string[] = [];
  if (source.includes("\\label")) {
    for (const command of latexSourceCommands(source)) {
      if (command.name !== "label") continue;
      const arg = labelArgument(source, command.to);
      const key = arg && literalLabelKey(arg.value);
      if (key) keys.push(key);
    }
  }
  return keys;
}
