import { latexSourceArgument } from "./latexSourceSyntax";

// Read a small, finite graph notation for the schematic shown before the user
// opts into TeX rendering. Reject a whole picture on any unknown statement.
function statements(source: string) {
  const result: string[] = [];
  let budget = 256;
  function read(input: string, depth: number): boolean {
    let rest = input.trim();
    while (rest) {
      if (--budget < 0) return false;
      const loop = /^\\foreach\s*\\([a-zA-Z])\s+in\s*\{(\d{1,2}(?:,(?:\d{1,2}|\.\.\.))+)\}/u.exec(
        rest,
      );
      if (loop) {
        if (depth >= 2) return false;
        const body = latexSourceArgument(rest, loop[0].length);
        if (!body) return false;
        const list = loop[2]!.split(",");
        if (list.length === 3 && list[1] === "...") {
          const start = Number(list[0]),
            end = Number(list[2]);
          if (!Number.isFinite(end) || end <= start || end - start > 32) return false;
          list.splice(
            0,
            3,
            ...Array.from({ length: end - start + 1 }, (_, i) => String(start + i)),
          );
        }
        if (list.length > 32 || list.includes("...")) return false;
        for (const value of list) {
          const nested = body.value.replace(/\\([a-zA-Z]+)\b/gu, (token, name) =>
            name === loop[1] ? value : token,
          );
          if (!read(nested, depth + 1)) return false;
        }
        rest = rest.slice(body.end).trim();
        continue;
      }
      const unequal = /^\\ifnum(\d{1,2})=(\d{1,2})\\else\s*(\\draw[^;]*;)\s*\\fi$/u.exec(rest);
      if (unequal) return unequal[1] === unequal[2] || read(unequal[3]!, depth);
      const end = rest.indexOf(";");
      if (end < 0) return false;
      result.push(rest.slice(0, end).trim());
      rest = rest.slice(end + 1).trim();
    }
    return true;
  }
  return read(source, 0) ? result : null;
}

function component(value: string) {
  const parts = /^(-?[\d.]+)(?:([+-])([\d.]+))?(?:\*(\d+))?$/u.exec(value);
  if (!parts) return NaN;
  const first = Number(parts[1]),
    factor = Number(parts[4] ?? 1);
  return parts[2] ? first + Number(parts[2] + parts[3]!) * factor : first * factor;
}
function color(name: string) {
  return "var(--scient-color-" + name + ", currentColor)";
}

