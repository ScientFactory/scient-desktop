import { useId } from "react";

// Resolve literal names against the same document palette as the paper.
const ink = (name: string) =>
  name === "black" ? "currentColor" : `var(--scient-color-${name}, currentColor)`;

// Closed, literal subsets only. No expansion, expression evaluator or TeX
// process. A single unrecognised instruction invalidates the whole sketch.
function transitions(source: string, marker: string) {
  const lines = source.split(";").map((s) => s.trim());
  if (lines.pop() !== "") return null;
  const nodes = new Map<string, { x: number; label: string }>();
  const edges = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const point = /^\\node\[\w+\] \((\w+)\) at \((\d+(?:\.\d+)?),0\) \{([A-Za-z0-9]+)\}$/u.exec(
      line,
    );
    if (point) {
      const x = Number(point[2]);
      if (
        edges.length ||
        nodes.has(point[1]!) ||
        x > 100 ||
        [...nodes.values()].some((node) => Math.abs(node.x - x) < 1.5)
      )
        return null;
      nodes.set(point[1]!, { x, label: point[3]! });
      continue;
    }
    const edge =
      /^\\draw\[->,(\w+),thick\] \((\w+)\) to\[bend left=(\d+)\] node\[(above|below)\] \{\$(\d+\/\d+)\$\} \((\w+)\)$/u.exec(
        line,
      );
    if (!edge) return null;
    const a = nodes.get(edge[2]!);
    const b = nodes.get(edge[6]!);
    if (
      !a ||
      !b ||
      a === b ||
      Number(edge[3]) < 1 ||
      Number(edge[3]) > 60 ||
      a.x < b.x !== (edge[4] === "above") ||
      seen.has(edge[2] + ":" + edge[6]) ||
      [...nodes.values()].some((n) => (n.x - a.x) * (n.x - b.x) < 0)
    )
      return null;
    seen.add(edge[2] + ":" + edge[6]);
    edges.push({ a, b, color: ink(edge[1]!), label: edge[5]!, sign: Math.sign(b.x - a.x) });
  }
  if (!edges.length || nodes.size > 8) return null;
  const xs = [...nodes.values()].map((n) => n.x);
  const x = (v: number) => 24 + (v - Math.min(...xs)) * 46;
  return (
    <svg
      viewBox={"0 0 " + (x(Math.max(...xs)) + 24) + " 108"}
      width="100%"
      role="img"
      aria-label={edges.map((e) => e.a.label + " → " + e.b.label + " " + e.label).join(", ")}
    >
      <defs>
        <marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
          <path d="M0 0 L6 3 L0 6 Z" fill="currentColor" />
        </marker>
      </defs>
      {edges.map(({ a, b, label, sign, color }) => {
        const middle = (x(a.x) + x(b.x)) / 2;
        const y = 54 - 8 * sign;
        return (
          <g key={a.x + ":" + b.x}>
            <path
              d={[
                "M",
                x(a.x) + sign * 17,
                y,
                "Q",
                middle,
                54 - 36 * sign,
                x(b.x) - sign * 17,
                y,
              ].join(" ")}
              stroke={color}
              fill="none"
              strokeWidth={1.6}
              markerEnd={"url(#" + marker + ")"}
            />
            <text x={middle} y={sign > 0 ? 22 : 98} textAnchor="middle" fill="currentColor">
              {label}
            </text>
          </g>
        );
      })}
      {[...nodes.values()].map((n) => (
        <g key={n.x} transform={"translate(" + x(n.x) + " 54)"}>
          <circle r={18} fill="none" stroke="currentColor" strokeWidth={1.5} />
          <text y={6} textAnchor="middle" fill="currentColor">
            {n.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

function columns(source: string) {
  // Read literal triples only when the loop body consists of exactly one
  // centred rectangle, its numeric height and its category label.
  const match =
    /^\\draw\[\w+\] \(0,0\) -- \((\d+(?:\.\d+)?),0\);\s*\\foreach \\x\/\\v\/\\lab in \{([0-9A-Za-z/.,]+)\}\{\s*\\fill\[(\w+)\] \(\\x-(\.\d+),0\) rectangle \(\\x\+\4,\\v\);\s*\\node\[above\] at \(\\x,\\v\) \{\$\\v\$\};\s*\\node\[below\] at \(\\x,0\) \{\\lab\};\s*\}$/u.exec(
      source,
    );
  if (!match) return null;
  const end = Number(match[1]);
  const half = Number(match[4]);
  if (!(end > 0 && end < 100 && half > 0)) return null;
  const bars: { x: number; value: string; label: string }[] = [];
  for (const tuple of match[2]!.split(",")) {
    const item = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\/([A-Za-z0-9]{1,6})$/u.exec(tuple);
    if (!item) return null;
    const x = Number(item[1]);
    if (
      x < half ||
      x + half > end ||
      Number(item[2]) > 100 ||
      bars.some((b) => Math.abs(b.x - x) < half * 2)
    )
      return null;
    bars.push({ x, value: item[2]!, label: item[3]! });
  }
  const max = Math.max(...bars.map((b) => Number(b.value)));
  if (!max || bars.length > 8) return null;
  return (
    <svg
      viewBox="0 0 220 151"
      width="100%"
      role="img"
      aria-label={bars.map((b) => b.label + " " + b.value).join(", ")}
    >
      <path d="M0 122H220" stroke="currentColor" />
      {bars.map((b) => {
        const height = (Number(b.value) * 95) / max;
        const width = (half * 440) / end;
        return (
          <g
            key={b.x}
            transform={"translate(" + (b.x * 220) / end + " 0)"}
            textAnchor="middle"
            fill="currentColor"
          >
            <rect
              x={-width / 2}
              width={width}
              y={122 - height}
              height={height}
              fill={ink(match[3]!)}
            />
            <text y={116 - height}>{b.value}</text>
            <text y={143}>{b.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function LatexPanelSketch({ source }: { source: string }) {
  return (
    <div className="scient-local-sketch">
      <Sketch source={source} />
      <pre>{source}</pre>
    </div>
  );
}

function Sketch({ source }: { source: string }) {
  const marker = useId();
  if (source.length > 8192) return null;
  const picture = /^\\begin\{tikzpicture\}\[([^\]]+)\]\s*([\s\S]*?)\s*\\end\{tikzpicture\}$/u.exec(
    source,
  );
  if (!picture) return null;
  const options = picture[1]!;
  const body = picture[2]!;
  const svg =
    /^>=Stealth,every node\/\.style=\{font=\\small\},\s*\w+\/\.style=\{circle,draw=\w+,fill=\w+,minimum size=\d+mm,thick\}$/u.test(
      options,
    )
      ? transitions(body, marker)
      : /^x=\d+(?:\.\d+)?cm,y=\d+(?:\.\d+)?cm,font=\\small$/u.test(options)
        ? columns(body)
        : null;
  return svg ? <div data-panel-sketch="true">{svg}</div> : null;
}
