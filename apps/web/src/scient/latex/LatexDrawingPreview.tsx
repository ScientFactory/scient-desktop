import { graphSketch } from "./LatexGraphSketch";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import { withOccurrenceKeys } from "./latexOccurrenceKeys";
import { LatexProsePreview } from "./LatexProsePreview";
import { latexSourceArgument, latexWithoutComments } from "./latexSourceSyntax";

// A schematic of explicit integer grid data only. Never interpret the
// drawing language, dimensions, paths or author-defined expressions.
type Pair = [number, number];
function pairs(value: string, max: number): Pair[] | null {
  if (!value.trim()) return [];
  const entries = value.split(",");
  if (entries.length > 64) return null;
  const points: Pair[] = [];
  for (const entry of entries) {
    const match = /^\s*(\d)\/(\d)\s*$/.exec(entry);
    if (!match || Number(match[1]) > max || Number(match[2]) > max) return null;
    points.push([Number(match[1]), Number(match[2])]);
  }
  return points;
}

function gridDefinition(preamble: string, name: string) {
  const input = latexWithoutComments(preamble);
  const definitions = [
    ...input.matchAll(/\\(?:re)?newcommand\s*\{\\([A-Za-z]+)\}\s*\[4\]/g),
  ].filter((entry) => entry[1] === name);
  if (definitions.length !== 1) return false;
  const def = definitions[0]!;
  const body = latexSourceArgument(input, def.index + def[0].length)?.value.replace(/\s/g, "");
  return (
    !!body &&
    body.includes("\\begin{tikzpicture}") &&
    body.includes("\\foreach\\x/\\yin{#4}\\fill[gray!50](\\x,\\y)rectangle+(1,1);") &&
    body.includes("grid(#2+0.99,#2+0.99)") &&
    body.includes("\\foreach\\x/\\yin{#3}\\filldraw(\\x,\\y)circle(")
  );
}

export function drawingPreview(
  raw: string,
  preamble: string,
  table: boolean,
): React.ReactElement | null {
  // One definition check for the entire source atom, including nested cells.
  return renderDrawing(raw, table, (name) => gridDefinition(preamble, name));
}

