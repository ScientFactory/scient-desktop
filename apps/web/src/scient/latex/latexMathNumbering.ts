import { isFixedMathGrid, latexDisplayMathKind } from "./latexDisplayMathKinds";
import { matrixAt } from "../math/input/matrix";

interface NumberingCommand {
  from: number;
  to: number;
}

interface MathRow {
  columns: number;
  source: string;
  separator: string;
  commands: NumberingCommand[];
  visible: string;
  positions: number[];
}

function argumentEnd(source: string, from: number): number | null {
  if (source[from] !== "{") return null;
  let depth = 1;
  for (let at = from + 1; at < source.length; at++) {
    if (source[at] === "\\") at++;
    else if (source[at] === "%") return null;
    else if (source[at] === "{") depth++;
    else if (source[at] === "}" && --depth === 0) return at + 1;
  }
  return null;
}

/** Whether text put right after a control word would read as part of its name. */
const joinsCommand = (before: string, after: string) =>
  /\\[A-Za-z]+$/u.test(before) && /^[\p{L}\p{M}]/u.test(after);

/** Separate outer equation rows without splitting rows in matrices or braced arguments. */
function mathRows(body: string): MathRow[] | null {
  const rows: MathRow[] = [];
  let start = 0;
  let depth = 0;
  const environments: string[] = [];
  let commands: NumberingCommand[] = [];
  let columns = 1;
  const addRow = (to: number, separator: string) => {
    const source = body.slice(start, to);
    const positions: number[] = [];
    let visible = "";
    let commandIndex = 0;
    for (let at = 0; at < source.length;) {
      const command = commands[commandIndex];
      if (command?.from === at) {
        at = command.to;
        commandIndex++;
        // A hidden command must not join a control word to the letter after it; the
        // drawing-only space maps to the command, so an edit touching it is refused.
        if (joinsCommand(visible, source.slice(at))) {
          positions.push(command.from);
          visible += " ";
        }
      } else {
        positions.push(at);
        visible += source[at++];
      }
    }
    rows.push({ source, separator, commands, visible, positions, columns });
    columns = 1;
    commands = [];
    start = to + separator.length;
  };
  for (let at = 0; at < body.length;) {
    const char = body[at];
    if (char === "%") return null;
    if (char !== "\\") {
      if (char === "&" && depth === 0 && !environments.length) columns++;
      if (char === "{") depth++;
      else if (char === "}" && --depth < 0) return null;
      at++;
      continue;
    }
    if (body[at + 1] === "\\") {
      if (depth === 0 && environments.length === 0) {
        const separator = /^\\\\\*?(?:[\t ]*\[[^[\]\r\n]*\])?/u.exec(body.slice(at))![0];
        addRow(at, separator);
        at += separator.length;
      } else at += 2;
      continue;
    }
    const environment = /^\\(begin|end)\s*\{([^{}]+)\}/u.exec(body.slice(at));
    if (environment) {
      if (environment[1] === "begin") environments.push(environment[2]!);
      else if (environments.pop() !== environment[2]) return null;
      at += environment[0].length;
      continue;
    }
    const command = /^\\([A-Za-z]+)/u.exec(body.slice(at));
    if (!command) {
      at += 2;
      continue;
    }
    const name = command[1]!;
    if (!["label", "tag", "notag", "nonumber", "qedhere"].includes(name)) {
      at += command[0].length;
      continue;
    }
    if (depth !== 0 || environments.length !== 0) return null;
    let end = at + command[0].length;
    if (name === "label" || name === "tag") {
      if (name === "tag" && body[end] === "*") end++;
      while (/\s/u.test(body[end] ?? "") && end < body.length) end++;
      const argument = argumentEnd(body, end);
      if (argument === null) return null;
      end = argument;
    }
    commands.push({ from: at - start, to: end - start });
    at = end;
  }
  if (depth !== 0 || environments.length !== 0) return null;
  addRow(body.length, "");
  return rows;
}

