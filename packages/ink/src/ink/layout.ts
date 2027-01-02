import type { InkNode } from "@scientfactory/scientex/display";

import { spaceFormula, type AtomSpace, type FormulaSpacing } from "./mathSpacing";

export type Stop = {
  x: number;
  y: number;
  size: number;
  offset: number;
  math: boolean;
  vacantWidth?: number;
  above?: Stop[];
  below?: Stop[];
};
type Glyph = {
  x: number;
  y: number;
  font: string;
  text: string;
  offset: number;
  end: number;
  width: number;
};
type Stroke = { points: number[]; width: number };
type Box = { width: number; up: number; down: number; draw(x: number, y: number): void };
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
export type Paragraph = {
  stops: Stop[];
  glyphs: Glyph[];
  strokes: Stroke[];
  height: number;
  width: number;
};

const smaller = (size: number) => Math.max(10, Math.round(size * 0.76));
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// The cache stores font metrics only. Each occurrence owns its display positions.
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
  // Pagination needs exact wrapping and baselines, but no glyph list, cursor
  // stops or navigation links. Both passes share font metrics and box rules.
  function compose(
    tree: InkNode,
    limit: number,
    size: number,
    measureOnly: boolean,
    display: boolean,
    paragraph?: ParagraphSpacing,
  ): Paragraph {
    const glyphs: Glyph[] = [];
    const strokes: Stroke[] = [];
    const stops: Stop[] = [];
    const spacing: FormulaSpacing = new Map();
    // Plain text holds no atoms to space.
    if (tree.kind !== "run" || tree.math) spaceFormula(tree, display ? "display" : "text", spacing);
    const line = (width: number, ...points: number[]) => strokes.push({ points, width });
    function run(
      text: string,
      from: number,
      math: boolean,
      em: number,
      end = from + text.length,
      spaces?: ReadonlyMap<number, AtomSpace>,
    ): Box {
      const cells: {
        text: string;
        at: number;
        font: string;
        dx: number;
        pad: number;
        width: number;
      }[] = [];
      const upright = fontFor(em, false);
      const slanted = math ? fontFor(em, true) : upright;
      let width = 0;
      const add = (char: string, at: number) => {
        // A named operator is one symbol with an upright word.
        const italic = math && (spaces || text.length === 1) && /^[a-zA-Zα-ω]$/u.test(char);
        const font = italic ? slanted : upright;
        const space = spaces?.get(at);
        const pad = (space?.before ?? 0) * em;
        const ink = math && char === "-" ? "−" : char;
        // TeX ignores a blank in the source of a formula.
        const glyphWidth = math && spaces && /\s/u.test(char) ? 0 : advance(font, ink);
        if (!measureOnly) cells.push({ text: ink, at, font, dx: width, pad, width: glyphWidth });
        width += pad + glyphWidth + (space?.after ?? 0) * em;
      };
      if (/^[\x20-\x7e]*$/.test(text)) {
        for (let i = 0; i < text.length; i++) add(text.charAt(i), i);
      } else {
        for (const { segment, index } of segmenter.segment(text)) add(segment, index);
      }
      // An empty math field occupies a normal letter's advance. Use the
      // same width for wrapping, the caret center and both guide states.
      const vacantWidth = !text && math ? advance(fontFor(em, true), "H") : 0;
      return {
        width: width || vacantWidth || em * 0.45,
        up: em * 0.8,
        down: em * 0.25,
        draw(x, y) {
          for (const cell of cells) {
            stops.push({ x: x + cell.dx, y, size: em, offset: from + cell.at, math });
            glyphs.push({
              offset: from + cell.at,
              end: end === from + text.length ? from + cell.at + cell.text.length : end,
              width: cell.width,
              x: x + cell.dx + cell.pad,
              y,
              font: cell.font,
              text: cell.text,
            });
          }
          stops.push({
            x: x + width + vacantWidth / 2,
            y,
            size: em,
            offset: end,
            math,
            ...(vacantWidth ? { vacantWidth } : {}),
          });
        },
      };
    }
    function row(parts: Box[], em: number): Box {
      let width = 0,
        up = em * 0.8,
        down = em * 0.25;
      for (const b of parts) {
        width += b.width;
        up = Math.max(up, b.up);
        down = Math.max(down, b.down);
      }
      return {
        width,
        up,
        down,
        draw(x, y) {
          for (const b of parts) {
            b.draw(x, y);
            x += b.width;
          }
        },
      };
    }
    /** A structure with the space of its one atom. Runs and symbols space their own glyphs. */
    function box(node: InkNode, em: number, displayStyle = false): Box {
      const body = structure(node, em, displayStyle);
      const space = node.kind === "run" ? undefined : spacing.get(node)?.get(0);
      if (!space?.before && !space?.after) return body;
      return {
        ...body,
        width: body.width + (space.before + space.after) * em,
        draw: (x, y) => body.draw(x + space.before * em, y),
      };
    }
    function structure(node: InkNode, em: number, displayStyle: boolean): Box {
      const gap = em * 0.13;
      switch (node.kind) {
        case "run":
          // Match the zero-width MathML anchor used for insertion stops.
          // A vacant argument still reserves the advance of a letter.
          if (node.cellBoundary || node.exit) {
            return {
              width: 0,
              up: 0,
              down: 0,
              draw(x, y) {
                stops.push({ x, y, size: em, offset: node.from, math: node.math });
              },
            };
          }
          return run(node.text, node.from, node.math, em, undefined, spacing.get(node));
        case "symbol":
          return run(
            node.text,
            node.from,
            true,
            /[∑∫]/.test(node.text) ? Math.round(em * 1.4) : em,
            node.to,
          );
        case "grid": {
          const rows = node.rows.map((cells) => cells.map((n) => box(n, em)));
          const widths: number[] = [],
            heights = rows.map((cells) => {
              let up = em * 0.8,
                down = em * 0.25;
              cells.forEach((cell, j) => {
                widths[j] = Math.max(widths[j] ?? 0, cell.width);
                up = Math.max(up, cell.up);
                down = Math.max(down, cell.down);
              });
              return { up, down };
            });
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
          const width =
            2 * left + widths.reduce((w, v, j) => w + v + (j ? columnGap(j - 1) : 0), 0);
          const total = heights.reduce((h, v) => h + v.up + v.down + 2 * gap, 0);
          const up = total / 2 + em * 0.26;
          return {
            width,
            up,
            down: total - up,
            draw(x, y) {
              let top = y - up;
              if (fenced) {
                for (const side of [1, -1]) {
                  const edge = side === 1 ? x + 1 : x + width - 1,
                    inner = edge + side * left * 0.64;
                  if (node.env === "square")
                    line(1.4, inner, top, edge, top, edge, top + total, inner, top + total);
                  else if (node.env === "bar") line(1.4, edge, top, edge, top + total);
                  else if (node.env === "doubleBar") {
                    line(1.2, edge, top, edge, top + total);
                    const shift = edge + side * 3;
                    line(1.2, shift, top, shift, top + total);
                  } else if (node.env === "brace") {
                    const mid = top + total / 2;
                    const midX = (edge + inner) / 2;
                    line(
                      1.4,
                      inner,
                      top,
                      midX,
                      top + 4,
                      midX,
                      mid - 4,
                      edge,
                      mid,
                      midX,
                      mid + 4,
                      midX,
                      top + total - 4,
                      inner,
                      top + total,
                    );
                  } else {
                    const points: number[] = [];
                    for (let i = 0; i <= 20; i++) {
                      const angle = (i * Math.PI) / 20;
                      points.push(
                        inner + (edge - inner) * Math.sin(angle),
                        top + (total * (1 - Math.cos(angle))) / 2,
                      );
                    }
                    line(1.4, ...points);
                  }
                }
              }
              if (node.env === "table") line(1, x, top, x + width, top);
              let previous: Stop[][] = [];
              rows.forEach((cells, i) => {
                const height = heights[i]!;
                if (node.env === "table")
                  line(1, x, top, x, top + height.up + height.down + 2 * gap);
                let start = x + left;
                const current: Stop[][] = [];
                cells.forEach((cell, j) => {
                  const extra = widths[j]! - cell.width,
                    before = stops.length;
                  cell.draw(
                    start + (aligned ? (j % 2 === 0 ? extra : 0) : extra / 2),
                    top + gap + height.up,
                  );
                  const here = stops.slice(before);
                  current.push(here);
                  const above = previous[j];
                  if (above) {
                    for (const s of here) s.above ??= above;
                    for (const s of above) s.below ??= here;
                  }
                  start += widths[j]! + columnGap(j);
                  if (node.env === "table")
                    line(
                      1,
                      start - left,
                      top,
                      start - left,
                      top + height.up + height.down + 2 * gap,
                    );
                });
                previous = current;
                top += height.up + height.down + 2 * gap;
                if (node.env === "table") line(1, x, top, x + width, top);
              });
            },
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
          const width = Math.max(a.width, b.width) + gap * 2;
          const axis = em * 0.26;
          return {
            width,
            up: axis + gap + a.up + a.down,
            down: b.up + b.down + gap - axis,
            draw(x, y) {
              const rule = y - axis;
              const start = stops.length;
              a.draw(x + (width - a.width) / 2, rule - gap - a.down);
              const middle = stops.length;
              b.draw(x + (width - b.width) / 2, rule + gap + b.up);
              const numerator = stops.slice(start, middle),
                denominator = stops.slice(middle);
              for (const s of numerator) s.below ??= denominator;
              for (const s of denominator) s.above ??= numerator;
              line(Math.max(1, em / 17), x, rule, x + width, rule);
            },
          };
        }
        case "root": {
          const b = box(node.body, em, displayStyle),
            start = em * 0.68,
            up = b.up + gap;
          const width = start + b.width + gap;
          return {
            width,
            up,
            down: b.down,
            draw(x, y) {
              line(
                Math.max(1, em / 16),
                x,
                y - em * 0.25,
                x + em * 0.15,
                y - em * 0.33,
                x + em * 0.33,
                y + b.down - 1,
                x + start - 1,
                y - up,
                x + width,
                y - up,
              );
              b.draw(x + start + gap / 2, y);
            },
          };
        }
        case "script": {
          const b = box(node.base, em, displayStyle);
          const a = node.sup && box(node.sup, smaller(em));
          const d = node.sub && box(node.sub, smaller(em));
          const raise = Math.max(b.up * 0.65, (a?.down ?? 0) + gap);
          const lower = Math.max(b.down + gap, (d?.up ?? 0) + (a?.down ?? 0) + gap - raise);
          if (node.base.kind === "symbol" && node.base.text === "∑") {
            const width = Math.max(b.width, a?.width ?? 0, d?.width ?? 0) + gap * 2;
            return {
              width,
              up: b.up + (a ? a.up + a.down + gap : 0),
              down: b.down + (d ? d.up + d.down + gap : 0),
              draw(x, y) {
                const middle = x + width / 2;
                b.draw(middle - b.width / 2, y);
                if (a) a?.draw(middle - a.width / 2, y - b.up - gap - a.down);
                if (d) d?.draw(middle - d.width / 2, y + b.down + gap + d.up);
              },
            };
          }
          return {
            width: b.width + Math.max(a?.width ?? 0, d?.width ?? 0) + 1,
            up: Math.max(b.up, a ? raise + a.up : 0),
            down: Math.max(b.down, d ? lower + d.down : 0),
            draw(x, y) {
              b.draw(x, y);
              a?.draw(x + b.width + 1, y - raise);
              d?.draw(x + b.width + 1, y + lower);
            },
          };
        }
        case "block":
          return { width: 0, up: em * 0.8, down: em * 0.2, draw() {} };
      }
    }
    // Apply the first-line offset before choosing the break, so the
    // measured width, painted glyphs and editable stops agree.
    let indent = (paragraph?.indent ?? 0) * size;
    let parts: Box[] = [],
      x = indent,
      y = 0,
      width = limit;
    function flush() {
      const b = row(parts, size);
      const leading = size * (display ? 1.15 : Math.max(0, lineHeight - 1.05));
      if (!measureOnly)
        b.draw(display ? Math.max(0, (limit - b.width) / 2) : indent, y + leading / 2 + b.up);
      y += Math.ceil(b.up + b.down + leading);
      width = Math.max(width, Math.ceil(indent + b.width));
      indent = 0;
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
      const words: Box[] = [];
      const offsets: number[] = [];
      for (const match of plain.text.matchAll(/\S+/gu)) {
        offsets.push(plain.from + match.index);
        words.push(run(match[0], plain.from + match.index, false, size));
      }
      const font = fontFor(size, false);
      const space = advance(font, " ") || size / 3;
      const breaks = proseBreaks(words, space, limit, indent);
      for (let start = 0; start < words.length;) {
        const end = breaks[start]!;
        const gaps = end - start - 1;
        let remaining = limit - indent;
        for (let j = start; j < end; j++) remaining -= words[j]!.width;
        const glue = gaps
          ? Math.min(end === words.length ? space : 2 * space, remaining / gaps)
          : 0;
        for (let j = start; j < end; j++) {
          if (j > start) {
            const offset = offsets[j]! - 1;
            parts.push({
              up: 0,
              down: 0,
              width: glue,
              draw(x, y) {
                glyphs.push({ x, y, width: glue, text: " ", font, offset, end: offset + 1 });
              },
            });
          }
          parts.push(words[j]!);
        }
        if (end < words.length) flush();
        start = end;
      }
    } else
      for (const node of nodes) {
        if (node.kind === "run" && !node.math && node.text) {
          for (const m of node.text.matchAll(/\S+\s*|\s+/gu))
            place(run(m[0], node.from + m.index, false, size));
        } else {
          const b = box(node, size, display);
          place(b);
        }
      }
    if (!parts.length) place(run("", 0, false, size));
    flush();
    y += Math.round((paragraph?.gap ?? 0) * size);
    if (measureOnly) return { height: y, width, stops, glyphs, strokes };
    // Superscripts and subscripts can occur in either order in the source.
    stops.sort((a, b) => a.offset - b.offset);
    // A shared offset after the trailing space belongs to the beginning
    // of the next word. Keep math's original script/argument ownership.
    const unique: Stop[] = [];
    for (const stop of stops) {
      const prior = unique.at(-1);
      if (prior?.offset !== stop.offset) unique.push(stop);
      else if (!prior.math && !stop.math && stop.y > prior.y) unique[unique.length - 1] = stop;
    }
    return {
      stops: unique,
      glyphs,
      strokes,
      height: y,
      width,
    };
  }
  return {
    headingWidth: (text: string, size: number) => advance("bold " + size + "px " + font, text),
    layout: (
      tree: InkNode,
      limit: number,
      size = 21,
      display = false,
      paragraph?: ParagraphSpacing,
    ) => compose(tree, limit, size, false, display, paragraph),
    measureHeight: (
      tree: InkNode,
      limit: number,
      size = 21,
      display = false,
      paragraph?: ParagraphSpacing,
    ) => compose(tree, limit, size, true, display, paragraph).height,
  };
}