function renderDrawing(
  raw: string,
  table: boolean,
  accepts: (name: string) => boolean,
): React.ReactElement | null {
  if (raw.length > 12000 || !raw.includes("/")) return null;
  // Only unwrap a matched, complete math span. The node keeps the original
  // delimiters, punctuation and whitespace for navigation and editing.
  const span = raw.trim();
  const delimiters = table
    ? undefined
    : ([
        ["\\[", "\\]"],
        ["$$", "$$"],
        ["\\(", "\\)"],
        ["$", "$"],
      ] as const);
  const pair = delimiters?.find(
    ([left, right]) =>
      span.startsWith(left) && span.endsWith(right) && span.length > left.length + right.length,
  );
  const array = /^\\begin\{eqnarray\*?\}([\s\S]+)\\end\{eqnarray\*?\}$/u.exec(span);
  if (array && span.startsWith("\\begin{eqnarray*}") !== span.endsWith("\\end{eqnarray*}"))
    return null;
  const display = !!array || pair?.[0] === "\\[" || pair?.[0] === "$$";
  const body = pair ? span.slice(pair[0].length, -pair[1].length).trim() : (array?.[1] ?? span);
  const calls = [
    ...body.matchAll(
      /\\([A-Za-z]+)\{\s*scale\s*=\s*\d+(?:\.\d+)?\s*\}\s*\{([1-8])\}\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,
    ),
  ];
  const name = calls[0]?.[1];
  if (
    !name ||
    calls.length > (span.startsWith("\\begin{table}") ? 120 : 24) ||
    calls.some((call) => call[1] !== name) ||
    !accepts(name)
  )
    return null;
  const nested = (cell: string) => renderDrawing(cell, false, (child) => child === name);
  if (span.startsWith("\\begin{table}")) return drawingFloat(span, nested);
  // Preserve explicit table rows and cells. Do not flatten multicolumn or
  // other layout commands into what would look like a single equation.
  const simpleTable =
    /^\\begin\{center\}\s*\\begin\{tabular\}\{([lcr]+)\}([\s\S]*)\\end\{tabular\}\s*\\end\{center\}$/u.exec(
      span,
    );
  if (simpleTable && !simpleTable[2]!.includes("\\begin")) {
    const rows = simpleTable[2]!.trim().split(/\\\\(?:\[\d+pt\])?/u);
    if (rows.length > 1 && rows.length <= 12) {
      const lines = [];
      for (const { key: rowKey, value: row } of withOccurrenceKeys(rows, (text) => text)) {
        const cells = row.split("&");
        if (cells.length > simpleTable[1]!.length) return null;
        const previews = withOccurrenceKeys(cells, (text) => text).map(({ key, value }) => ({
          key,
          cell: nested(value.trim()),
        }));
        if (previews.some(({ cell }) => !cell)) return null;
        lines.push(
          <span key={rowKey} style={{ display: "table-row" }}>
            {previews.map(({ cell, key }) => (
              <span
                key={key}
                style={{ display: "table-cell", padding: ".15em .4em", whiteSpace: "nowrap" }}
              >
                {cell}
              </span>
            ))}
          </span>,
        );
      }
      return (
        <span data-grid-table="" style={{ display: "block", maxWidth: "100%", overflowX: "auto" }}>
          <span style={{ display: "table", marginInline: "auto" }}>{lines}</span>
        </span>
      );
    }
  }
  const residue = body.replace(/\\hspace\{-?\d+(?:\.\d+)?(?:mm|cm|em)\}/gu, "");
  let surrounding = residue;
  for (const call of calls) surrounding = surrounding.replace(call[0], "");
  if (display && !/^[\s.,;:]*$/u.test(surrounding) && calls.length <= 4) {
    // Give the drawings local names in the preview so the relation remains
    // legible. Never expand a TikZ call in the mathematical typesetter.
    let expression = body;
    const legend = [];
    for (const [i, call] of calls.entries()) {
      const grid = nested(call[0]);
      if (!grid) return null;
      expression = expression.replace(call[0], `\\boxed{\\mathrm{P}_{${i + 1}}}`);
      legend.push(
        <span key={call.index}>
          {" "}
          P<sub>{i + 1}</sub> = {grid}
        </span>,
      );
    }
    expression = expression.replace(/\\hspace\{-?\d+(?:\.\d+)?(?:mm|cm|em)\}/g, "");
    if (expression.includes(`\\${name}`) || /\\(?:draw|foreach|begin|tikz|end)\b/.test(expression))
      return null;
    let rows = [expression];
    if (array) {
      if (/[%$#]|\\&/u.test(expression)) return null;
      rows = expression
        .replace(/\\label\{[A-Za-z0-9:._-]+\}|\\nonumber\b/gu, "")
        .trim()
        .split(/\\\\/u);
      if (
        rows.length > 8 ||
        rows.some((row) => row.split("&").length !== 3 || /\\(?:label|tag|intertext)\b/u.test(row))
      )
        return null;
      rows = rows.map((row) => row.replace(/&/gu, " "));
    }
    return (
      <span
        data-drawing-formula=""
        style={{
          display: "inline-block",
          maxWidth: "100%",
          textAlign: "center",
          verticalAlign: "middle",
        }}
      >
        <span style={{ display: "block", overflowX: "auto", paddingBlock: "0.3em" }}>
          {withOccurrenceKeys(rows, (text) => text).map(({ value: row, key }) => (
            <span key={key} style={{ display: "block" }}>
              <LatexProsePreview source={`$${row.trim()}$`} />
            </span>
          ))}
        </span>
        <small>{legend}</small>
      </span>
    );
  }
  const parts = [];
  let offset = 0;
  const plain = (text: string) =>
    text
      .replace(/\\(?:begin|end)\{center\}|\\begin\{tabular\}\{[lcr|]+\}|\\end\{tabular\}/g, "")
      .replace(/\\hspace\{-?\d+(?:\.\d+)?(?:mm|cm|em)\}/g, "")
      .replace(/[$&]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  for (const call of calls) {
    const label = plain(body.slice(offset, call.index))
      .replace(/\\([{}])/gu, "$1")
      .replace(/\\in\b/gu, " ∈ ");
    const relation = /^\\sim_\{([a-zA-Z]{1,4})\}$/u.exec(label);
    if (!relation && !/^[\w .,;:=+{}∈-]*$/.test(label)) return null;
    const size = Number(call[2]);
    const dots = pairs(call[3]!, size),
      cells = pairs(call[4]!, size);
    if (!dots || !cells || dots.length !== size) return null;
    const side = size + 1;
    const scale = Number(/scale\s*=\s*([\d.]+)/u.exec(call[0])?.[1]);
    if (!(scale > 0 && scale <= 5)) return null;
    const extent = Math.max(1, Math.min(12, side * scale * 0.86));
    parts.push(
      <span key={call.index} style={{ whiteSpace: "nowrap" }}>
        {relation ? (
          <>
            {" ∼"}
            <sub>{relation[1]}</sub>{" "}
          </>
        ) : (
          label && " " + label + " "
        )}
        <svg
          role="img"
          aria-label={m(
            msg`Grid with points ${{ points: call[3]! }} and shaded cells ${{ cells: call[4]! }}`,
          )}
          viewBox={`-0.1 -0.1 ${side + 0.2} ${side + 0.2}`}
          style={{
            display: "inline-block",
            verticalAlign: "middle",
            width: extent + "em",
            height: extent + "em",
          }}
        >
          {withOccurrenceKeys(cells, (point) => point.join("/")).map(({ value: [x, y], key }) => (
            <rect key={key} x={x} y={size - y} width="1" height="1" fill="#b8bbc1" />
          ))}
          {Array.from({ length: size }, (_, i) => (
            <path
              key={i}
              stroke="currentColor"
              strokeWidth=".035"
              d={`M0 ${i + 1}h${side} M${i + 1} 0v${side}`}
            />
          ))}
          {withOccurrenceKeys(dots, (point) => point.join("/")).map(({ value: [x, y], key }) => (
            <circle key={key} cx={x} cy={side - y} r=".17" fill="currentColor" />
          ))}
        </svg>
      </span>,
    );
    offset = call.index + call[0].length;
  }
  const tail = plain(body.slice(offset)).replace(/\\([{}])/gu, "$1");
  if (!/^[.,;:}]*$/.test(tail)) return null;
  return (
    <span
      data-grid-preview=""
      data-grid-display={display || undefined}
      style={{
        fontFamily: "var(--scient-latex-english-font, serif)",
        ...(display
          ? ({
              display: "block",
              textAlign: "center",
              textIndent: 0,
              marginBlock: "0.65em",
              overflowX: "auto",
            } as const)
          : {}),
        ...(table
          ? {
              display: "inline-block",
              maxWidth: "100%",
              textAlign: "center" as const,
              lineHeight: 1.6,
              verticalAlign: "middle",
            }
          : {}),
      }}
    >
      {parts}
      {tail}
    </span>
  );
}

// A compact read-only view of a ruled table of literal examples. Column
// positions stay fixed, even for blank entries. Keep fractional multirow
// references as source in the originating cell instead of guessing a span.
function drawingFloat(raw: string, render: (cell: string) => React.ReactElement | null) {
  const text = raw.replace(/\s+/gu, " ");
  const at = text.indexOf("\\begin{tabular}");
  const end = text.indexOf("\\end{tabular}");
  if (
    at < 0 ||
    end <= at ||
    !/^\\begin\{table\}(?:\[[htbp!]+\])? *\{? *(?:\\renewcommand\{\\arraystretch\}\{[\d.]+\} *)?(?:\\setlength\{\\tabcolsep\}\{[\d.]+pt\} *)?\\begin\{center\} *$/u.test(
      text.slice(0, at),
    )
  )
    return null;
  const ending =
    /^\\end\{tabular\} *\\end\{center\} *\}? *(?:\\vspace\{-?[\d.]+cm\} *)?\\caption\{((?:[^{}\\%$#&]|\$\d+\$)+)\} *(?:\\label\{[\w:.-]+\} *)?\\end\{table\}$/u.exec(
      text.slice(end),
    );
  const spec = /^\\begin\{tabular\}\{([lcr| ]+)\}/u.exec(text.slice(at));
  if (
    !ending ||
    !spec ||
    /^\\begin\{table\}(?:\[[htbp!]+\])? *\{/u.test(text) !==
      /^\\end\{tabular\} *\\end\{center\} *\}/u.test(text.slice(end))
  )
    return null;
  const format = spec[1]!.replace(/ /gu, "");
  const alignments = format.replace(/\|/gu, "");
  const borders = format.split(/[lcr]/u);
  const columns = alignments.length;
  const rule = (count: number) =>
    count > 1 ? "3px double currentColor" : count === 1 ? "1px solid currentColor" : "none";
  const caption = ending[1]!.replace(/\$(\d+)\$/gu, "$1");
  if (!columns || columns > 12) return null;
  const rows = text.slice(at + spec[0].length, end).split(/\\\\(?:\[\d+pt\])?/u);
  if (rows.length > 16) return null;
  const lines = [];
  // A cline belongs to the boundary, including a trailing line after the last row.
  const parsed = rows.map((line) => {
    const counts = Array<number>(columns).fill(0);
    const prefix = line.match(/^(?: *\\(?:hline\b|cline *\{\d+-\d+\}))+/u)?.[0] ?? "";
    for (const match of prefix.matchAll(/\\(?:hline\b|cline *\{(\d+)-(\d+)\})/gu)) {
      const start = Number(match[1] ?? 1);
      const stop = Number(match[2] ?? columns);
      if (start < 1 || stop > columns || start > stop) return null;
      for (let i = start - 1; i < stop; ++i) counts[i] = counts[i]! + 1;
    }
    const row = line.slice(prefix.length).trim();
    return { counts, cells: row ? row.split("&") : [] };
  });
  for (const [index, row] of parsed.entries()) {
    if (!row || row.cells.length > columns) return null;
    const { cells, counts } = row;
    if (!cells.length) {
      if (index === parsed.length - 1) break;
      return null;
    }
    const below = parsed[index + 1];
    const entries = [];
    for (const [j, cell] of cells.entries()) {
      const value = cell.trim();
      const single = /^\\multicolumn\{1\}\{[lcr|]+\} *\{ *(\$[^$]*\$) *\}$/u.exec(value);
      const body = single?.[1] ?? value;
      const label = /^(?:\\footnotesize\{([^{}]*)\}|\{\\footnotesize +([^{}]*)\})$/u.exec(body);
      const ref =
        /^\\footnotesize\{\\multirow\{[\d.]+\}\{[\d.]+cm\}\{((?:[\w. ]+~\\ref\{[\w:.-]+\})?)\}\}$/u.exec(
          body,
        );
      const grouped =
        /^\\multirow\{\d+(?:\.\d+)?\}\{\*\}\{\\footnotesize\{([\w. ]+~\\ref\{[\w:.-]+\})\}\}$/u.exec(
          body,
        );
      let content: React.ReactNode;
      if (!body) content = "";
      else if (/^\$[^$]+\$$/u.test(body) && !body.includes("\\begin")) {
        content = render(body);
        if (!content) return null;
      } else if (label && /^[\p{L}\d .-]+$/u.test(label[1] ?? label[2]!))
        content = label[1] ?? label[2];
      else if (ref) content = ref[1] && <code>{ref[1]}</code>;
      else if (grouped) content = <code>{grouped[1]}</code>;
      else return null;
      const override = /^\\multicolumn\{1\}\{([|]*)([lcr])([|]*)\}/u.exec(value);
      const align = override?.[2] ?? alignments[j];
      entries.push(
        <span
          role="cell"
          key={j}
          style={{
            textAlign: align === "l" ? "left" : align === "r" ? "right" : "center",
            borderTop: rule(counts[j]!),
            // A partial last row may leave this column without a cell below.
            borderBottom: rule(below && j >= below.cells.length ? below.counts[j]! : 0),
            borderLeft: rule(override ? override[1]!.length : j === 0 ? borders[0]!.length : 0),
            borderRight: rule(override ? override[3]!.length : borders[j + 1]!.length),
          }}
        >
          {content}
        </span>,
      );
    }
    lines.push(
      <span key={index} role="row">
        {entries}
      </span>,
    );
  }
  if (!lines.length) return null;
  return (
    <span data-grid-table="" className="scient-latex-grid-float">
      <span role="table" aria-label={caption} dir="ltr">
        {lines}
      </span>
      <span>{caption}</span>
    </span>
  );
}

export function figureSummary(raw: string) {
  if (!/^\\begin\{figure\*?\}/.test(raw) || !raw.includes("\\begin{tikzpicture}")) return null;
  const input = latexWithoutComments(raw);
  const command = /\\caption\s*(?=\{)/.exec(input);
  const caption = command && latexSourceArgument(input, command.index + command[0].length);
  if (!caption?.value.trim()) return null;
  return caption.value.replace(/\s+/g, " ").trim();
}

// A schematic, never an evaluator. Admit only a complete literal picture
// with numeric coordinates. Unsupported syntax keeps the caption and source.
export function coordinateSketch(raw: string, label: string) {
  if (raw.length > 12000) return null;
  if (/\\(?:foreach|node)\b/u.test(raw)) return graphSketch(raw, label);
  const picture =
    /^\\begin\{tikzpicture\}(?:\[(?:line width=\d+(?:\.\d+)?pt,)?scale=\d+(?:\.\d+)?(?:,baseline=\(bb\.center\))?\])?\s*([\s\S]*?)\\end\{tikzpicture\}$/u.exec(
      raw,
    );
  if (!picture) return null;
  const steps = picture[1]!.trim().split(";");
  if (steps.pop() !== "" || steps.length > 128) return null;
  const shapes = [];
  const xs: number[] = [],
    ys: number[] = [];
  let origin = false;
  for (const [i, command] of steps.entries()) {
    const op = command.trim();
    if (op === "\\coordinate (O) at (0,0)" && !origin) {
      origin = true;
      continue;
    }
    if (op.includes("(O)") && !origin) return null;
    const coordinates: number[] = [];
    const form = op
      .replace(/\(O\)/gu, "(0,0)")
      .replace(/\((-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)\)/gu, (_, x, y) => {
        coordinates.push(Number(x), -Number(y));
        return "@";
      });
    if (op.includes("@") || !coordinates.length) return null;
    const [x, y, a = 0, b = 0] = coordinates as [number, number, ...number[]];
    xs.push(x);
    ys.push(y);
    if (form === "\\coordinate (bb) at @") continue;
    if (/^\\draw\s*\[dashed\]\s*@--\+\+@$/u.test(form)) {
      xs.push(x + a);
      ys.push(y + b);
      shapes.push(<line key={i} x1={x} y1={y} x2={x + a} y2={y + b} strokeDasharray=".45 .3" />);
    } else if (/^\\(?:draw|path\[use as bounding box\])\s*@\s+rectangle\s+@$/u.test(form)) {
      xs.push(a);
      ys.push(b);
      if (form.startsWith("\\draw"))
        shapes.push(
          <rect
            key={i}
            x={Math.min(x, a)}
            y={Math.min(y, b)}
            width={Math.abs(a - x)}
            height={Math.abs(b - y)}
          />,
        );
    } else {
      const dot = /^\\fill\[black!100\]\s*@\+\+@ circle\((\d(?:\.\d+)?)ex\)$/u.exec(form);
      if (dot) {
        xs.push(x + a);
        ys.push(y + b);
        shapes.push(
          <circle key={i} cx={x + a} cy={y + b} r={Number(dot[1]) * 0.23} fill="currentColor" />,
        );
        continue;
      }
      const text =
        /^\\path\s+@\s+node\s+\{([a-zA-Z0-9 ]*)\$(\\boldsymbol\{\\rightarrow\}|[a-zA-Z0-9]+(?:_[a-zA-Z0-9])?)\$\}$/u.exec(
          form,
        );
      if (!text) return null;
      const [base, subscript] = text[2]!.split("_");
      const value = text[1]! + (base!.startsWith("\\") ? "→" : base!);
      xs.push(x - value.length * 0.4, x + value.length * 0.4);
      shapes.push(
        <text
          key={i}
          x={x}
          y={y}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="1.35"
          stroke="none"
          fill="currentColor"
        >
          {value}
          {subscript && (
            <tspan dy="0.35em" fontSize="70%">
              {subscript}
            </tspan>
          )}
        </text>,
      );
    }
  }
  if (!shapes.length) return null;
  const left = Math.min(...xs) - 1,
    top = Math.min(...ys) - 1;
  const width = Math.max(...xs) + 1 - left,
    height = Math.max(...ys) + 1 - top;
  if (width > 100 || height > 100 || height > width * 3) return null;
  return (
    <svg
      data-coordinate-sketch=""
      role="img"
      aria-label={label}
      fill="none"
      stroke="currentColor"
      strokeWidth=".09"
      viewBox={[left, top, width, height].join(" ")}
      style={{
        display: "inline-block",
        width: width * 9,
        maxWidth: "100%",
        height: "auto",
        verticalAlign: "middle",
      }}
    >
      {shapes}
    </svg>
  );
}
