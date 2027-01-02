import type { InkNode } from "@scientfactory/scientex/display";

import { spaceFormula, type AtomSpace, type FormulaSpacing } from "./mathSpacing";

type Box = { width: number; up: number; down: number };
type ParagraphSpacing = { indent: number; gap: number; justify?: boolean };

// Choose breaks for a plain paragraph using cumulative interword badness.
// Each candidate stops at an actual space. A line may shrink by a third of
// its spaces or stretch up to twice their natural width. Bound the search
// by limiting the optimization to ordinary paragraphs and sheet widths.
function proseBreaks(words: Box[], space: number, limit: number, indent: number) {
  const count = words.length;
  const costs = new Float64Array(count + 1);
  const next = new Uint32Array(count);
  for (let start = count - 1; start >= 0; start--) {
    const available = start ? limit : limit - indent;
    let best = Infinity;
    next[start] = start + 1;
    let width = 0;
    for (let j = start; j < count; j++) {
      const gaps = j - start;
      width += words[j]!.width + (gaps ? space : 0);
      const extra = available - width;
      if (gaps && extra < (-gaps * space) / 3) break;
      const last = j + 1 === count;
      const capacity = Math.max(gaps, 1) * space;
      const adjustment = extra < 0 ? (-3 * extra) / capacity : extra / capacity;
      const badness = last && extra >= 0 ? 0 : adjustment ** 3;
      // Discourage one-word final lines when the previous line can absorb
      // a looser break. A single overwide word remains unbroken.
      const cost = costs[j + 1]! + badness + (last && !gaps && start ? 1 : 0);
      if (cost < best) {
        best = cost;
        next[start] = j + 1;
      }
    }
    costs[start] = best;
  }
  return next;
}

const smaller = (size: number) => Math.max(10, Math.round(size * 0.76));
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function row(parts: readonly Box[], em: number): Box {
  let width = 0,
    up = em * 0.8,
    down = em * 0.25;
  for (const b of parts) {
    width += b.width;
    up = Math.max(up, b.up);
    down = Math.max(down, b.down);
  }
  return { width, up, down };
}

