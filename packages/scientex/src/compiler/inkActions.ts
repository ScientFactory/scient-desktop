import { listActions, editList } from "./inkListEditing";
import { insertMathStructure } from "./inkMathInput";
import { latexHeadingSource } from "../latexHeadingSource";
import { editLatexTable, latexTableStructureEditable } from "../latexTableAuthoring";
import { type InkAction, type InkPoint, type InkStyle } from "../display";
import { type Entry } from "./inkProjection";
import {
  canSplitRawProse,
  plain,
  editTarget,
  type EditContext,
  type EditTarget,
} from "./inkEditContext";

const styleCommandMap: Readonly<Record<InkStyle, string>> = {
  bold: "textbf",
  italic: "textit",
  underline: "underline",
  code: "texttt",
  strike: "sout",
};
function unwrapStyleAt(
  source: string,
  fieldFrom: number,
  fieldLen: number,
  only?: InkStyle,
): { value: string; focus: number } | null {
  if (fieldFrom < 6 || source[fieldFrom - 1] !== "{" || source[fieldFrom + fieldLen] !== "}")
    return null;
  const names = only
    ? only === "italic"
      ? ["textit", "emph"]
      : [styleCommandMap[only]]
    : ["textbf", "textit", "emph", "underline", "texttt", "sout", "textsf", "textrm"];
  for (const cmd of names) {
    const prefix = "\\" + cmd + "{";
    const open = fieldFrom - prefix.length;
    const close = fieldFrom + fieldLen;
    if (open >= 0 && source.slice(open, fieldFrom) === prefix && source[close] === "}") {
      const inner = source.slice(fieldFrom, close);
      return {
        value: source.slice(0, open) + inner + source.slice(close + 1),
        focus: open,
      };
    }
  }
  return null;
}

function rawProse(entry: Entry) {
  return entry.block.node.type === "latexRawBlock" && entry.view.richParagraph;
}

function canJoinParagraphs(left: Entry | undefined, right: Entry | undefined) {
  if (!left || !right || !/^[ \r\n\t]*\n[ \t]*\r?\n[ \t]*$/u.test(left.gap)) return false;
  const last = left.view.fields.at(-1);
  const first = right.view.fields[0];
  if (!last || !first || last.math || first.math) return false;
  if (left.view.paragraph && right.view.paragraph) return true;
  // The paragraph may contain objects away from the join. Only
  // remove a gap between two literal runs at the exact source edges.
  return (
    (left.block.node.type === "paragraph" || rawProse(left)) &&
    (right.block.node.type === "paragraph" || rawProse(right)) &&
    !left.view.generatedInvocation &&
    !right.view.generatedInvocation &&
    last.text.length > 0 &&
    first.text.length > 0 &&
    left.ranges.at(-1)! + last.text.length === left.source.length &&
    right.ranges[0] === 0
  );
}

