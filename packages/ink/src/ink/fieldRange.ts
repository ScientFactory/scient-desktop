// Most fields print one UTF-16 unit for each source unit. A math alphabet can
// also print a supplementary character for an ASCII letter or digit (k → 𝕜).
// Keep a map only for fields that need it. Each substitution is one code point.
const remapped = new WeakMap<Element, { source: string; positions: number[] }>();

export function mapAlphabetField(field: Element, source: string) {
  const printed = field.textContent;
  if (!source || !printed || printed.length === source.length) return;
  const positions = new Array<number>(source.length + 1);
  positions[0] = 0;
  let offset = 0;
  let at = 0;
  for (const letter of source) {
    const width = printed.codePointAt(offset)! > 0xffff ? 2 : 1;
    if (letter.length === 2) positions[++at] = offset + 1;
    offset += width;
    positions[++at] = offset;
  }
  remapped.set(field, { source, positions });
}

export function fieldText(field: Element) {
  return remapped.get(field)?.source ?? field.textContent ?? "";
}

export function fieldOffset(field: Element, printed: number) {
  return remapped.get(field)?.positions.findLastIndex((offset) => offset <= printed) ?? printed;
}

// A single editable field may contain several MathML tokens. Keep offsets
// in the original UTF-16 text for caret, search and selection alike.
export function fieldRange(field: Element, from: number, to: number) {
  const positions = remapped.get(field)?.positions;
  if (positions) {
    from = positions[from] ?? positions.at(-1)!;
    to = positions[to] ?? positions.at(-1)!;
  }
  const range = document.createRange();
  const first = field.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) {
    const length = first.textContent?.length ?? 0;
    range.setStart(first, Math.min(from, length));
    range.setEnd(first, Math.min(to, length));
    return range;
  }
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  let at = 0,
    started = false;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const end = at + (text.textContent?.length ?? 0);
    if (!started && (from < end || (from === end && from === to))) {
      range.setStart(text, from - at);
      started = true;
    }
    if (started && to <= end) {
      range.setEnd(text, to - at);
      return range;
    }
    at = end;
  }
  return null;
}
