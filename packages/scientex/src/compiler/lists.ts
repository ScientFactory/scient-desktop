import {
  type LatexVisualSourceBlock,
  type LatexVisualSetup,
  type LatexVisualDocument,
  type CompileSource,
} from "./model";
import {
  withinLatexEnumerate,
  latexEnumerateCounter,
  latexCounterChange,
  latexCounterStepStyle,
  latexCounterChangeThen,
} from "../latexListCounters";
import { type JSONContent } from "../nodes";
import {
  latexExamListOpening,
  type LatexExamItem,
  latexExamItemOpening,
  latexExamListCounter,
} from "../latexExamLists";
import {
  latexListOption,
  parseLatexListOptions,
  latexListLabelPresentation,
  latexListBullet,
  latexListLead,
} from "../latexListOptions";
import {
  latexListOverlayShown,
  latexItemOpeningEnd,
  latexItemSpecificationEnd,
} from "../latexBeamer";
import { maskLatexSource } from "../latexSourceSyntax";
import { latexConditionalHere } from "../latexOwnText";
import { latexLeadConditionals } from "../latexConditionalSpans";
import {
  optionalArgumentRange,
  closingBrace,
  matchingEnvironmentEnd,
  trimSourceRange,
  hasLatexComment,
} from "./syntax";
import { ownText } from "./setup";
import { callsStatefulOwnCommand } from "./declarations";
import { latexMathGlyphs } from "../latexFrontMatter";
import { metadataText } from "./inline";

export interface LatexListItemSource {
  readonly from: number;
  readonly to: number;
  readonly bodyFrom: number;
  readonly bodyTo: number;
  readonly blocks: readonly LatexVisualSourceBlock[];
}

export interface LatexListSource {
  readonly raw: string;
  readonly bodyFrom: number;
  readonly close: number;
  readonly environment: string;
  readonly items: readonly LatexListItemSource[];
}

/** The empty first line of an item that opens with a formula or a box writes nothing. */
export const ITEM_LEAD: LatexVisualSourceBlock = {
  id: "exam-item-lead",
  from: 0,
  to: 0,
  node: { type: "paragraph" },
  source: "",
  editable: true,
};

export const LATEX_ITEM_SLOT: LatexVisualSourceBlock = {
  id: "item-slot",
  from: 0,
  to: 0,
  node: { type: "paragraph" },
  source: "",
  editable: true,
};

const LATEX_ITEM_SLOT_GAP = /^[\t ]*\r?\n[\t ]*\r?\n/u;

/** The marker text of `\item[label]`, as plain text for the list marker. */
function latexItemLabelText(label: string): string {
  const text = metadataText(label);
  if (text !== null) return text;
  return latexMathGlyphs(label.replace(/\\(?:ref|eqref|cref|Cref|autoref)\{[^{}]*\}/gu, "??"))
    .replace(/\\[A-Za-z@]+\*?/gu, "")
    .replace(/[{}$_^~]/gu, (character) => (character === "~" ? "\u00a0" : ""))
    .trim();
}

/**
 * The item opening at `cursor`: `\item`, its overlay specification, its marker and the spaces
 * after them; null when none starts there, "unread" when Visual cannot read it.
 */
