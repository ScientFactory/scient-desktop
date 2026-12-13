import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

/** Each label key the source defines, with how many times. */
function labelCounts(source: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const command of latexSourceCommands(source)) {
    if (command.name !== "label") continue;
    const key = latexSourceArgument(source, command.to)?.value;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Label keys defined more than once: a reference to one has no definite number. */
export function latexRepeatedLabels(source: string): string[] {
  return [...labelCounts(source)].flatMap(([key, count]) => (count > 1 ? [key] : []));
}

/** Whether an edit defines a label key again: more often than before, and more than once. */
export function latexRepeatsLabel(before: string, after: string): boolean {
  if (!after.includes("\\label")) return false;
  const was = labelCounts(before);
  return [...labelCounts(after)].some(([key, count]) => count > 1 && count > (was.get(key) ?? 0));
}