export function projectMathNumbering(body: string): {
  tex: string;
  commands: string[][];
} | null {
  const rows = mathRows(body);
  if (!rows) return null;
  return {
    tex: rows.map((row) => row.visible.trim()).join(" \\\\\n"),
    commands: rows.map((row) =>
      row.commands.map((command) => row.source.slice(command.from, command.to)),
    ),
  };
}

/** MathLive pads a one-cell prose row to the width of the alignment.
 * Drop only empty cells after the exact same prose in both field readings. */
export function unpadMathProse(authored: string, baseline: string, next: string) {
  const rows = mathRows(authored);
  const before = mathRows(baseline);
  const after = mathRows(next);
  if (!rows || !before || !after || rows.length !== before.length || rows.length !== after.length)
    return null;
  let changed = false;
  for (const [i, row] of rows.entries()) {
    const text = row.source.trim();
    if (!text.startsWith("\\text{") || argumentEnd(text, 5) !== text.length) continue;
    const old = before[i]!.source.trim();
    if (
      old !== after[i]!.source.trim() ||
      !old.startsWith(text) ||
      !/^(?:\s*&)+$/u.test(old.slice(text.length))
    )
      continue;
    before[i]!.source = after[i]!.source = text;
    changed = true;
  }
  const join = (list: MathRow[]) => list.map((row) => row.source + row.separator).join("");
  return changed ? { baseline: join(before), next: join(after) } : null;
}

/** Keep the parent label and all surrounding whitespace outside the editable alignment. */
export function subequationAlignment(source: string) {
  const head = /^\\begin\{subequations\}\s*(?:\\label\{([^{}\\%\s]+)\}\s*)?/u.exec(source);
  const tail = "\\end{subequations}";
  if (!head || !source.endsWith(tail)) return null;
  const inner = source.slice(head[0].length, -tail.length).trimEnd();
  if (!/^\\begin\{(?:align|flalign|gather)\*?\}/u.test(inner) && !fixedMathGrid(inner)) return null;
  return { inner, from: head[0].length, label: head[1] ?? null };
}

/** The column count is part of the wrapper, never the first cell. */
export function fixedMathGrid(source: string) {
  const opening = /^\\begin\{(alignat|eqnarray)\*?\}/u.exec(source);
  if (!opening) return null;
  if (opening[1] === "eqnarray") return { head: opening[0], columns: 3 };
  const count = /^\s*(?:\{\s*([1-9]\d?)\s*\}|([1-9])(?!\d))/u.exec(source.slice(opening[0].length));
  return count && { head: opening[0] + count[0], columns: 2 * Number(count[1] ?? count[2]) };
}

