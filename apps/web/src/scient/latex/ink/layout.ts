import { parseLine, type InkNode } from "./parse";

export type Stop = {
  x: number;
  y: number;
  size: number;
  offset: number;
  math: boolean;
  argument?: { from: number; to: number };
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
export type Paragraph = {
  stops: Stop[];
  glyphs: Glyph[];
  strokes: Stroke[];
  height: number;
  width: number;
};

const fontFor = (size: number, italic: boolean) =>
  (italic ? "italic " : "") + size + 'px "Cambria Math", "Times New Roman", serif';
const smaller = (size: number) => Math.max(10, Math.round(size * 0.76));
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// The cache stores font metrics only. Each occurrence owns its source positions.
export function createLayout(ctx: CanvasRenderingContext2D) {
  const metrics = new Map<string, number>();
  function advance(font: string, text: string) {
    const key = font + "|" + text;
    let width = metrics.get(key);
    if (width === undefined) {
      ctx.font = font;
      width = ctx.measureText(text).width;
      if (metrics.size >= 4096) metrics.clear();
      metrics.set(key, width);
    }
    return width;
  }
  // Pagination needs exact wrapping and baselines, but no glyph list, cursor
  // stops or navigation links. Both passes share font metrics and box rules.
  function compose(source: string, limit: number, size: number, measureOnly: boolean): Paragraph {
    const glyphs: Glyph[] = [];
    const strokes: Stroke[] = [];
    const stops: Stop[] = [];
    const line = (width: number, ...points: number[]) => strokes.push({ points, width });
    function run(
      text: string,
      from: number,
      math: boolean,
      em: number,
      end = from + text.length,
    ): Box {
      const cells: { text: string; at: number; font: string; dx: number; pad: number }[] = [];
      let width = 0;
      const add = (char: string, at: number) => {
        const italic = math && /^[a-zA-Zα-ω]$/u.test(char);
        const font = fontFor(em, italic);
        const pad = !math
          ? 0
          : /^[=≤≥≠≈∈→↔]$/.test(char)
            ? em * 0.19
            : /^[+\-×±÷⋅]$/.test(char)
              ? em * 0.13
              : 0;
        const ink = math && char === "-" ? "−" : char;
        if (!measureOnly) cells.push({ text: ink, at, font, dx: width, pad });
        width += advance(font, ink) + 2 * pad;
      };
      if (/^[\x20-\x7e]*$/.test(text)) {
        for (let i = 0; i < text.length; i++) add(text.charAt(i), i);
      } else {
        for (const { segment, index } of segmenter.segment(text)) add(segment, index);
      }
      return {
        width: width || em * 0.45,
        up: em * 0.8,
        down: em * 0.25,
        draw(x, y) {
          for (const cell of cells) {
            stops.push({ x: x + cell.dx, y, size: em, offset: from + cell.at, math });
            glyphs.push({
              offset: from + cell.at,
              end: end === from + text.length ? from + cell.at + cell.text.length : end,
              width: advance(cell.font, cell.text),
              x: x + cell.dx + cell.pad,
              y,
              font: cell.font,
              text: cell.text,
            });
          }
          if (!cells.length && math) line(1, x, y + 1, x + em * 0.4, y + 1);
          stops.push({ x: x + width, y, size: em, offset: end, math });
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
    function box(node: InkNode, em: number): Box {
      const gap = em * 0.13;
      switch (node.kind) {
        case "run":
          return run(node.text, node.from, node.math, em);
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
          const left = node.env === "pmatrix" || node.env === "bmatrix" ? em * 0.52 : gap;
          const aligned = node.env.startsWith("align");
          const spacing = (j: number) => (aligned && j % 2 === 0 ? gap : em * 0.82);
          const width = 2 * left + widths.reduce((w, v, j) => w + v + (j ? spacing(j - 1) : 0), 0);
          const total = heights.reduce((h, v) => h + v.up + v.down + 2 * gap, 0);
          const up = total / 2 + em * 0.26;
          return {
            width,
            up,
            down: total - up,
            draw(x, y) {
              let top = y - up;
              if (node.env === "pmatrix" || node.env === "bmatrix") {
                for (const side of [1, -1]) {
                  const edge = side === 1 ? x + 1 : x + width - 1,
                    inner = edge + side * left * 0.64;
                  if (node.env === "bmatrix")
                    line(1.4, inner, top, edge, top, edge, top + total, inner, top + total);
                  else {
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
              let previous: Stop[][] = [];
              rows.forEach((cells, i) => {
                const height = heights[i]!;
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
                  start += widths[j]! + spacing(j);
                });
                previous = current;
                top += height.up + height.down + 2 * gap;
              });
            },
          };
        }
        case "row":
          return row(
            node.items.map((n) => box(n, em)),
            em,
          );
        case "frac": {
          const a = box(node.top, smaller(em)),
            b = box(node.bottom, smaller(em));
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
          const b = box(node.body, em),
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
          const b = box(node.base, em);
          const a = node.sup && box(node.sup, smaller(em));
          const d = node.sub && box(node.sub, smaller(em));
          const raise = Math.max(b.up * 0.65, (a?.down ?? 0) + gap);
          const lower = Math.max(b.down + gap, (d?.up ?? 0) + (a?.down ?? 0) + gap - raise);
          function drawSlot(
            child: Box | undefined,
            slot: InkNode | undefined,
            x: number,
            y: number,
          ) {
            if (!child || !slot) return;
            const first = stops.length;
            child.draw(x, y);
            if (
              (slot.kind === "run" || slot.kind === "symbol") &&
              /[_^]/.test(source.charAt(slot.from - 1))
            ) {
              for (let i = first; i < stops.length; i++)
                stops[i]!.argument = { from: slot.from, to: slot.to };
            }
          }
          if (node.base.kind === "symbol" && node.base.text === "∑") {
            const width = Math.max(b.width, a?.width ?? 0, d?.width ?? 0) + gap * 2;
            return {
              width,
              up: b.up + (a ? a.up + a.down + gap : 0),
              down: b.down + (d ? d.up + d.down + gap : 0),
              draw(x, y) {
                const middle = x + width / 2;
                b.draw(middle - b.width / 2, y);
                if (a) drawSlot(a, node.sup, middle - a.width / 2, y - b.up - gap - a.down);
                if (d) drawSlot(d, node.sub, middle - d.width / 2, y + b.down + gap + d.up);
              },
            };
          }
          return {
            width: b.width + Math.max(a?.width ?? 0, d?.width ?? 0) + 1,
            up: Math.max(b.up, a ? raise + a.up : 0),
            down: Math.max(b.down, d ? lower + d.down : 0),
            draw(x, y) {
              b.draw(x, y);
              drawSlot(a, node.sup, x + b.width + 1, y - raise);
              drawSlot(d, node.sub, x + b.width + 1, y + lower);
            },
          };
        }
      }
    }
    const tree = parseLine(source);
    const display = /^\s*\\(?:\[|begin\{(?:align|equation)\*?\})/.test(source);
    let parts: Box[] = [],
      x = 0,
      y = 0,
      width = limit;
    function flush() {
      const b = row(parts, size);
      if (!measureOnly) b.draw(display ? Math.max(5, (limit - b.width) / 2) : 5, y + 4 + b.up);
      y += Math.ceil(b.up + b.down + 9);
      width = Math.max(width, Math.ceil(b.width + 10));
      parts = [];
      x = 0;
    }
    function place(b: Box) {
      if (!display && parts.length && x + b.width > limit - 10) flush();
      parts.push(b);
      x += b.width;
    }
    for (const node of tree.kind === "row" ? tree.items : [tree]) {
      if (node.kind === "run" && !node.math && node.text) {
        for (const m of node.text.matchAll(/\S+\s*|\s+/gu))
          place(run(m[0], node.from + m.index, false, size));
      } else {
        const b = box(node, size);
        const first = tree.kind === "row" && tree.items[0] === node;
        const last = tree.kind === "row" && tree.items.at(-1) === node;
        // Keep the caret reachable outside both delimiters of a standalone formula.
        const left =
          first && (display || source.startsWith("$") || source.startsWith("\\(")) ? 4 : 0;
        const right = last && (display || source.endsWith("$") || source.endsWith("\\)")) ? 4 : 0;
        place({
          width: b.width + left + right,
          up: b.up,
          down: b.down,
          draw(x, y) {
            if (left) stops.push({ x, y, offset: 0, size, math: false });
            b.draw(x + left, y);
            if (right)
              stops.push({
                x: x + b.width + left + right,
                y,
                offset: source.length,
                size,
                math: false,
              });
          },
        });
      }
    }
    if (!parts.length) place(run("", 0, false, size));
    flush();
    if (measureOnly) return { height: y, width, stops, glyphs, strokes };
    // Superscripts and subscripts can occur in either order in the source.
    stops.sort((a, b) => a.offset - b.offset);
    return {
      stops: stops.filter((s, i) => s.offset !== stops[i - 1]?.offset),
      glyphs,
      strokes,
      height: y,
      width,
    };
  }
  return {
    layout: (source: string, limit: number, size = 21) => compose(source, limit, size, false),
    measureHeight: (source: string, limit: number, size = 21) =>
      compose(source, limit, size, true).height,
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
  ctx.fillStyle = ctx.strokeStyle = "#142233";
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
