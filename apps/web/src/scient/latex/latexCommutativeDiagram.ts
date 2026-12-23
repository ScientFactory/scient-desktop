// A rectangular TikZ-CD with one straight arrow per edge can be drawn as
// native math cells. Only object and label ranges belong to the editor.
interface Cell {
  from: number;
  value: string;
  before: string;
  after: string;
}

function safeCell(text: string) {
  if (
    !text ||
    /[&%$"\r\n]|(?<!\\)#|\\\\|\\(?:ar|arrow|begin|end|def|input|label|tag|catcode|newcommand)\b/u.test(
      text,
    )
  )
    return false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      if (++i === text.length) return false;
    } else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

// MathLive treats long arrows as extensible commands and can consume the
// following cell separator. A relation glyph always ends in its own cell.
const arrows = {
  r: "\\rightarrow",
  l: "\\leftarrow",
  u: "\\uparrow",
  d: "\\downarrow",
  ru: "\\nearrow",
  ur: "\\nearrow",
  lu: "\\nwarrow",
  ul: "\\nwarrow",
  rd: "\\searrow",
  dr: "\\searrow",
  ld: "\\swarrow",
  dl: "\\swarrow",
};
const start = "\\begin{matrix}";
const end = "\\end{matrix}";

export function commutativeDiagram(source: string) {
  if (source.length > 16_384 || !source.includes("\\begin{tikzcd}")) return null;
  const head =
    /^(?:\\\[|\$\$)\s*\\begin\{tikzcd\}(?:\[(?:(?:row|column) sep=(?:tiny|small|large)(?:,\s*)?){1,2}\])?/u.exec(
      source,
    );
  const tail = /\\end\{tikzcd\}\s*(?:\\\]|\$\$)$/u.exec(source);
  if (!head || !tail || source.startsWith("$$") !== source.endsWith("$$")) return null;
  const body = source.slice(head[0].length, tail.index);
  if (/\\&|\\{3}|%/u.test(body)) return null;
  const rows = body.split("\\\\").map((row) => row.split("&"));
  const width = rows[0]!.length;
  if (rows.length > 8 || width > 8 || rows.some((row) => row.length !== width)) return null;
  const grid = Array.from({ length: 2 * rows.length - 1 }, () =>
    Array<Cell | undefined>(2 * width - 1).fill(undefined),
  );
  let offset = head[0].length;
  let edges = 0;
  for (const [r, row] of rows.entries()) {
    for (const [c, raw] of row.entries()) {
      if (!raw.trim()) {
        offset += raw.length + 1;
        continue;
      }
      const first = raw.search(/\\ar(?:row)?\s*\[/u);
      const object = raw.slice(0, first < 0 ? raw.length : first).trim();
      if (!safeCell(object) || object.startsWith("[")) return null;
      grid[2 * r]![2 * c] = {
        from: offset + raw.indexOf(object),
        value: object,
        before: "",
        after: "",
      };
      let rest = first < 0 ? "" : raw.slice(first);
      while (rest) {
        const edge =
          /^\\ar(?:row)?\s*\[\s*([rl][ud]?|[ud][rl]?)\s*(,\s*hook\s*)?(?:,\s*"([^"]+)"(')?\s*)?\]\s*/u.exec(
            rest,
          );
        if (!edge) return null;
        const direction = edge[1] as keyof typeof arrows;
        const dx = direction.includes("r") ? 1 : direction.includes("l") ? -1 : 0;
        const dy = direction.includes("d") ? 1 : direction.includes("u") ? -1 : 0;
        if (!rows[r + dy]?.[c + dx]?.trim()) return null;
        const line = grid[2 * r + dy];
        const col = 2 * c + dx;
        if (!line || col < 0 || col >= line.length || line[col] || (edge[2] && dy)) return null;
        const arrow = edge[2]
          ? dx > 0
            ? "\\hookrightarrow"
            : "\\hookleftarrow"
          : arrows[direction];
        const value = edge[3] ?? "";
        if (value && (!safeCell(value) || value.trim() !== value)) return null;
        const flip = !!edge[4] !== (dx ? dx < 0 : dy < 0);
        const from = offset + raw.length - rest.length + edge[0].indexOf('"') + 1;
        line[col] = !value
          ? { from, value, before: arrow, after: "" }
          : dx
            ? {
                from,
                value,
                before: flip ? "\\underset{" : "\\overset{",
                after: "}{" + arrow + "}",
              }
            : {
                from,
                value,
                before: flip ? "{}^{" : arrow + "^{",
                after: flip ? "}" + arrow : "}",
              };
        edges++;
        rest = rest.slice(edge[0].length);
      }
      offset += raw.length + 1;
    }
    offset++;
  }
  if (!edges) return null;
  const tex =
    start +
    grid
      .map((row) =>
        row.map((cell) => (cell ? cell.before + cell.value + cell.after : "")).join(" & "),
      )
      .join(" \\\\ ") +
    end;
  return {
    tex,
    patch(next: string): string | null {
      if (tex === next) return source;
      if (!next.startsWith(start) || !next.endsWith(end)) return null;
      const changed = next.slice(start.length, -end.length).split("\\\\");
      if (changed.length !== grid.length) return null;
      const edits: { cell: Cell; text: string }[] = [];
      for (const [i, row] of grid.entries()) {
        const cells = changed[i]!.split("&");
        if (cells.length !== row.length) return null;
        for (const [j, cell] of row.entries()) {
          const written = cells[j]!.trim();
          if (written === (cell ? cell.before + cell.value + cell.after : "")) continue;
          if (!cell?.value || !written.startsWith(cell.before) || !written.endsWith(cell.after))
            return null;
          const text = written.slice(cell.before.length, written.length - cell.after.length);
          if (!safeCell(text)) return null;
          edits.push({ cell, text });
        }
      }
      let result = source;
      for (const { cell, text } of edits.sort((a, b) => b.cell.from - a.cell.from))
        result = result.slice(0, cell.from) + text + result.slice(cell.from + cell.value.length);
      const reopened = commutativeDiagram(result);
      return reopened &&
        reopened.tex.replace(/\s*(&|\\\\)\s*/gu, "$1") === next.replace(/\s*(&|\\\\)\s*/gu, "$1")
        ? result
        : null;
    },
  };
}