export function graphSketch(raw: string, label: string) {
  if (raw.length > 12000) return null;
  const picture =
    /^\\begin\{tikzpicture\}(?:\[scale=([\d.]+)(?:,\s*every node\/\.style=\{font=\\small\\bfseries\})?\])?\s*([\s\S]+)\\end\{tikzpicture\}$/u.exec(
      raw,
    );
  if (!picture) return null;
  const steps = statements(picture[2]!);
  const scale = Number(picture[1] ?? 1);
  if (!steps || !(scale > 0 && scale <= 5)) return null;
  const points = new Map<string, { x: number; y: number }>();
  const edges: React.ReactElement[] = [],
    nodes: React.ReactElement[] = [];
  const bounds: { x: number; y: number }[] = [];
  function position(value: string) {
    const pair = /^([^,:]+)([,:])([^,:]+)$/u.exec(value);
    if (!pair) return points.get(value);
    const a = component(pair[1]!.trim()),
      b = component(pair[3]!.trim());
    const polar = pair[2] === ":";
    const x = scale * (polar ? Math.cos((a * Math.PI) / 180) * b : a);
    const y = -scale * (polar ? Math.sin((a * Math.PI) / 180) * b : b);
    return Math.abs(x) <= 50 && Math.abs(y) <= 50 ? { x, y } : undefined;
  }
  for (const step of steps) {
    const coord = /^\\coordinate\s*\((\w+)\)\s*at\s*\(([^()]+)\)$/u.exec(step);
    if (coord) {
      const point = position(coord[2]!);
      if (!point || points.has(coord[1]!)) return null;
      points.set(coord[1]!, point);
      continue;
    }
    const draw = /^\\draw(?:\[([a-zA-Z, ]+)\])?\s*(.+)$/u.exec(step);
    if (draw) {
      const options = draw[1]?.split(",").map((x) => x.trim()) ?? [];
      const colors = options.filter((x) => !["thick", "very thick", "dashed"].includes(x));
      if (colors.length > 1 || (colors.length && !/^[a-zA-Z]+$/u.test(colors[0]!))) return null;
      const stroke = colors.length ? color(colors[0]!) : "currentColor";
      const bend = /\((\w+)\)\s+to\[bend right=(\d{1,2})\]\s+\((\w+)\)$/u.exec(draw[2]!);
      if (bend) {
        const a = points.get(bend[1]!),
          b = points.get(bend[3]!);
        if (!a || !b || Number(bend[2]) > 60 || edges.length >= 512) return null;
        const turn = Math.tan((Number(bend[2]) * Math.PI) / 180) / 2;
        const cx = (a.x + b.x) / 2 - (b.y - a.y) * turn,
          cy = (a.y + b.y) / 2 + (b.x - a.x) * turn;
        bounds.push(a, b, { x: cx, y: cy });
        edges.push(
          <path
            key={edges.length}
            d={["M", a.x, a.y, "Q", cx, cy, b.x, b.y].join(" ")}
            stroke={stroke}
            strokeWidth={0.033}
            fill="none"
          />,
        );
      }
      const chain = draw[2]!
        .slice(0, bend?.index ?? draw[2]!.length)
        .trim()
        .replace(/\s*--\s*/gu, "--");
      if (!chain) continue;
      for (const path of chain.split(/\s+(?=\()/u)) {
        if (!/^\(\w+\)(?:--\(\w+\))+(?:--cycle)?$/u.test(path)) return null;
        const ids = path.match(/\w+/gu)!;
        let previous = points.get(ids[0]!);
        for (const name of ids.slice(1)) {
          const next = points.get(name === "cycle" ? ids[0]! : name);
          if (!previous || !next || edges.length >= 512) return null;
          bounds.push(previous, next);
          edges.push(
            <line
              key={edges.length}
              x1={previous.x}
              y1={previous.y}
              x2={next.x}
              y2={next.y}
              stroke={stroke}
              strokeWidth={options.includes("very thick") ? 0.047 : 0.033}
              strokeDasharray={options.includes("dashed") ? "0.12 0.08" : undefined}
            />,
          );
          previous = next;
        }
      }
      continue;
    }
    const vertex = /^\\node\[([^\]]+)\]\s*(?:\((\w+)\)\s*)?at\s*\(([^()]+)\)\s*\{([^;]+)\}$/u.exec(
      step,
    );
    if (!vertex) return null;
    const point = position(vertex[3]!);
    const options = vertex[1]!.split(",").map((x) => x.trim());
    if (
      !point ||
      !options.includes("circle") ||
      options.some(
        (x) =>
          !/^(?:circle|draw|(?:draw|fill|text)=[a-zA-Z]+|minimum size=[\d.]+mm|inner sep=\d+pt|font=\\bfseries)$/u.test(
            x,
          ),
      )
    )
      return null;
    const field = (key: string) =>
      options.find((x) => x.startsWith(key + "="))?.slice(key.length + 1);
    const text = /^(?:([a-zA-Z0-9]+)|\$([a-zA-Z]+)(?:_\{(\d+)\})?\$)$/u.exec(vertex[4]!);
    const radius = parseFloat(field("minimum size") ?? "6") / 20;
    if (!text || !(radius > 0 && radius <= 1) || vertex[4]!.length > 16) return null;
    if (vertex[2]) {
      if (points.has(vertex[2])) return null;
      points.set(vertex[2], point);
    }
    const padding = Math.max(
      radius,
      ((text[1] ?? text[2]!).length + (text[3]?.length ?? 0)) * radius * 0.4,
    );
    bounds.push(
      { x: point.x - padding, y: point.y - radius },
      { x: point.x + padding, y: point.y + radius },
    );
    const fill = field("fill"),
      stroke = field("draw"),
      ink = field("text");
    nodes.push(
      <g key={nodes.length} transform={"translate(" + point.x + " " + point.y + ")"}>
        <circle
          r={radius}
          fill={fill ? color(fill) : "white"}
          stroke={stroke ? color(stroke) : options.includes("draw") ? "currentColor" : "none"}
          strokeWidth={0.033}
        />
        <text
          fontSize={radius}
          textAnchor="middle"
          dominantBaseline="central"
          fontWeight="bold"
          fill={ink ? color(ink) : "currentColor"}
        >
          {text[1] ?? text[2]}
          {text[3] && (
            <tspan dy=".3em" fontSize="70%">
              {text[3]}
            </tspan>
          )}
        </text>
      </g>,
    );
  }
  if (!edges.length || !nodes.length) return null;
  const xs = bounds.map((pt) => pt.x),
    ys = bounds.map((pt) => pt.y);
  const left = Math.min(...xs) - 0.15,
    top = Math.min(...ys) - 0.15;
  const width = Math.max(...xs) + 0.15 - left,
    height = Math.max(...ys) + 0.15 - top;
  if (height > width * 3) return null;
  return (
    <svg
      data-coordinate-sketch=""
      role="img"
      aria-label={label}
      viewBox={[left, top, width, height].join(" ")}
      style={{
        display: "block",
        marginInline: "auto",
        width: (width * 96) / 2.54,
        maxWidth: "100%",
        maxHeight: "24em",
        height: "auto",
      }}
    >
      {edges}
      {nodes}
    </svg>
  );
}