// Estimate the height of a row the browser has not laid out yet. Rows are
// painted, hit and selected in the DOM, which also supplies the final height.
// The cache stores font metrics only.
export function createLayout(ctx: CanvasRenderingContext2D, family?: string, lineHeight = 1.26) {
  const font = family || '"KaTeX_Main", "Cambria", "Times New Roman", serif';
  const fontFor = (size: number, italic: boolean) =>
    (italic ? "italic " : "") + size + "px " + (italic ? "KaTeX_Math," + font : font);
  // Reuse the font map within a run. Constructing a font+character key for
  // each glyph needlessly copies the whole font stack on every cache hit.
  const metrics = new Map<string, Map<string, number>>();
  let metricCount = 0;
  function advance(font: string, text: string) {
    let widths = metrics.get(font);
    let width = widths?.get(text);
    if (width === undefined) {
      ctx.font = font;
      width = ctx.measureText(text).width;
      if (metricCount >= 4096) {
        metrics.clear();
        metricCount = 0;
        widths = undefined;
      }
      if (!widths) metrics.set(font, (widths = new Map()));
      widths.set(text, width);
      metricCount++;
    }
    return width;
  }
  function measureHeight(
    tree: InkNode,
    limit: number,
    size = 21,
    display = false,
    paragraph?: ParagraphSpacing,
  ) {
    const spacing: FormulaSpacing = new Map();
    // Plain text holds no atoms to space.
    if (tree.kind !== "run" || tree.math) spaceFormula(tree, display ? "display" : "text", spacing);
    function run(
      text: string,
      math: boolean,
      em: number,
      spaces?: ReadonlyMap<number, AtomSpace>,
    ): Box {
      const upright = fontFor(em, false);
      const slanted = math ? fontFor(em, true) : upright;
      let width = 0;
      const add = (char: string, at: number) => {
        // A named operator is one symbol with an upright word.
        const italic = math && (spaces || text.length === 1) && /^[a-zA-Zα-ω]$/u.test(char);
        const space = spaces?.get(at);
        // TeX ignores a blank in the source of a formula.
        const glyph =
          math && spaces && /\s/u.test(char)
            ? 0
            : advance(italic ? slanted : upright, math && char === "-" ? "−" : char);
        width += glyph + ((space?.before ?? 0) + (space?.after ?? 0)) * em;
      };
      if (/^[\x20-\x7e]*$/.test(text)) {
        for (let i = 0; i < text.length; i++) add(text.charAt(i), i);
      } else {
        for (const { segment, index } of segmenter.segment(text)) add(segment, index);
      }
      // An empty math field occupies a normal letter's advance.
      const vacant = !text && math ? advance(fontFor(em, true), "H") : 0;
      return { width: width || vacant || em * 0.45, up: em * 0.8, down: em * 0.25 };
    }
    /** A structure with the space of its one atom. Runs and symbols space their own glyphs. */
    function box(node: InkNode, em: number, displayStyle = false): Box {
      const body = structure(node, em, displayStyle);
      const space = node.kind === "run" ? undefined : spacing.get(node)?.get(0);
      return space ? { ...body, width: body.width + (space.before + space.after) * em } : body;
    }
    function structure(node: InkNode, em: number, displayStyle: boolean): Box {
      const gap = em * 0.13;
      switch (node.kind) {
        case "run":
          // An insertion point between atoms takes no space. A vacant
          // argument still reserves the advance of a letter.
          if (node.cellBoundary || node.exit) return { width: 0, up: 0, down: 0 };
          return run(node.text, node.math, em, spacing.get(node));
        case "symbol":
          return run(node.text, true, /[∑∫]/.test(node.text) ? Math.round(em * 1.4) : em);
        case "grid": {
          const widths: number[] = [];
          let total = 0;
          for (const cells of node.rows) {
            const boxes = cells.map((n) => box(n, em));
            boxes.forEach((cell, j) => (widths[j] = Math.max(widths[j] ?? 0, cell.width)));
            const { up, down } = row(boxes, em);
            total += up + down + 2 * gap;
          }
          const fenced =
            node.env === "round" ||
            node.env === "square" ||
            node.env === "brace" ||
            node.env === "bar" ||
            node.env === "doubleBar";
          const left = node.env === "table" ? em * 0.41 : fenced ? em * 0.52 : gap;
          const aligned = node.env.startsWith("align");
          // The operator at an alignment point brings its own space.
          const columnGap = (j: number) => (aligned && j % 2 === 0 ? 0 : em * 0.82);
          const up = total / 2 + em * 0.26;
          return {
            width: 2 * left + widths.reduce((w, v, j) => w + v + (j ? columnGap(j - 1) : 0), 0),
            up,
            down: total - up,
          };
        }
        case "row":
          return row(
            node.items.map((n) => box(n, em, displayStyle)),
            em,
          );
        case "frac": {
          // A display fraction uses text-size children. Only nested or
          // explicitly compact fractions step down to script size.
          const childSize = node.displayStyle || (displayStyle && !node.compact) ? em : smaller(em);
          const a = box(node.top, childSize),
            b = box(node.bottom, childSize);
          const axis = em * 0.26;
          return {
            width: Math.max(a.width, b.width) + gap * 2,
            up: axis + gap + a.up + a.down,
            down: b.up + b.down + gap - axis,
          };
        }
        case "root": {
          const b = box(node.body, em, displayStyle);
          return { width: em * 0.68 + b.width + gap, up: b.up + gap, down: b.down };
        }
        case "script": {
          const b = box(node.base, em, displayStyle);
          const a = node.sup && box(node.sup, smaller(em));
          const d = node.sub && box(node.sub, smaller(em));
          if (node.base.kind === "symbol" && node.base.text === "∑")
            return {
              width: Math.max(b.width, a?.width ?? 0, d?.width ?? 0) + gap * 2,
              up: b.up + (a ? a.up + a.down + gap : 0),
              down: b.down + (d ? d.up + d.down + gap : 0),
            };
          const raise = Math.max(b.up * 0.65, (a?.down ?? 0) + gap);
          const lower = Math.max(b.down + gap, (d?.up ?? 0) + (a?.down ?? 0) + gap - raise);
          return {
            width: b.width + Math.max(a?.width ?? 0, d?.width ?? 0) + 1,
            up: Math.max(b.up, a ? raise + a.up : 0),
            down: Math.max(b.down, d ? lower + d.down : 0),
          };
        }
        case "block":
          return { width: 0, up: em * 0.8, down: em * 0.2 };
      }
    }
    // Apply the first-line offset before choosing the break.
    const indent = (paragraph?.indent ?? 0) * size;
    const leading = size * (display ? 1.15 : Math.max(0, lineHeight - 1.05));
    let parts: Box[] = [],
      x = indent,
      y = 0;
    function flush() {
      const b = row(parts, size);
      y += Math.ceil(b.up + b.down + leading);
      parts = [];
      x = 0;
    }
    function place(b: Box) {
      if (!display && parts.length && x + b.width > limit) flush();
      parts.push(b);
      x += b.width;
    }
    const nodes = tree.kind === "row" ? tree.items : [tree];
    const plain = nodes.length === 1 ? nodes[0] : undefined;
    // Native paragraphs already use language-aware shaping. Keep mixed
    // math, authored spacing and very large inputs on the linear path.
    if (
      paragraph?.justify &&
      !display &&
      limit >= 28 * size &&
      limit <= 100 * size &&
      plain?.kind === "run" &&
      !plain.math &&
      plain.text.length <= 4096 &&
      plain.text.includes(" ") &&
      /^\S+(?: \S+)+$/u.test(plain.text)
    ) {
      const words = plain.text.split(" ").map((word) => run(word, false, size));
      const space = advance(fontFor(size, false), " ") || size / 3;
      const breaks = proseBreaks(words, space, limit, indent);
      for (let start = 0; start < words.length; start = breaks[start]!) {
        parts = words.slice(start, breaks[start]);
        flush();
      }
    } else {
      for (const node of nodes) {
        if (node.kind === "run" && !node.math && node.text) {
          for (const m of node.text.matchAll(/\S+\s*|\s+/gu)) place(run(m[0], false, size));
        } else place(box(node, size, display));
      }
      flush();
    }
    return y + Math.round((paragraph?.gap ?? 0) * size);
  }
  return {
    headingWidth: (text: string, size: number) => advance("bold " + size + "px " + font, text),
    measureHeight,
  };
}