/** Reveal an authored equation row using the same boundaries as numbering edits. */
export function mathRowSourceRange(
  source: string,
  row: number,
  rowCount: number,
  environment: string,
  cell?: { column: number; columns: number },
): { from: number; to: number } | null {
  let from = source.length - source.trimStart().length;
  let to = source.trimEnd().length;
  for (let depth = 0; depth < 8; depth++) {
    const raw = source.slice(from, to);
    const group = subequationAlignment(raw);
    if (group) {
      from += group.from;
      to = from + group.inner.length;
      continue;
    }
    const named = /^\\begin\{([A-Za-z]+\*?)\}/u.exec(raw);
    const opening =
      named && (/^(?:aligned|gathered|split)$/u.test(named[1]!) || latexDisplayMathKind(named[1]))
        ? named
        : null;
    const head =
      opening?.[0] ?? (raw.startsWith("\\[") ? "\\[" : raw.startsWith("$$") ? "$$" : null);
    const tail = opening ? `\\end{${opening[1]}}` : head === "\\[" ? "\\]" : "$$";
    if (!head || !raw.endsWith(tail)) return null;
    const grid = fixedMathGrid(raw);
    if (opening && isFixedMathGrid(opening[1]!) && !grid) return null;
    from += grid?.head.length ?? head.length;
    to -= tail.length;
    const displayed = latexDisplayMathKind(opening?.[1])?.field?.name ?? opening?.[1];
    if (displayed === environment) {
      const rows = mathRows(source.slice(from, to));
      if (!rows || rows.length !== rowCount || !rows[row]) return null;
      const start =
        from +
        rows
          .slice(0, row)
          .reduce((at, entry) => at + entry.source.length + entry.separator.length, 0);
      const selected = rows[row]!;
      const entry = selected.source;
      if (cell) {
        const prefix = "\\begin{aligned}";
        const grid = matrixAt(prefix + selected.visible + "\\end{aligned}", prefix.length);
        const cells = grid?.rows[0];
        const owned = cells?.[cell.column];
        if (!owned || cells?.length !== cell.columns) return null;
        const value = selected.visible.slice(owned.from - prefix.length, owned.to - prefix.length);
        const lo = owned.from - prefix.length + value.length - value.trimStart().length;
        const hi = owned.to - prefix.length - (value.length - value.trimEnd().length);
        const first = selected.positions[lo];
        const last = selected.positions[hi - 1];
        return first !== undefined && last !== undefined
          ? { from: start + first, to: start + last + 1 }
          : null;
      }
      return {
        from: start + entry.length - entry.trimStart().length,
        to: start + entry.trimEnd().length,
      };
    }
    const body = source.slice(from, to);
    from += body.length - body.trimStart().length;
    to = from + body.trim().length;
  }
  return null;
}

function patchRow(row: MathRow, value: string): string | null {
  const before = row.visible.trim();
  const after = value.trim();
  if (before === after) return row.source;
  const offset = row.visible.length - row.visible.trimStart().length;
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  const from =
    prefix < before.length
      ? row.positions[offset + prefix]!
      : before.length
        ? row.positions[offset + before.length - 1]! + 1
        : (row.commands[0]?.from ?? offset);
  const to =
    before.length - suffix > prefix
      ? row.positions[offset + before.length - suffix - 1]! + 1
      : from;
  if (row.commands.some((command) => command.from < to && command.to > from)) return null;
  return (
    row.source.slice(0, from) + after.slice(prefix, after.length - suffix) + row.source.slice(to)
  );
}

/** Preserve equation commands and row separators while patching only changed math. */
export function patchNumberedMathSource(source: string, tex: string): string | null {
  const group = subequationAlignment(source);
  if (group) {
    const changed = patchNumberedMathSource(group.inner, tex);
    return changed === null
      ? null
      : source.slice(0, group.from) + changed + source.slice(group.from + group.inner.length);
  }
  const environment = /^\\begin\{([^}]+)\}/u.exec(source);
  const grid = fixedMathGrid(source);
  if (environment && isFixedMathGrid(environment[1]!) && !grid) return null;
  const head =
    grid?.head ??
    environment?.[0] ??
    (source.startsWith("\\[") ? "\\[" : source.startsWith("$$") ? "$$" : null);
  const tail = environment ? `\\end{${environment[1]}}` : head === "\\[" ? "\\]" : "$$";
  if (!head || !source.endsWith(tail)) return null;
  const rows = mathRows(source.slice(head.length, -tail.length));
  const next = mathRows(tex);
  if (!rows || !next || rows.length !== next.length || next.some((row) => row.commands.length > 0))
    return null;
  if (grid && rows.some((row, i) => row.columns > grid.columns || row.columns !== next[i]!.columns))
    return null;
  const changed = rows.map((row, index) => patchRow(row, next[index]!.visible));
  if (changed.some((row) => row === null)) return null;
  return head + changed.map((row, index) => row + rows[index]!.separator).join("") + tail;
}