export function createActions(edit: EditContext) {
  const { blocks, eol, compile, compileFresh, insertBlocksAt, commit } = edit;
  function actions(p: InkPoint): InkAction[] {
    const item = blocks[p.block];
    const f = item?.view.fields[p.field];
    if (!item || !f || !Number.isInteger(p.caret) || p.caret < 0 || p.caret > f.text.length)
      return [];
    if (item.view.listing || item.title) return [];
    const a: InkAction[] = ["fraction", "root", "power", "subscript"];
    if (!f.math && !item.view.table) {
      a.push("bold", "italic", "underline", "code", "strike");
      if (f.styles?.length || unwrapStyleAt(item.source, item.ranges[p.field]!, f.text.length))
        a.push("clearFormatting");
    }
    const isPara = item.block.node.type === "paragraph";
    if (isPara && !f.math) {
      a.push("inlineMath", "displayMath", "aligned", "cases", "pageBreak");
    } else if (
      !f.math &&
      (item.view.statement ||
        item.view.list ||
        item.view.heading ||
        item.view.callout ||
        item.view.alignment)
    ) {
      a.push("inlineMath");
    } else if (f.math && !item.view.table) {
      a.push("aligned", "cases");
    }
    if (isPara && !item.source.includes("\n")) {
      a.push(
        "heading1",
        "heading2",
        "heading3",
        "heading1Unnumbered",
        "heading2Unnumbered",
        "heading3Unnumbered",
        "bulletList",
        "orderedList",
        "quote",
        "quotation",
        "verse",
        "flushleft",
        "flushright",
        "center",
      );
    }
    if (item.view.callout || item.view.alignment) {
      a.push("paragraph", "quote", "quotation", "verse", "flushleft", "flushright", "center");
    }
    if (item.view.heading) {
      const h = latexHeadingSource(item.source);
      if (h && !h.label) a.push("paragraph");
      if (h && !f.math && item.ranges[p.field]! + p.caret === h.title.to) a.push("split");
      a.push(
        "heading1",
        "heading2",
        "heading3",
        "heading1Unnumbered",
        "heading2Unnumbered",
        "heading3Unnumbered",
        "toggleHeadingNumbered",
      );
    }
    if (
      item.view.list &&
      !item.block.node.attrs?.latexListOptions &&
      item.block.node.type !== "latexRichPreview"
    ) {
      a.push("paragraph", "bulletList", "orderedList");
    }
    if ((item.view.list || item.view.slide) && !item.view.examList) listActions(item, p, a);
    // Escaped punctuation uses the rich text reader, but a literal cannot
    // straddle a split inside an editable run. Keep other rich syntax intact.
    if (
      isPara &&
      !item.view.paragraph &&
      !f.math &&
      (item.ranges[p.field]! + p.caret === item.source.length ||
        /^(?:[^\\{}$%&#_\r\n]|\\[%&_#$])*$/u.test(item.source))
    ) {
      a.push("split");
    }
    if ((item.view.paragraph && !f.math) || canSplitRawProse(item, p)) a.push("split");
    if ((isPara || rawProse(item)) && !f.math) {
      if (
        item.ranges[p.field] === 0 &&
        p.caret === 0 &&
        canJoinParagraphs(blocks[p.block - 1], item)
      )
        a.push("joinPrevious");
      if (
        item.ranges[p.field]! + p.caret === item.source.length &&
        canJoinParagraphs(item, blocks[p.block + 1])
      )
        a.push("joinNext");
    }
    const cell = item.owners[p.field];
    if (cell && item.view.table) {
      if (!f.math && item.block.node.attrs?.sourceMeta?.columnKinds?.[cell.column] !== "S")
        a.push("inlineMath");
      const { row, column } = cell;
      const rows = item.view.table.cells;
      a.push("deleteTable");
      if (latexTableStructureEditable(item.source, edit.doc.setup?.tableColumnTypes)) {
        a.push(
          "addRow",
          "insertRowAbove",
          "addColumn",
          "insertColumnLeft",
          "alignLeft",
          "alignCenter",
          "alignRight",
        );
        if (rows.length > 1 && !rows[row]!.some((c) => c.locked)) a.push("deleteRow");
        if (
          rows[row]!.length > 1 &&
          !rows.some((line) => line.some((c) => c.column === column && c.locked))
        )
          a.push("deleteColumn");
      }
      const own = rows[row]?.find((c) => c.column === column);
      if (own && (own.colSpan > 1 || own.rowSpan > 1)) a.push("unmerge");
      else if (
        rows[row]?.some(
          (c) => c.column === column + 1 && !c.locked && c.colSpan === 1 && c.rowSpan === 1,
        )
      )
        a.push("mergeRight");
    }
    return a;
  }
  function transform(version: number, p: InkPoint, end: number, action: InkAction) {
    if (version !== edit.revision || !actions(p).includes(action)) return false;

    const targetEdit = editTarget(blocks, p, end);
    if (!targetEdit) return false;
    // A matched handler may refuse an edit. Only undefined continues dispatch.
    return (
      changeStructure(targetEdit, action) ??
      changeHeading(targetEdit, action) ??
      changeContainer(targetEdit, action) ??
      changeInline(targetEdit, action) ??
      changeTable(targetEdit, action) ??
      false
    );
  }

  function changeStructure(targetEdit: EditTarget, action: InkAction): boolean | undefined {
    const { i, k, current, field, p, end, before } = targetEdit;
    const text = field.text;
    if (
      (current.view.list || current.view.slide) &&
      (action === "split" || action === "joinPrevious" || action === "joinNext")
    ) {
      return editList(edit, targetEdit, action);
    }
    if (action === "split") {
      if (canSplitRawProse(current, p)) return p.caret === end && edit.splitRawProse(p);
      if (current.view.heading) {
        // Keep the complete authored heading (including any short title,
        // star and label) and give its successor a separate paragraph id.
        const paragraph = compileFresh("", current.gap, "paragraph");
        return !!paragraph && insertBlocksAt(i, p, [paragraph], 0);
      }
      const pos = current.ranges[k]!;
      const a = current.source.slice(0, pos + p.caret),
        b = current.source.slice(pos + end);
      const start = edit.start(i);
      const project = edit.owner.read?.();
      const owner = project?.map({
        snapshotId: edit.snapshot.id,
        assembled: { from: start, to: start + current.source.length },
      })?.physical;
      // The host only converts CRLF to LF when the destination requires it.
      const gap = eol + eol;
      const separator = owner?.normalizeInsertion?.(gap) ?? gap;
      const left = compile(current, a, !a.trim() || plain(current), separator);
      const right = compile(current, b, !b.trim() || plain(current));
      if (!right?.view.fields.length) return false;
      return (
        !!left &&
        !!right &&
        commit({
          at: i,
          before,
          after: { items: [left, right], point: { block: i + 1, field: 0, caret: 0 } },
        })
      );
    }
    if (action === "joinPrevious" || action === "joinNext") {
      if (end !== p.caret) return false;
      const at = action === "joinPrevious" ? i - 1 : i;
      const left = blocks[at]!,
        right = blocks[at + 1]!;
      if (rawProse(left) || rawProse(right) || left.hasOpaqueChip || right.hasOpaqueChip)
        return edit.joinRawProse(at);
      const next = compile(
        left,
        left.source + right.source,
        plain(left) && plain(right),
        right.gap,
      );
      const fieldIndex = left.view.fields.length - 1;
      const caret = left.view.fields[fieldIndex]!.text.length;
      const joined = next?.view.fields[fieldIndex];
      if (!next || !joined || next.ranges[fieldIndex] !== left.ranges[fieldIndex]) return false;
      if (
        (!left.view.paragraph || !right.view.paragraph) &&
        (joined.math ||
          joined.text !== left.view.fields[fieldIndex]!.text + right.view.fields[0]!.text)
      )
        return false;
      return commit({
        at,
        before: { point: { ...p }, items: [left, right] },
        after: { items: [next], point: { block: at, field: fieldIndex, caret } },
      });
    }
    if (action === "deleteTable") {
      if (blocks.length === 1) {
        const empty = compileFresh("", current.gap, "para");
        return (
          !!empty &&
          commit({
            at: i,
            before,
            after: { items: [empty], point: { block: 0, field: 0, caret: 0 } },
          })
        );
      }
      if (i > 0) {
        const prev = blocks[i - 1]!;
        const kept: Entry = { ...prev, gap: current.gap };
        const targetField = Math.max(0, kept.view.fields.length - 1);
        return commit({
          at: i - 1,
          before: { point: { ...p }, items: [prev, current] },
          after: {
            items: [kept],
            point: {
              block: i - 1,
              field: kept.view.fields.length ? targetField : 0,
              caret: 0,
            },
          },
        });
      }
      return commit({
        at: 0,
        before,
        after: {
          items: [],
          point: { block: 0, field: 0, caret: 0 },
        },
      });
    }
    if (action === "displayMath" || action === "aligned" || action === "cases") {
      const selected = text.slice(p.caret, end);
      const source =
        action === "displayMath"
          ? `\\[${eol}${selected || "{}"}${eol}\\]`
          : action === "aligned"
            ? `\\begin{align*}${eol}${selected || "{}"} &= {} \\\\${eol}{} &= {}${eol}\\end{align*}`
            : `\\[${eol}\\begin{cases}${selected || "{}"} & {} \\\\${eol}{} & {}\\end{cases}${eol}\\]`;
      const block = compileFresh(source, current.gap, action);
      if (!block || !block.view.fields.length) return false;
      return insertBlocksAt(i, p, [block], 0, 0);
    }
    if (action === "pageBreak") {
      const brk = compileFresh("\\newpage", eol + eol, "pagebreak");
      if (!brk) return false;
      const tail = compileFresh("", current.gap, "afterbreak");
      const items = tail && i === blocks.length - 1 ? [brk, tail] : [brk];
      const nextIndex = items.length > 1 ? 1 : 0;
      const existingNext = blocks[i + 1];
      if (items.length === 1 && existingNext?.view.fields.length) {
        const replaceEmpty = plain(current) && !current.source.trim();
        const focusBlock = replaceEmpty ? i + 1 : i + 2;
        const kept: Entry = { ...current, gap: eol + eol };
        return commit({
          at: i,
          before,
          after: {
            items: replaceEmpty
              ? [{ ...brk, gap: current.gap }]
              : [kept, { ...brk, gap: current.gap }],
            point: { block: Math.min(focusBlock, blocks.length), field: 0, caret: 0 },
          },
        });
      }
      return insertBlocksAt(i, p, items, nextIndex, 0);
    }
    return undefined;
  }

  function changeHeading(targetEdit: EditTarget, action: InkAction): boolean | undefined {
    const { i, current, p, before } = targetEdit;
    if (action === "paragraph") {
      if (current.view.callout || current.view.alignment) {
        const envMatch = /^\\begin\{([A-Za-z]+)\}\r?\n?([\s\S]*?)\r?\n?\\end\{\1\}$/u.exec(
          current.source,
        );
        if (!envMatch) return false;
        const inner = envMatch[2]!;
        const next = compile(current, inner, false, current.gap, true);
        if (!next?.view.fields.length) return false;
        return commit({
          at: i,
          before,
          after: { items: [next], point: { block: i, field: 0, caret: 0 } },
        });
      }
      if (current.view.heading) {
        const h = latexHeadingSource(current.source);
        if (!h || h.label) return false;
        const value = current.source.slice(h.title.from, h.title.to);
        const next = compile(current, value, false, current.gap, true);
        if (!next?.view.fields.length) return false;
        return commit({
          at: i,
          before,
          after: { items: [next], point: { block: i, field: 0, caret: 0 } },
        });
      }
      if (current.view.list) {
        const meta = current.block.node.attrs?.sourceMeta;
        if (!Array.isArray(meta?.items) || !meta.items.length) return false;
        const paras: Entry[] = [];
        for (const [idx, entry] of meta.items.entries()) {
          const body = current.source.slice(entry.bodyFrom, entry.bodyTo);
          const item = compileFresh(
            body,
            idx === meta.items.length - 1 ? current.gap : eol + eol,
            "p" + idx,
          );
          if (!item?.view.fields.length) return false;
          paras.push(item);
        }
        return commit({
          at: i,
          before,
          after: { items: paras, point: { block: i, field: 0, caret: 0 } },
        });
      }
      return false;
    }
    if (
      action === "heading1" ||
      action === "heading2" ||
      action === "heading3" ||
      action === "heading1Unnumbered" ||
      action === "heading2Unnumbered" ||
      action === "heading3Unnumbered" ||
      action === "toggleHeadingNumbered"
    ) {
      const cmdNames = ["section", "subsection", "subsubsection"] as const;
      let value: string;
      let titleOffset = 0;
      if (current.view.heading) {
        const h = latexHeadingSource(current.source);
        if (!h) return false;
        const cmd =
          action === "toggleHeadingNumbered"
            ? h.command
            : cmdNames[Number(action.slice(7, 8)) - 1]!;
        const star =
          action === "toggleHeadingNumbered" ? !h.starred : action.endsWith("Unnumbered");
        const prefix = "\\" + cmd + (star ? "*" : "") + "{";
        const rest = current.source.slice(h.title.from);
        value = prefix + rest;
        titleOffset = prefix.length;
      } else {
        if (action === "toggleHeadingNumbered") return false;
        const cmd = cmdNames[Number(action.slice(7, 8)) - 1]!;
        const star = action.endsWith("Unnumbered");
        const prefix = "\\" + cmd + (star ? "*" : "") + "{";
        value = prefix + current.source + "}";
        titleOffset = prefix.length;
      }
      const next = compile(current, value, false, current.gap, true);
      if (!next?.view.fields.length) return false;
      const target = Math.max(0, next.ranges.indexOf(titleOffset));
      return commit({
        at: i,
        before,
        after: {
          items: [next],
          point: {
            block: i,
            field: target,
            caret: Math.min(p.caret, next.view.fields[target]!.text.length),
          },
        },
      });
    }
    return undefined;
  }

  function changeContainer(targetEdit: EditTarget, action: InkAction): boolean | undefined {
    const { i, k, current, p, before } = targetEdit;
    if (
      action === "quote" ||
      action === "quotation" ||
      action === "verse" ||
      action === "flushleft" ||
      action === "flushright" ||
      action === "center"
    ) {
      const unwrapped =
        current.view.callout || current.view.alignment
          ? /^\\begin\{([A-Za-z]+)\}\r?\n?([\s\S]*?)\r?\n?\\end\{\1\}$/u.exec(current.source)?.[2]
          : current.source;
      if (unwrapped === undefined) return false;
      const value = `\\begin{${action}}${eol}${unwrapped}${eol}\\end{${action}}`;
      const next = compile(current, value, false, current.gap, true);
      if (!next?.view.fields.length) return false;
      return commit({
        at: i,
        before,
        after: {
          items: [next],
          point: {
            block: i,
            field: 0,
            caret: Math.min(p.caret, next.view.fields[0]!.text.length),
          },
        },
      });
    }
    if (action === "bulletList" || action === "orderedList") {
      const env = action === "orderedList" ? "enumerate" : "itemize";
      let value: string;
      if (current.view.list) {
        const currentEnv = current.view.list === "ordered" ? "enumerate" : "itemize";
        if (currentEnv === env) return true;
        value = current.source
          .replace("\\begin{" + currentEnv + "}", "\\begin{" + env + "}")
          .replace("\\end{" + currentEnv + "}", "\\end{" + env + "}");
      } else {
        value = `\\begin{${env}}${eol}\\item ${current.source}${eol}\\end{${env}}`;
      }
      const next = compile(current, value, false, current.gap, true);
      if (!next?.view.fields.length) return false;
      return commit({
        at: i,
        before,
        after: {
          items: [next],
          point: {
            block: i,
            field: Math.min(k, next.view.fields.length - 1),
            caret: Math.min(
              p.caret,
              next.view.fields[Math.min(k, next.view.fields.length - 1)]!.text.length,
            ),
          },
        },
      });
    }
    return undefined;
  }

  function changeInline(targetEdit: EditTarget, action: InkAction): boolean | undefined {
    const { i, k, current, field, p, end, before } = targetEdit;
    const text = field.text;
    let next: Entry | null;
    let target = 0;
    let targetCaret = 0;
    if (action === "clearFormatting") {
      const unwrapped = unwrapStyleAt(current.source, current.ranges[k]!, field.text.length);
      if (!unwrapped) return false;
      next = compile(current, unwrapped.value);
      if (!next) return false;
      target = next.ranges.findIndex(
        (offset, j) =>
          offset <= unwrapped.focus &&
          unwrapped.focus <= offset + next!.view.fields[j]!.text.length,
      );
      if (target >= 0) targetCaret = unwrapped.focus - next.ranges[target]!;
    } else if (action === "inlineMath") {
      const from = current.ranges[k]! + p.caret;
      const selected = text.slice(p.caret, end);
      const insert = selected ? "$" + selected + "$" : "${}$";
      const value =
        current.source.slice(0, from) + insert + current.source.slice(current.ranges[k]! + end);
      next = compile(current, value);
      if (!next) return false;
      const focus = from + (selected ? 1 : 2);
      target = next.ranges.indexOf(focus);
      targetCaret = selected.length;
    } else if (
      action === "bold" ||
      action === "italic" ||
      action === "underline" ||
      action === "code" ||
      action === "strike" ||
      action === "power" ||
      action === "subscript"
    ) {
      const from = current.ranges[k]! + p.caret;
      const selected = text.slice(p.caret, end);
      const script = action === "power" || action === "subscript";
      if (script && !selected) return false;
      if (
        !script &&
        field.styles?.includes(action) &&
        (p.caret === end || (p.caret === 0 && end === text.length))
      ) {
        const unwrapped = unwrapStyleAt(
          current.source,
          current.ranges[k]!,
          field.text.length,
          action,
        );
        if (unwrapped) {
          next = compile(current, unwrapped.value);
          if (next) {
            target = next.ranges.findIndex(
              (offset, j) =>
                offset <= unwrapped.focus &&
                unwrapped.focus <= offset + next!.view.fields[j]!.text.length,
            );
            if (target >= 0) {
              targetCaret = Math.min(
                next.view.fields[target]!.text.length,
                unwrapped.focus - next.ranges[target]! + p.caret,
              );
              return commit({
                at: i,
                before,
                after: { items: [next], point: { block: i, field: target, caret: targetCaret } },
              });
            }
          }
        }
      }
      const start = script
        ? field.math
          ? "{"
          : "${"
        : "\\" + styleCommandMap[action as InkStyle] + "{";
      const body =
        start +
        selected +
        "}" +
        (script ? (action === "power" ? "^{}" : "_{}") + (field.math ? "" : "$") : "");
      next = compile(
        current,
        current.source.slice(0, from) + body + current.source.slice(current.ranges[k]! + end),
      );
      if (!next) return false;
      target = next.ranges.indexOf(from + start.length + (script ? selected.length + 3 : 0));
      targetCaret = script ? 0 : selected.length;
    } else if (action === "fraction" || action === "root") {
      return insertMathStructure(edit, targetEdit, action === "fraction" ? "frac" : "sqrt");
    } else return undefined;
    return (
      target >= 0 &&
      commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: targetCaret } },
      })
    );
  }

  function changeTable(targetEdit: EditTarget, action: InkAction): boolean | undefined {
    const { i, k, current, before } = targetEdit;
    if (!current.owners[k]) return false;
    const { row, column } = current.owners[k]!;
    const change = editLatexTable(
      current.source,
      {
        firstRow: row,
        lastRow: row,
        firstColumn: column,
        lastColumn: column + (action === "mergeRight" ? 1 : 0),
      },
      action === "alignLeft" || action === "alignRight" || action === "alignCenter"
        ? {
            kind: "column",
            alignment:
              action === "alignLeft" ? "left" : action === "alignRight" ? "right" : "center",
            width: "",
            wrapping: "natural",
          }
        : action === "unmerge"
          ? { kind: "split" }
          : action === "mergeRight"
            ? { kind: "merge" }
            : {
                kind:
                  action === "addRow" || action === "insertRowAbove" || action === "deleteRow"
                    ? "row"
                    : "column-structure",
                operation:
                  action === "insertRowAbove" || action === "insertColumnLeft"
                    ? "insert-before"
                    : action.startsWith("add")
                      ? "insert-after"
                      : "delete",
              },
      {
        ...(edit.doc.setup?.tableColumnTypes ? { types: edit.doc.setup.tableColumnTypes } : {}),
        locked: (_, r, c) => !!current.view.table?.cells[r]?.find((x) => x.column === c)?.locked,
      },
    );
    if ("error" in change) return false;
    const next = compile(current, change.source);
    if (!next) return false;
    let target = next.owners.findIndex(
      (o) =>
        o?.row === row + Number(action === "addRow") &&
        o.column === column + Number(action === "addColumn"),
    );
    if (target < 0) target = next.owners.findIndex(Boolean);
    return (
      target >= 0 &&
      commit({
        at: i,
        before,
        after: { items: [next], point: { block: i, field: target, caret: 0 } },
      })
    );
  }

  return { actions, transform };
}
