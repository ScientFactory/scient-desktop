const pageGap = 24;
const pageBreak = /^\s*\\(?:newpage|clearpage)\s*$/u;

/** Block positions in document pixels. Page numbers start at one. */
export function planPages(
  rows: readonly { text: string; height: number }[],
  pageHeight: number,
): { tops: number[]; pages: number[]; count: number; height: number } {
  if (!Number.isFinite(pageHeight) || pageHeight <= 0) throw new RangeError("Invalid page height");
  const tops: number[] = [];
  const pages: number[] = [];
  let count = rows.length ? 1 : 0;
  let top = 0;
  let used = 0;
  let pending = false;
  let nextNonblank = 0;

  for (let i = 0; i < rows.length; i++) {
    const { text, height } = rows[i]!;
    if (!Number.isFinite(height) || height < 0) throw new RangeError("Invalid block height");

    // A break is itself an editable line. Keep consecutive markers together,
    // including intervening blank lines. Don't open a sheet just for a final LF.
    const marker = pageBreak.test(text);
    if (pending && nextNonblank < i) {
      nextNonblank = i;
      while (nextNonblank < rows.length && !rows[nextNonblank]!.text.trim()) nextNonblank++;
    }
    const advance = pending
      ? nextNonblank < rows.length && !pageBreak.test(rows[nextNonblank]!.text)
      : !marker && used > 0 && used + height > pageHeight;
    if (advance) {
      // Indivisible oversize blocks extend their sheet instead of clipping
      // the bottom or overlapping the next sheet.
      top += Math.max(pageHeight, used) + pageGap;
      count++;
      used = 0;
      pending = false;
    }
    tops.push(top + used);
    pages.push(count);
    used += height;
    if (marker) pending = true;
  }
  return { tops, pages, count, height: count ? top + Math.max(pageHeight, used) : 0 };
}