function singleEquation(source: string) {
  const environment = /^\\begin\{(equation\*?)\}/u.exec(source);
  const head =
    environment?.[0] ?? (source.startsWith("\\[") ? "\\[" : source.startsWith("$$") ? "$$" : null);
  const tail = environment ? `\\end{${environment[1]}}` : head === "\\[" ? "\\]" : "$$";
  if (!head || !source.endsWith(tail)) return null;
  const rows = mathRows(source.slice(head.length, -tail.length));
  if (rows?.length !== 1) return null;
  const row = rows[0]!;
  const labels = row.commands.filter((command) =>
    /^\\label\b/u.test(row.source.slice(command.from, command.to)),
  );
  if (labels.length > 1) return null;
  return { head, tail, row, label: labels[0] };
}

/** A null result means this equation needs its original per-row/source controls. */
export function singleMathReferenceLabel(source: string): string | null {
  const equation = singleEquation(source);
  if (!equation) return null;
  if (!equation.label) return "";
  return (
    /^\\label\s*\{([^{}\\%\s]+)\}$/u.exec(
      equation.row.source.slice(equation.label.from, equation.label.to),
    )?.[1] ?? null
  );
}

/** Toggle a single equation's wrapper while retaining its body and outer label. */
export function withMathNumbering(source: string, numbered: boolean): string | null {
  const equation = singleEquation(source);
  if (!equation || equation.row.commands.some((command) => command !== equation.label)) return null;
  const currentlyNumbered = equation.head === "\\begin{equation}";
  if (currentlyNumbered === numbered) return source;
  const head = numbered ? "\\begin{equation}" : "\\[";
  const tail = numbered ? "\\end{equation}" : "\\]";
  return head + source.slice(equation.head.length, -equation.tail.length) + tail;
}

/** Change just the single outer label, preserving tags, spacing, and the math. */
export function withMathReferenceLabel(source: string, label: string): string | null {
  const equation = singleEquation(source);
  if (
    !equation ||
    singleMathReferenceLabel(source) === null ||
    (label && !/^[^{}\\%\s]+$/u.test(label))
  )
    return null;
  const body = equation.row.source;
  const command = label ? `\\label{${label}}` : "";
  const patch = (from: number, to: number, value: string) =>
    equation.head + body.slice(0, from) + value + body.slice(to) + equation.tail;
  if (!equation.label) {
    if (!command) return source;
    // After the math, or on a line of its own above an end that has one: no blank line.
    const end = /(\r?\n)([\t ]*)$/u.exec(body);
    return patch(body.length, body.length, end ? command + end[1] + end[2] : command);
  }
  const { from, to } = equation.label;
  if (command) return patch(from, to, command);
  // A label alone on its line takes the line with it.
  const before = /(?<=\n)[\t ]*$/u.exec(body.slice(0, from));
  const after = /^[\t ]*\r?\n/u.exec(body.slice(to));
  if (before && after) return patch(before.index, to + after[0].length, "");
  return patch(from, to, joinsCommand(body.slice(0, from), body.slice(to)) ? " " : "");
}

/** MathLive pads a one-cell prose row to the width of the alignment.
 * Drop only empty cells after the exact same prose in both field readings. */
export function unpadMathProse(authored: string, baseline: string, next: string) {
  const rows = mathRows(authored);
  const before = mathRows(baseline);
  const after = mathRows(next);
  if (!rows || !before || !after || rows.length !== before.length || rows.length !== after.length)
    return null;
  let changed = false;
  for (const [i, row] of rows.entries()) {
    const text = row.source.trim();
    if (!text.startsWith("\\text{") || argumentEnd(text, 5) !== text.length) continue;
    const old = before[i]!.source.trim();
    if (
      old !== after[i]!.source.trim() ||
      !old.startsWith(text) ||
      !/^(?:\s*&)+$/u.test(old.slice(text.length))
    )
      continue;
    before[i]!.source = after[i]!.source = text;
    changed = true;
  }
  const join = (list: MathRow[]) => list.map((row) => row.source + row.separator).join("");
  return changed ? { baseline: join(before), next: join(after) } : null;
}
