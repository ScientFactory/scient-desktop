import { type InkCommand, type InkDocument, type InkPoint } from "../display";
import { statementStyle } from "./inkProse";
import { canInsertLabelKey } from "../latexLabelKeys";
import { type Entry } from "./inkProjection";
import { plain, editTarget, type EditContext, type EditTarget } from "./inkEditContext";

// The title holds only its own text. A new block asked for there goes to the start of the body.
const insertsBlock = (cmd: InkCommand) =>
  /^insert(?:Table|Block|Statement|Bibliography|Figure)$/u.test(cmd.kind) ||
  ("display" in cmd && !!cmd.display);

/** The first place in the body that takes a caret, past the title. */
export function bodyPoint({ blocks, context }: EditContext): InkPoint | null {
  const after = context.title?.bodyAfter;
  const boundary = blocks.findIndex(({ block }) => block.id === after);
  if (boundary < 0) return null;
  const body = blocks.findIndex(
    ({ title, view }, j) => j > boundary && !title && view.fields.length,
  );
  return body < 0 ? null : { block: body, field: 0, caret: 0 };
}

export function createCommand(edit: EditContext, transform: NonNullable<InkDocument["transform"]>) {
  const { blocks, compile, compileFresh, insertBlocksAt, commit } = edit;
  function command(version: number, p: InkPoint, end: number, cmd: InkCommand) {
    if (version !== edit.revision) return false;

    if (blocks[p.block]?.title && insertsBlock(cmd)) {
      const body = bodyPoint(edit);
      if (!body) return false;
      p = body;
      end = 0;
    }
    const targetEdit = editTarget(blocks, p, end);
    if (!targetEdit) return false;
    // A matched handler may refuse an edit. Only undefined continues dispatch.
    return (
      insertStructure(targetEdit, cmd) ??
      insertInline(targetEdit, cmd) ??
      editObject(targetEdit, cmd) ??
      setFont(targetEdit, cmd) ??
      insertMath(targetEdit, cmd) ??
      false
    );
  }

  function insertStructure(targetEdit: EditTarget, cmd: InkCommand): boolean | undefined {
    const { i, current, p, end, before } = targetEdit;
    const eol = edit.lineEnd(i);
    if (cmd.kind === "insertTable") {
      const rows = Math.max(1, Math.min(20, Math.floor(cmd.rows)));
      const cols = Math.max(1, Math.min(10, Math.floor(cmd.columns)));
      const spec = "l".repeat(cols);
      const line = Array.from({ length: cols }, () => "").join(" & ") + " \\\\";
      const body = Array.from({ length: rows }, () => line).join(eol);
      const source = `\\begin{tabular}{${spec}}${eol}${body}${eol}\\end{tabular}`;
      const block = compileFresh(source, current.gap, "table");
      if (!block || !block.view.fields.length) return false;
      return insertBlocksAt(i, p, [block], 0, 0);
    }
    if (cmd.kind === "insertBlock" || cmd.kind === "insertStatement") {
      if (cmd.kind === "insertBlock" && cmd.block === "pageBreak")
        return transform(edit.revision, p, end, "pageBreak");
      if (cmd.kind === "insertBlock" && cmd.block === "part") {
        const block = compileFresh("\\part{Part}", current.gap, "part");
        return !!block && insertBlocksAt(i, p, [block], 0, 0);
      }
      if (cmd.kind === "insertBlock" && cmd.block === "contents") {
        const block = compileFresh("\\tableofcontents", current.gap, "toc");
        if (!block) return false;
        const replaceEmpty = plain(current) && !current.source.trim();
        const kept: Entry = { ...current, gap: eol + eol };
        const items = replaceEmpty
          ? [{ ...block, gap: current.gap }]
          : [kept, { ...block, gap: current.gap }];
        return commit({
          at: i,
          before,
          after: {
            items,
            point: replaceEmpty ? { block: Math.max(0, i - 1), field: 0, caret: 0 } : { ...p },
          },
        });
      }
      const env =
        cmd.kind === "insertStatement"
          ? cmd.environment
          : cmd.block === "code"
            ? "lstlisting"
            : cmd.block;
      const statement = statementStyle(env, edit.context.setup);
      if (
        cmd.kind === "insertStatement" &&
        (!statement ||
          !/^[A-Za-z][A-Za-z0-9*:-]*$/u.test(env) ||
          edit.context.setup?.declarations.environments.get(env)?.kind !== "theorem")
      )
        return false;
      const wrap = !!statement && p.caret !== end;
      if (wrap && !plain(current)) return false;
      const body = statement ? current.source.slice(p.caret, end) : " ";
      const source = `\\begin{${env}}${eol}${body}${eol}\\end{${env}}`;
      const block = compileFresh(source, current.gap, env);
      if (!block || !block.view.fields.length) return false;
      if (wrap) {
        // Plain prose has identical display and source offsets. Do not split
        // rich text, hidden commands or a nested environment on a selection.
        if (block.view.fields[0]?.text !== body) return false;
        const items: Entry[] = [];
        const gap = eol + eol;
        if (p.caret) {
          const left = compile(current, current.source.slice(0, p.caret), true, gap);
          if (!left) return false;
          items.push(left);
        }
        const point = { block: i + items.length, field: 0, caret: body.length };
        const tail = current.source.slice(end);
        items.push(tail ? { ...block, gap } : block);
        if (tail) {
          const right = compileFresh(tail, current.gap, "after-statement");
          if (!right || right.source !== tail) return false;
          items.push(right);
        }
        return commit({ at: i, before, after: { items, point } });
      }
      return insertBlocksAt(i, p, [block], 0, 0);
    }
    if (cmd.kind === "insertBibliography") {
      const inserted: Entry[] = [];
      if (cmd.mode === "biblatex") {
        const block = compileFresh("\\printbibliography", current.gap, "bib");
        if (!block) return false;
        inserted.push(block);
      } else if (cmd.mode === "manual") {
        const block = compileFresh(
          `\\begin{thebibliography}{99}${eol}\\bibitem{reference1} ${eol}\\end{thebibliography}`,
          current.gap,
          "bib",
        );
        if (!block) return false;
        inserted.push(block);
      } else {
        if (!cmd.styled) {
          const styleBlock = compileFresh(
            `\\bibliographystyle{${cmd.style || "plain"}}`,
            eol,
            "bibstyle",
          );
          if (!styleBlock) return false;
          inserted.push(styleBlock);
        }
        const bibBlock = compileFresh(
          `\\bibliography{${cmd.fileKey || "references"}}`,
          current.gap,
          "bib",
        );
        if (!bibBlock) return false;
        inserted.push(bibBlock);
      }
      if (inserted[0]!.view.fields.length) return insertBlocksAt(i, p, inserted, 0, 0);
      const replaceEmpty = plain(current) && !current.source.trim();
      const kept: Entry = { ...current, gap: eol + eol };
      const items = replaceEmpty ? inserted : [kept, ...inserted];
      return commit({
        at: i,
        before,
        after: {
          items,
          point: replaceEmpty ? { block: Math.max(0, i - 1), field: 0, caret: 0 } : { ...p },
        },
      });
    }
    return undefined;
  }

  function insertInline(targetEdit: EditTarget, cmd: InkCommand): boolean | undefined {
    const { i, k, current, field, p, end, before } = targetEdit;
    if (cmd.kind === "insertLink") {
      if (field.math || !cmd.url || /[{}%\\\r\n]/u.test(cmd.url)) return false;
      const from = current.ranges[k]! + p.caret;
      const label = (cmd.label || cmd.url).replace(/[{}%\\\r\n]/gu, "");
      const insert = label === cmd.url ? `\\url{${cmd.url}}` : `\\href{${cmd.url}}{${label}}`;
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const focus = from + (label === cmd.url ? "\\url{".length : `\\href{${cmd.url}}{`.length);
      const target = Math.max(0, next.ranges.indexOf(focus));
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: label.length } },
      });
    }
    if (cmd.kind === "insertFootnote") {
      if (field.math || /[{}%\\\r\n]/u.test(cmd.text)) return false;
      const from = current.ranges[k]! + p.caret;
      const body = cmd.text || field.text.slice(p.caret, end);
      const insert = `\\footnote{${body}}`;
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const focus = from + "\\footnote{".length;
      const target = Math.max(0, next.ranges.indexOf(focus));
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: body.length } },
      });
    }
    if (cmd.kind === "insertReference" || cmd.kind === "insertCitation") {
      if (field.math || !cmd.key) return false;
      if (
        cmd.kind === "insertReference"
          ? !canInsertLabelKey(cmd.key, edit.context.labels.has(cmd.key))
          : /[{}%\\\r\n]/u.test(cmd.key)
      )
        return false;
      const commandName = cmd.kind === "insertReference" ? cmd.command : "cite";
      const from = current.ranges[k]! + end;
      const insert = `\\${commandName}{${cmd.key}}`;
      const value = current.source.slice(0, from) + insert + current.source.slice(from);
      const next = compile(current, value);
      if (!next) return false;
      const target = next.ranges.indexOf(from + insert.length);
      if (target < 0) return false;
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: 0 } },
      });
    }
    return undefined;
  }

  function editObject(targetEdit: EditTarget, cmd: InkCommand): boolean | undefined {
    const { i, k, current, p, before } = targetEdit;
    const eol = edit.lineEnd(i);
    if (cmd.kind === "insertFigure") {
      if (!cmd.path || /[{}%\\\r\n]/u.test(cmd.path)) return false;
      const width = cmd.width ? `[width=${cmd.width}]` : "";
      const cap = (cmd.caption || "Figure").replace(/[{}%\\\r\n]/gu, "");
      const source = `\\begin{figure}[htbp]${eol}\\centering${eol}\\includegraphics${width}{${cmd.path}}${eol}\\caption{${cap}}${eol}\\end{figure}`;
      const block = compileFresh(source, current.gap, "fig");
      if (!block || !block.view.fields.length) return false;
      return insertBlocksAt(i, p, [block], 0, 0);
    }
    if (cmd.kind === "setFigureWidth") {
      if (!current.view.figure) return false;
      const pct = Math.max(20, Math.min(100, Math.round(cmd.widthPercent)));
      const factor = (pct / 100).toFixed(2).replace(/\.?0+$/u, "");
      const widthSpec = `${factor}\\linewidth`;
      let value: string;
      const optMatch = /(\\includegraphics\s*)\[([^\]]*)\]/u.exec(current.source);
      if (optMatch) {
        const opts = optMatch[2]!;
        const nextOpts = /\bwidth\s*=\s*[^,\]]+/u.test(opts)
          ? opts.replace(/\bwidth\s*=\s*[^,\]]+/u, `width=${widthSpec}`)
          : opts.trim()
            ? `${opts},width=${widthSpec}`
            : `width=${widthSpec}`;
        value =
          current.source.slice(0, optMatch.index) +
          `${optMatch[1]}[${nextOpts}]` +
          current.source.slice(optMatch.index + optMatch[0].length);
      } else {
        const incMatch = /\\includegraphics\b/u.exec(current.source);
        if (!incMatch) return false;
        const at = incMatch.index + incMatch[0].length;
        value = current.source.slice(0, at) + `[width=${widthSpec}]` + current.source.slice(at);
      }
      const next = compile(current, value);
      if (!next) return false;
      return commit({
        at: i,
        before,
        after: {
          items: [next],
          point: { block: i, field: Math.min(k, next.view.fields.length - 1), caret: 0 },
        },
      });
    }
    if (cmd.kind === "setListingStyle") {
      if (!current.view.listing) return false;
      const openMatch = /^(\\begin\{lstlisting\})(?:\[([^\]\r\n]*)\])?/u.exec(current.source);
      if (!openMatch) return false;
      const parts = (openMatch[2] ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const nextParts = parts.filter((part) => {
        if (cmd.framed !== undefined && /^frame\s*=/u.test(part)) return false;
        if (cmd.numbered !== undefined && /^numbers\s*=/u.test(part)) return false;
        return true;
      });
      if (cmd.framed) nextParts.push("frame=single");
      if (cmd.numbered) nextParts.push("numbers=left");
      const header = openMatch[1]! + (nextParts.length ? `[${nextParts.join(",")}]` : "");
      const value = header + current.source.slice(openMatch[0].length);
      const next = compile(current, value);
      if (!next) return false;
      return commit({
        at: i,
        before,
        after: {
          items: [next],
          point: { block: i, field: Math.min(k, next.view.fields.length - 1), caret: p.caret },
        },
      });
    }
    if (cmd.kind === "deleteBlock") {
      if (blocks.length <= 1) {
        const empty = compileFresh("\\par", current.gap, "del");
        if (!empty) return false;
        return commit({
          at: i,
          before,
          after: { items: [empty], point: { block: i, field: 0, caret: 0 } },
        });
      }
      const nextBlock = Math.min(i, blocks.length - 2);
      const target = blocks[i === blocks.length - 1 ? i - 1 : i + 1]!;
      return commit({
        at: i,
        before,
        after: {
          items: [],
          point: {
            block: nextBlock,
            field: 0,
            caret: Math.min(0, target.view.fields[0]?.text.length ?? 0),
          },
        },
      });
    }
    return undefined;
  }

  function setFont(targetEdit: EditTarget, cmd: InkCommand): boolean | undefined {
    const { i, k, current, field, p, end, before } = targetEdit;
    if (cmd.kind === "setFontSize") {
      if (field.math) return false;
      const from = current.ranges[k]! + p.caret;
      const selected = field.text.slice(p.caret, end);
      const prefix = `{\\${cmd.scale} `;
      const body = `${prefix}${selected}}`;
      const value =
        current.source.slice(0, from) + body + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const target = Math.max(0, next.ranges.indexOf(from + prefix.length));
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: selected.length } },
      });
    }
    if (cmd.kind === "setFontFamily") {
      if (field.math) return false;
      const from = current.ranges[k]! + p.caret;
      const selected = field.text.slice(p.caret, end);
      const macro = cmd.family === "sans" ? "textsf" : cmd.family === "mono" ? "texttt" : "textrm";
      const prefix = `\\${macro}{`;
      const body = `${prefix}${selected}}`;
      const value =
        current.source.slice(0, from) + body + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const target = Math.max(0, next.ranges.indexOf(from + prefix.length));
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: selected.length } },
      });
    }
    return undefined;
  }

  function insertMath(targetEdit: EditTarget, cmd: InkCommand): boolean | undefined {
    const { i, k, current, field, p, end, before } = targetEdit;
    const eol = edit.lineEnd(i);
    if (cmd.kind === "insertMatrix") {
      const rows = Math.max(1, Math.min(10, Math.floor(cmd.rows)));
      const cols = Math.max(1, Math.min(10, Math.floor(cmd.columns)));
      const rowText = Array.from({ length: cols }, () => "{}").join(" & ");
      const matrix = `\\begin{${cmd.environment}}${Array.from({ length: rows }, () => rowText).join(" \\\\ ")}\\end{${cmd.environment}}`;
      if (cmd.display && !field.math) {
        const block = compileFresh(`\\[${eol}${matrix}${eol}\\]`, current.gap, "matrix");
        if (!block || !block.view.fields.length) return false;
        return insertBlocksAt(i, p, [block], 0, 0);
      }
      const from = current.ranges[k]! + p.caret;
      const insert = field.math ? matrix : "$" + matrix + "$";
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const focus = from + (field.math ? 0 : 1) + `\\begin{${cmd.environment}}{`.length;
      const target = Math.max(0, next.ranges.indexOf(focus));
      return commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: 0 } },
      });
    }
    if (cmd.kind === "insertBrackets") {
      const delimiters: Readonly<Record<string, [string, string]>> = {
        round: ["(", ")"],
        square: ["[", "]"],
        brace: ["\\{", "\\}"],
        bar: ["|", "|"],
        "double-bar": ["\\|", "\\|"],
        floor: ["\\lfloor ", "\\rfloor "],
        ceiling: ["\\lceil ", "\\rceil "],
        angle: ["\\langle ", "\\rangle "],
        none: [".", "."],
      };
      const left = delimiters[cmd.left]?.[0] ?? "(";
      const right = delimiters[cmd.right]?.[1] ?? ")";
      const prefix = cmd.size === "auto" ? "\\left" : "";
      const suffix = cmd.size === "auto" ? "\\right" : "";
      const selected = field.text.slice(p.caret, end);
      const body = `${prefix}${left}{${selected}}${suffix}${right}`;
      const from = current.ranges[k]! + p.caret;
      const insert = field.math ? body : "$" + body + "$";
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const focus = from + (field.math ? 0 : 1) + `${prefix}${left}{`.length;
      const target = next.ranges.indexOf(focus);
      return (
        target >= 0 &&
        commit({
          at: i,
          before,
          after: { items: [next], point: { block: i, field: target, caret: selected.length } },
        })
      );
    }
    if (cmd.kind === "insertMath") {
      const selected = field.text.slice(p.caret, end);
      const notation = cmd.notation.trim();
      if (!notation || notation.length > 2000) return false;
      const hasSlot = notation.includes("#0");
      const expanded = (hasSlot ? notation.replace("#0", selected) : notation).replaceAll("#?", "");
      if (!expanded && !field.math && !cmd.display)
        return transform(edit.revision, p, end, "inlineMath");
      if (cmd.display && !field.math) {
        const block = compileFresh(`\\[${eol}${expanded}${eol}\\]`, current.gap, "math");
        if (!block || !block.view.fields.length) return false;
        return insertBlocksAt(i, p, [block], 0, 0);
      }
      const from = current.ranges[k]! + p.caret;
      const insert = field.math ? expanded : "$" + expanded + "$";
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      const next = compile(current, value);
      if (!next) return false;
      const slotOffset = hasSlot ? notation.indexOf("#0") : expanded.length;
      const expected = from + (field.math ? 0 : 1) + slotOffset;
      let target = next.ranges.indexOf(expected);
      let caret = hasSlot ? selected.length : 0;
      // A complete expression can contain many editable runs. Preserve
      // the insertion endpoint instead of jumping back to its first run.
      if (target < 0 && !hasSlot && !notation.includes("#?")) {
        target = next.ranges.findIndex((offset, j) => {
          const run = next.view.fields[j]!;
          return run.math && offset < expected && expected <= offset + run.text.length;
        });
        if (target >= 0) caret = expected - next.ranges[target]!;
      }
      if (target < 0) {
        target = next.ranges.findIndex(
          (offset, j) =>
            offset >= from && offset <= from + insert.length && next.view.fields[j]!.math,
        );
        if (target < 0) target = next.ranges.findIndex((offset) => offset >= from + insert.length);
        caret = target >= 0 ? next.view.fields[target]!.text.length : 0;
      }
      if (target < 0) target = Math.min(k, next.view.fields.length - 1);
      const destination = next.view.fields[target];
      if (
        field.cell &&
        (destination?.cell?.row !== field.cell.row || destination.cell.column !== field.cell.column)
      )
        return false;
      return (
        target >= 0 &&
        commit({
          at: i,
          before,
          after: { items: [next], point: { block: i, field: target, caret } },
        })
      );
    }
    return undefined;
  }

  return command;
}
