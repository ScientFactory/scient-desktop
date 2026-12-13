/** Comma-separated key-value options, trimmed, with commas inside braces kept in their value. */
export function latexOptionList(value: string): string[] {
  const list: string[] = [];
  let depth = 0,
    start = 0;
  for (let at = 0; at <= value.length; at++) {
    const ch = value[at];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (at === value.length || (ch === "," && depth === 0)) {
      const option = value.slice(start, at).trim();
      if (option) list.push(option);
      start = at + 1;
    }
  }
  return list;
}