export function itemOpening(
  body: string,
  cursor: number,
): { length: number; label: string | null } | null | "unread" {
  const item = latexItemOpeningEnd(body.slice(cursor));
  if (item === null) return null;
  // TeX reads a marker after a comment too.
  if (/^(?:%[^\n]*\n\s*)+\[/u.test(body.slice(cursor + item))) return "unread";
  if (body[cursor + item] !== "[") return { length: item, label: null };
  // A custom marker keeps its authored bytes in the item's prefix.
  const argument = optionalArgumentRange(body, cursor + item);
  if (!argument || hasLatexComment(argument.source)) return "unread";
  const end =
    latexItemSpecificationEnd(body, argument.end) ??
    argument.end + /^\s*/u.exec(body.slice(argument.end))![0].length;
  return { length: end - cursor, label: argument.source };
}

const LAYOUT_OPTION =
  /^(?:(?:top|partop|item|par|label)sep|(?:left|right)margin|label(?:width|indent)|itemindent|listparindent|wide|align|ref)$/u;

/**
 * The options that decide a list's markers. A length Visual cannot draw, such as a negative
 * `itemsep` or `labelwidth=!`, moves the items and changes nothing they say. `ref` changes only
 * what a reference to an item prints.
 */
export function listNumberingOptions(source: string) {
  const all = parseLatexListOptions(source);
  if (all) return all;
  const options = source.match(/(?:[^,{}]|\{[^{}]*\})+/gu);
  // The pieces must be the whole source: a deeper group could hide a comma.
  if (!options || options.join(",") !== source) return null;
  return parseLatexListOptions(
    options.filter((text) => !LAYOUT_OPTION.test(latexListOption(text).key)).join(","),
  );
}

export function createListReader(compileScientex: CompileSource) {
  /** An item's body as Visual reads it: one starting with a blank line has an empty first slot. */
  function projectLatexItemBody(
    body: string,
    depth: number,
    setup: LatexVisualSetup,
    environment: string,
  ): LatexVisualDocument {
    const projected =
      environment === "enumerate"
        ? withinLatexEnumerate(() => compileScientex(body, depth, setup))
        : compileScientex(body, depth, setup);
    // A leading \par before another paragraph separates the empty first slot
    // from the next one. Filling the slot must leave that separator in the gap.
    if (
      projected.blocks.length > 1 &&
      projected.blocks[0]?.source === "\\par" &&
      body.startsWith("\\par")
    )
      return { ...projected, blocks: [LATEX_ITEM_SLOT, ...projected.blocks.slice(1)] };
    if (!LATEX_ITEM_SLOT_GAP.test(body) || !projected.blocks.length) return projected;
    return {
      ...projected,
      blocks: [LATEX_ITEM_SLOT, ...projected.blocks],
      content: {
        ...projected.content,
        content: [LATEX_ITEM_SLOT.node, ...(projected.content.content ?? [])],
      },
    };
  }

  function parseList(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
    sourceRanges?: { from: number; to: number }[],
    // Report proved item boundaries even when only some of the contents can be read.
    // The full-document reader still treats that list as raw.
    onPartial?: (list: JSONContent) => void,
  ): JSONContent | null {
    if (depth > 32) return null;
    // The exam class's questions, parts and choices are ordered lists with their own items.
    const exam = latexExamListOpening(source, setup.exam);
    const opening = exam ? null : /^\\begin\{(itemize|enumerate)\}/u.exec(source);
    if (!opening && !exam) return null;
    const environment = exam?.kind ?? opening![1]!;
    const optionRange = exam ? null : optionalArgumentRange(source, opening![0].length);
    const optionText = optionRange?.source ?? "";
    const strict = parseLatexListOptions(optionText);
    const options = strict ?? (onPartial && !exam ? listNumberingOptions(optionText) : null);
    let partial = !strict;
    // Beamer's default overlay for the items (`[<+->]`) must leave them printed in this mode.
    const overlay = /^\s*</u.test(optionRange?.source ?? "");
    if (
      !options ||
      (overlay && !latexListOverlayShown(optionRange!.source, setup.beamer)) ||
      (environment === "enumerate"
        ? options.label !== null && !latexListLabelPresentation(options.label)
        : (options.label !== null && latexListBullet(options.label) === null) ||
          options.resume ||
          options.start !== 1)
    )
      return null;
    const bodyFrom = optionRange?.end ?? exam?.length ?? opening![0].length;
    const closing = `\\end{${environment}}`;
    const close = source.lastIndexOf(closing);
    if (close < bodyFrom || source.slice(close + closing.length).trim() !== "") return null;
    const body = source.slice(bodyFrom, close);
    const matches: {
      index: number;
      length: number;
      label: string | null;
      exam?: LatexExamItem | null;
    }[] = [];
    // Comments and literal text (`\verb`, verbatim) never open an item.
    const scan = maskLatexSource(body, { literals: true });
    // An opener inside a conditional may not run: it opens no item, and what it would count is
    // not proved.
    let conditionals = 0;
    const hidden: number[] = [];
    const own = ownText(setup, source);
    for (let cursor = 0; cursor < body.length; cursor++) {
      const word =
        scan[cursor] === "\\" ? /^\\([A-Za-z@]+)/u.exec(scan.slice(cursor, cursor + 96)) : null;
      const opens =
        word && word[1] !== "fi" && word[1] !== "newif"
          ? latexConditionalHere(word[1]!, body, cursor + word[0].length, own)
          : false;
      // A name declared only here or later is not proved a conditional: the list stays as written.
      if (opens === "unknown") return null;
      if (word && (word[1] === "fi" || word[1] === "newif" || opens)) {
        cursor += word[0].length - 1;
        if (word[1] === "fi") conditionals = Math.max(0, conditionals - 1);
        else if (word[1] !== "newif") conditionals++;
        // `\newif\iffoo` declares a conditional; it opens none.
        else cursor += /^\s*\\[A-Za-z@]+/u.exec(scan.slice(cursor + 1))?.[0].length ?? 0;
      } else if (scan[cursor] === "{") {
        const close = closingBrace(scan, cursor);
        if (close === null) return null;
        // A group is not a list boundary. It can step this list's counter even
        // when we cannot tell which of its commands actually execute.
        if (/\\item(?![A-Za-z@])/u.test(scan.slice(cursor + 1, close))) hidden.push(cursor);
        cursor = close;
      } else if (scan.startsWith("\\begin{", cursor)) {
        const close = matchingEnvironmentEnd(body, cursor);
        if (close === null) return null;
        cursor = close - 1;
      } else if (conditionals > 0 && scan[cursor] === "\\") {
        const opener = exam
          ? latexExamItemOpening(body.slice(cursor), exam.kind, setup.exam!)
          : latexItemOpeningEnd(body.slice(cursor));
        if (opener !== null) hidden.push(cursor);
        cursor += word ? word[0].length - 1 : 1;
      } else if (exam && scan[cursor] === "\\") {
        const item = latexExamItemOpening(body.slice(cursor), exam.kind, setup.exam!);
        if (item === "refused") return null;
        if (item) {
          matches.push({ index: cursor, length: item.length, label: null, exam: item.item });
          cursor += item.length - 1;
        } else cursor++;
      } else if (scan[cursor] === "\\") {
        const item = itemOpening(body, cursor);
        if (item === "unread") return null;
        if (item) {
          matches.push({ index: cursor, ...item });
          cursor += item.length - 1;
        } else cursor++;
      }
    }
    if (matches.length === 0) return null;
    // Setup before the first item (spacing, the counter) keeps its bytes and is drawn; a
    // conditional there keeps its bytes too, drawn as its source.
    const lead = body.slice(0, matches[0]!.index);
    const leadParts = latexLeadConditionals(lead, own);
    if (!leadParts || !latexListLead(leadParts.rest)) return null;
    // Counter commands before an item or in one number the items after them.
    const counter = exam
      ? latexExamListCounter(exam.kind)
      : environment === "enumerate"
        ? { name: latexEnumerateCounter() ?? "", css: "list-item" }
        : null;
    const leading =
      hidden[0]! < matches[0]!.index ||
      leadParts.pieces.length > 0 ||
      (counter && callsStatefulOwnCommand(lead, setup))
        ? "unknown"
        : counter?.name
          ? latexCounterChange(lead, counter.name)
          : null;
    // Numbers are withheld from where an unread change stands, the lead included, until a
    // readable `\setcounter`.
    let numbersKnown = leading !== "unknown";
    let carried = leading === "unknown" ? null : leading;
    const items: JSONContent[] = [];
    const itemRanges: LatexListItemSource[] = [];
    for (let index = 0; index < matches.length; index++) {
      const start = matches[index]!.index + matches[index]!.length;
      const end = index + 1 < matches.length ? matches[index + 1]!.index! : body.length;
      let [trimFrom, trimTo] = trimSourceRange(body, start, end);
      // Comment lines closing an item stay after its text, with the line ends they keep.
      for (let line; (line = /\n[\t ]*%[^\n]*$/u.exec(body.slice(trimFrom, trimTo)));)
        [trimFrom, trimTo] = trimSourceRange(body, trimFrom, trimFrom + line.index);
      // Text after a blank line leaves the item's first slot empty: the body starts at its line end.
      const slot = /(\r?\n[\t ]*\r?\n\s*)$/u.exec(body.slice(matches[index]!.index, trimFrom));
      // A wholly empty item already has one slot. Its blank lines belong to the gap.
      if (!exam && slot && trimFrom < trimTo) trimFrom -= slot[1]!.length;
      const item = body.slice(trimFrom, trimTo);
      sourceRanges?.push({ from: bodyFrom + trimFrom, to: bodyFrom + trimTo });
      const projected = projectLatexItemBody(item, depth + 1, setup, environment);
      // An exam item keeps what Visual cannot draw locked in place, not its whole list raw. One
      // that opens with a formula or a box gets an empty first line, which writes nothing.
      const firstType = projected.blocks[0]?.node.type;
      const lead = firstType === "latexDisplayMath" || (!!exam && firstType !== "paragraph");
      if ((projected.rawBlocks > 0 && !exam) || (!lead && firstType !== "paragraph")) {
        if (!onPartial || exam) return null;
        partial = true;
      }
      const range: LatexListItemSource = {
        from: bodyFrom + matches[index]!.index,
        to: bodyFrom + end,
        bodyFrom: bodyFrom + trimFrom,
        bodyTo: bodyFrom + trimTo,
        blocks: lead ? [ITEM_LEAD, ...projected.blocks] : projected.blocks,
      };
      itemRanges.push(range);
      const label = matches[index]!.label;
      const examItem = matches[index]!.exam;
      // `\item[label]` does not step the counter: a change waits for the next numbered item.
      const step =
        numbersKnown && carried && label === null
          ? latexCounterStepStyle(carried, counter!.css)
          : null;
      if (step) carried = null;
      const own =
        hidden.some((at) => at >= start && at < end) ||
        (counter && callsStatefulOwnCommand(item, setup))
          ? "unknown"
          : counter?.name
            ? latexCounterChange(item, counter.name)
            : null;
      const withheld = !numbersKnown && label === null;
      if (own === "unknown") {
        numbersKnown = false;
        carried = null;
      } else {
        carried = latexCounterChangeThen(carried, own);
        if (carried?.set !== null && carried?.set !== undefined) numbersKnown = true;
      }
      items.push({
        type: "listItem",
        attrs: {
          ...(examItem ? { latexExamItem: examItem } : {}),
          ...(step ? { latexCounterStep: step } : {}),
          ...(withheld ? { latexItemNumbers: "unknown" } : {}),
          sourceMeta: {
            from: range.from,
            // The item's authored bytes (marker, body, comments, line end) travel
            // with it into other lists.
            source: body.slice(matches[index]!.index, end),
            ...(label === null ? {} : { itemLabel: latexItemLabelText(label), itemSource: label }),
          },
        },
        content: [...(lead ? [ITEM_LEAD.node] : []), ...(projected.content.content ?? [])],
      });
    }
    const list: JSONContent = {
      type: environment === "itemize" ? "bulletList" : "orderedList",
      attrs: {
        sourceMeta: {
          raw: source,
          bodyFrom,
          close,
          environment,
          items: itemRanges,
        } satisfies LatexListSource,
        ...(options.resume ? { resume: true } : {}),
        ...(options.start !== 1 ? { start: options.start } : {}),
        ...(optionRange ? { latexListOptions: optionRange.source } : {}),
        ...(lead.trim() ? { latexListLead: lead } : {}),
        ...(leadParts.pieces.length ? { latexListLeadPieces: leadParts.pieces } : {}),
        // Resuming a list Visual does not read here leaves its numbers out: its start is not proved.
        ...(options.resume ? { latexListNumbers: "resumed" } : {}),
        ...(exam ? { latexExamList: setup.exam!.lists[exam.kind] } : {}),
      },
      content: items,
    };
    if (!partial) return list;
    onPartial?.(list);
    return null;
  }
  return { parseList, projectLatexItemBody };
}