export function closestStop(p: Paragraph, x: number, y: number, vertical = 0, origin = 0) {
  let best: Stop | undefined,
    score = Infinity;
  for (const s of p.stops) {
    const center = s.y - s.size * 0.29;
    if (vertical && (center - origin) * vertical < 3) continue;
    const dy = Math.max(0, Math.abs(y - center) - s.size * 0.38);
    const distance = (s.x - x) ** 2 + 4 * dy * dy;
    if (distance < score) {
      best = s;
      score = distance;
    }
  }
  return best;
}

export function drawParagraph(ctx: CanvasRenderingContext2D, p: Paragraph) {
  ctx.fillStyle = ctx.strokeStyle = "#171717";
  let font = "";
  ctx.fontKerning = "none";
  for (let i = 0; i < p.glyphs.length; i++) {
    const g = p.glyphs[i]!;
    if (g.text === " ") continue;
    if (font !== g.font) ctx.font = font = g.font;
    // Batch contiguous ASCII without changing hit targets or operator padding.
    let text = g.text;
    if (/^[a-zA-Z0-9]$/.test(text)) {
      let right = g.x + g.width;
      while (i + 1 < p.glyphs.length) {
        const n = p.glyphs[i + 1]!;
        if (
          n.y !== g.y ||
          n.font !== font ||
          Math.abs(n.x - right) > 0.001 ||
          !/^[a-zA-Z0-9]$/.test(n.text)
        )
          break;
        text += n.text;
        right += n.width;
        i++;
      }
    }
    ctx.fillText(text, g.x, g.y);
  }
  for (const stroke of p.strokes) {
    ctx.beginPath();
    ctx.lineWidth = stroke.width;
    const points = stroke.points;
    ctx.moveTo(points[0]!, points[1]!);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
    ctx.stroke();
  }
}
