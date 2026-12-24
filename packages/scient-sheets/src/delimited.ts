/**
 * Splits copied cells or a CSV file into rows. Quoted fields may hold separators and line breaks; a quote that
 * does not start a field is an ordinary character, as in 5" pipe.
 */
export function parseDelimited(input: string, separator?: string): string[][] {
  const source = input.replace(/^\ufeff/, "");
  const by = separator ?? guessSeparator(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at <= source.length) {
    let field = "";
    const close = source[at] === '"' ? closingQuote(source, at) : -1;
    const after = source[close + 1];
    // A quoted field ends at a separator or line end; anything else means the quote was just a character.
    if (close > 0 && (after === undefined || after === by || after === "\n" || after === "\r")) {
      field = source.slice(at + 1, close).replaceAll('""', '"');
      at = close + 1;
    } else {
      let end = at;
      while (
        end < source.length &&
        source[end] !== by &&
        source[end] !== "\n" &&
        source[end] !== "\r"
      )
        end++;
      field = source.slice(at, end);
      at = end;
    }
    row.push(field);
    if (at >= source.length) break;
    if (source[at] === by) {
      at++;
      continue;
    }
    at += source[at] === "\r" && source[at + 1] === "\n" ? 2 : 1;
    rows.push(row);
    row = [];
    // The line break at the end of the last row starts no new one.
    if (at === source.length) return rows;
  }
  rows.push(row);
  return rows;
}

function closingQuote(source: string, from: number): number {
  let at = source.indexOf('"', from + 1);
  while (at >= 0 && source[at + 1] === '"') at = source.indexOf('"', at + 2);
  return at;
}

/** The separator that splits the first lines into the same number of fields, preferring the most fields. */
function guessSeparator(source: string): string {
  const head = source.slice(0, 20_000);
  let best = { separator: ",", fields: 1 };
  for (const separator of ["\t", ";", ","]) {
    const rows = parseDelimited(head, separator).slice(0, 20);
    if (head.length < source.length && rows.length > 1) rows.pop();
    const fields = rows[0]?.length ?? 1;
    if (fields > best.fields && rows.every((row) => row.length === fields))
      best = { separator, fields };
  }
  return best.separator;
}
