import type { ReactNode } from "react";
import { latexDocumentColors } from "../latexColorBoxes";
import { graphScopes, expandList, scalar } from "./drawingSyntax";

// Refuse coordinate transforms we cannot reproduce in the literal sketch.
// This includes transforms inside styles and per-command options.
const transformed =
  /(?:^|[,[{])\s*(?:\/tikz\/)?(?:(?:x|y)?(?:scale|shift|slant)|rotate(?:\s+around)?|transform(?:\s+(?:shape|canvas))?|cm|canvas is [^,=]+)\s*(?:[=,\]}]|$)/u;
type Point = { x: number; y: number; r: number };
export function drawingSketch(source: string, setup: string) {
  if (source.length > 16384) return null;
  const picture = /^\\begin\{tikzpicture\}(?:\[([^\]]*)\])?([\s\S]*)\\end\{tikzpicture\}$/u.exec(
    source.trim(),
  );
  if (!picture) return null;
  const body = picture[2]!.includes("\\begin{scope}")
    ? graphScopes(picture[2]!)
    : expandList(picture[2]!);
  if (!body) return null;
  const lines = body
    .trim()
    .split(";")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 192) return null;
  const options = picture[1] ?? "";
  const sx = 38 * Number(/\bx=([\d.]+)cm/u.exec(options)?.[1] ?? 1);
  const sy = -38 * Number(/\by=([\d.]+)cm/u.exec(options)?.[1] ?? 1);
  if (transformed.test(options) || transformed.test(body)) return null;
  const colors = new Map(Object.entries(latexDocumentColors(setup.slice(0, 65536))));
  function color(token: string) {
    const match = /^(\w+)(?:!(\d{1,3}))?$/u.exec(token);
    const base = match && colors.get(match[1]!);
    if (base && match?.[2] && Number(match[2]) <= 100)
      return "color-mix(in srgb, " + base + " " + match[2] + "%, white)";
    return base;
  }
  const named = new Map<string, Point>();
  const points: Point[] = [];
  const shapes: ReactNode[] = [];
  function location(pair: string): Point | undefined {
    const [a, b, extra] = pair.split(",");
    if (!b) return named.get(pair);
    const x = scalar(a!) * sx,
      y = scalar(b) * sy;
    if (extra !== undefined || !(Math.abs(x) < 10000 && Math.abs(y) < 10000)) return;
    const p = { x, y, r: 0 };
    points.push(p);
    return p;
  }
  for (const [key, line] of lines.entries()) {
    const command = /^\\(node|draw|fill)(?:\[([^\]]*)\])?\s*([\s\S]+)$/u.exec(line);
    if (!command) return null;
    const style = command[2] ?? "",
      args = command[3]!;
    const ink =
      style
        .split(",")
        .map((token) => color(token.trim().replace(/^draw=/u, "")))
        .find(Boolean) ?? "#222";
    if (command[1] === "node") {
      const node = /^(?:\(([\w-]+)\)\s*)?at\s*\(([^()]+)\)\s*\{\$?([-\w. /+]{1,24})\$?\}$/u.exec(
        args,
      );
      if (!node) return null;
      const p = location(node[2]!);
      if (!p) return null;
      if (node[1]) named.set(node[1], p);
      const spec = options.split(style + "/.style={")[1]?.split("}")[0] ?? style;
      if (spec.includes("circle")) {
        const size = /minimum size\s*=\s*(\d*\.?\d+)(cm|mm)/u.exec(spec);
        p.r = Math.min(40, Number(size?.[1] ?? 8) * (size?.[2] === "cm" ? 19 : 1.9));
        shapes.push(
          <circle
            key={"n" + key}
            cx={p.x}
            cy={p.y}
            r={p.r}
            fill={color(/fill=([\w!]+)/u.exec(spec)?.[1] ?? "") ?? "white"}
            stroke={colors.get(/draw=(\w+)/u.exec(spec)?.[1] ?? "") ?? ink}
            strokeWidth="1.3"
          />,
        );
      }
      const labelY = p.y + (style.includes("above") ? -10 : style.includes("below") ? 12 : 0);
      points.push({ x: p.x, y: labelY, r: 0 });
      shapes.push(
        <text key={key} x={p.x} y={labelY}>
          {node[3]}
        </text>,
      );
      continue;
    }
    const edge =
      /^\(([^()]+)\)\s*(--|rectangle|to(?:\[bend (left|right)=(\d+)\])?)\s*(?:node\[(above|below)\]\s*\{\$?([-\w. /+]{1,24})\$?\}\s*)?\(([^()]+)\)$/u.exec(
        args,
      );
    if (!edge) return null;
    const p = location(edge[1]!),
      q = location(edge[7]!);
    if (!p || !q) return null;
    if (edge[2] === "rectangle") {
      shapes.push(
        <rect
          key={key}
          x={Math.min(p.x, q.x)}
          y={Math.min(p.y, q.y)}
          width={Math.abs(p.x - q.x)}
          height={Math.abs(p.y - q.y)}
          fill={command[1] === "fill" ? ink : "none"}
          stroke={ink}
        />,
      );
      continue;
    }
    if (command[1] !== "draw" || Number(edge[4] ?? 0) > 80) return null;
    const bend = Math.tan((Number(edge[4] ?? 0) * Math.PI) / 180) * (edge[3] === "right" ? -1 : 1);
    const x = (p.x + q.x + (q.y - p.y) * bend) / 2,
      y = (p.y + q.y - (q.x - p.x) * bend) / 2;
    const start = Math.atan2(y - p.y, x - p.x),
      end = Math.atan2(q.y - y, q.x - x);
    const tx = q.x - q.r * Math.cos(end),
      ty = q.y - q.r * Math.sin(end);
    const mm = /line width\s*=\s*(\d*\.?\d+)mm/u.exec(style);
    const stroke = mm
      ? Math.min(8, Number(mm[1]) * 3.8)
      : style.includes("ultra thick")
        ? 3
        : style.includes("thick")
          ? 1.4
          : 1;
    const head = style.includes("->") ? Math.max(1, Math.sqrt(stroke)) : 0;
    const shorten = Math.min(5 * head, Math.hypot(tx - x, ty - y));
    shapes.push(
      <path
        key={key}
        d={
          "M" +
          (p.x + p.r * Math.cos(start)) +
          " " +
          (p.y + p.r * Math.sin(start)) +
          " Q" +
          x +
          " " +
          y +
          " " +
          (tx - shorten * Math.cos(end)) +
          " " +
          (ty - shorten * Math.sin(end))
        }
        stroke={ink}
        strokeWidth={stroke}
        fill="none"
      />,
    );
    if (style.includes("->"))
      shapes.push(
        <path
          key={"a" + key}
          d="M0 0 L-7 -2.5 L-7 2.5 Z"
          fill={ink}
          transform={
            "translate(" +
            tx +
            " " +
            ty +
            ") rotate(" +
            (end * 180) / Math.PI +
            ") scale(" +
            head +
            ")"
          }
        />,
      );
    if (edge[6]) {
      const label = {
        x: (p.x + q.x + 2 * x) / 4,
        y: (p.y + q.y + 2 * y) / 4 + (edge[5] === "above" ? -10 : 10),
        r: 0,
      };
      points.push(label);
      shapes.push(
        <text key={"l" + key} fill={ink} x={label.x} y={label.y}>
          {edge[6]}
        </text>,
      );
    }
  }
  const left = Math.min(...points.map((p) => p.x - p.r)) - 12,
    top = Math.min(...points.map((p) => p.y - p.r)) - 10;
  const width = Math.max(...points.map((p) => p.x + p.r)) - left + 12,
    height = Math.max(...points.map((p) => p.y + p.r)) - top + 10;
  return (
    <svg
      data-ink-sketch=""
      width={width}
      height={height}
      style={{ maxWidth: "100%", maxHeight: 104 }}
      viewBox={[left, top, width, height].join(" ")}
      textAnchor="middle"
      dominantBaseline="central"
      fontSize="13"
      fontFamily="serif"
    >
      {shapes}
    </svg>
  );
}
