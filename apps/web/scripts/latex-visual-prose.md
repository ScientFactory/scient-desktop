# Compare Visual prose with a PDF

Run from `apps/web` with Python 3.10+ and Poppler. Use the same edition and build inputs for the PDF and both Visual captures. The script reads local files, writes JSON to stdout, and omits excerpts unless given `--show-text`.

```sh
pdftotext -bbox -enc UTF-8 paper.pdf words.html
python scripts/latex-visual-prose.py words.html candidate-layout.json > prose.json
python scripts/latex-visual-prose.py words.html candidate-layout.json --baseline earlier-layout.json > changes.json
```

The capture must record every Visual sheet as `[top, height]` in unscaled CSS pixels and each painted block once, in document coordinates. Supply the complete DOM text in `text`, including the end of each paragraph. The count of unpainted blocks must equal `pageBreaks`. Never compare a single virtualized viewport with an entire PDF.

Exit 2 indicates unusable input. Exit 1 means the page count or a phrase needs review. With a baseline, existing findings on the same pages remain visible but do not trigger the exit code. A changed discrepancy requires inspection even if the page distance improved. A successful exit says nothing about PDF pages listed in `unmeasuredPages`.

The script samples disjoint sequences of 20 letters within PDF lines, retaining only unique phrases. Matching ignores whitespace, punctuation, numbers, case and typographic ligatures. A phrase that falls in a Visual block spanning multiple sheets has uncertain placement. Inspect the reported PDF page and vertical coordinate in points alongside the zero-based Visual block IDs. A missing phrase can indicate different text extraction or reading order. DOM text alone cannot establish that a glyph is visible. Keep separate checks for math, tables, clipped content, links and page images.

## Measure wrapped lines in the Playwright capture

From the repository root, inject the helper once before mounting Ink in the offline browser. It records canvas text during painting. Wait for fonts and layout to settle before visiting each sheet.

```js
await page.addScriptTag({ path: "apps/web/scripts/latex-visual-lines.js" });
// Mount the document here.
await page.evaluate(() => document.fonts.ready);
```

Inside the loop's existing `page.evaluate` call, use the same page origin for line and block coordinates. Use the helper to supply both text and line geometry in each row. Keep collecting sheet positions and retaining the latest row per block as before.

```js
const originY = document.getElementById("paper").getBoundingClientRect().top;
const rows = Array.from(document.querySelectorAll("[data-block]"), (e) => ({
  i: Number(e.dataset.block),
  y: e.getBoundingClientRect().top - originY,
  h: e.offsetHeight,
  ...window.captureInkRow(e, originY),
}));
```

Run this only during offline capture, at 100% scale with no CSS transforms. Each tuple is `[from, to, top, bottom]` with a half-open UTF-16 range into the captured text. DOM rows use range rectangles. Canvas rows use painted text and glyph bounds in draw order, excluding spaces skipped by the painter. Canvas ink tops and DOM line boxes can differ slightly even on the same baseline. The helper bisects wrapped ranges and groups adjacent text with identical vertical bounds. A single rendered line can have several fragments. A pair of null coordinates means the text has no measurable box. The checker validates continuous offsets and maps each phrase to its actual fragments. Only phrases touching more than one sheet remain ambiguous when measured this way.

With line data the report includes vertical distances for unique same-page matches. Positive distances mean Visual runs lower on the page. The positions compare the first letter's range top to Poppler's first word top. Font metrics can shift these boxes even when baselines coincide. The metric is informational until you choose a tolerance in PDF points. This example uses 12 points.

```sh
python apps/web/scripts/latex-visual-prose.py words.html candidate-layout.json --max-dy-pt 12
```

The optional tolerance requires line data in every text-bearing row of both captures. An existing over-limit match needs review again if absolute drift increases. Older captures without line data still support page checks when the tolerance is omitted.

## Example with identical page counts

Save this minimal Poppler excerpt as `words.html`.

```xml
<doc>
  <page><word xMin="10" xMax="110" yMin="25" yMax="37">Overlapping</word>
        <word xMin="114" xMax="200" yMin="25" yMax="37">paragraphs</word></page>
  <page><word xMin="10" xMax="110" yMin="25" yMax="37">Independent</word>
        <word xMin="114" xMax="200" yMin="25" yMax="37">references</word></page>
</doc>
```

Save the following as `candidate-layout.json`.

```json
{
  "pages": 2,
  "sheets": { "1": [0, 800], "2": [824, 800] },
  "blocks": 2,
  "rows": [
    { "i": 0, "y": 40, "h": 20, "text": "Overview" },
    { "i": 1, "y": 864, "h": 20, "text": "Overlapping paragraphs" }
  ]
}
```

The expected findings are a displaced phrase from page 1 and a missing phrase from page 2. Both captures contain two pages.

To illustrate line-level placement, replace the second row with this version. The emoji consumes two UTF-16 units on page 1. Both lines of the phrase occur on page 2, so the phrase remains displaced even though the block spans both sheets.

```json
{
  "i": 1,
  "y": 760,
  "h": 144,
  "text": "🌿Overlapping paragraphs",
  "lines": [
    [0, 2, 760, 780],
    [2, 14, 864, 884],
    [14, 24, 884, 904]
  ]
}
```
