import { type JSONContent } from "../nodes";
import {
  type LatexExamListKind,
  latexExamListCounter,
  latexExamOpeningIdentity,
} from "../latexExamLists";
import { isLatexListCompared } from "../latexListAttributes";
import { isLatexEmptyWrapper } from "../latexBeamer";
import { parseLatexListOptions } from "../latexListOptions";
import { latexTableInlineContent } from "./inline";

export const FIGURE_APPEARANCE = [
  "figureWidth",
  "figurePlacement",
  "figureAlignment",
  "figureStarred",
] as const;

interface ComparableVisualNode {
  readonly type?: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly marks?: readonly ComparableVisualNode[];
  readonly content?: readonly ComparableVisualNode[];
}

/**
 * An exam list's attributes with a lone `\setcounter` of its own counter before the first item
 * read as its start: the way the editor writes a start the class has no option for.
 */
function examListStartAttributes(node: JSONContent): Record<string, unknown> | undefined {
  const kind = (node.attrs?.latexExamList as { kind?: LatexExamListKind } | undefined)?.kind;
  const lead = node.attrs?.latexListLead;
  if (node.type !== "orderedList" || !kind || typeof lead !== "string") return node.attrs;
  const set = /^\s*\\setcounter\s*\{\s*([A-Za-z]+)\s*\}\s*\{\s*(\d+)\s*\}\s*$/u.exec(lead);
  if (!set || set[1] !== latexExamListCounter(kind).name || Number(node.attrs?.start ?? 1) !== 1)
    return node.attrs;
  return { ...node.attrs, latexListLead: null, start: Number(set[2]) + 1 };
}

// A preview shares its schema with other kinds. Ignore their defaults and values
// derived on read (including header status and the unparsed graphics options).
const PREVIEW_DERIVED = new Set([
  "raw",
  "cellRanges",
  "editable",
  "sourceMeta",
  "tocEntries",
  "itemIds",
  "rowIds",
  "columnIds",
  "tableCanonical",
  "hasHeader",
  "figureOptions",
]);

const FIGURE_FIELDS = new Set(["path", "figureCaptionPosition", ...FIGURE_APPEARANCE]);

function previewCompares(attrs: NonNullable<JSONContent["attrs"]>, key: string) {
  const { kind } = attrs;
  if (PREVIEW_DERIVED.has(key)) return false;
  if (key === "environment")
    return ["scientific", "simple", "spacing", "toc", "documentCommand"].includes(String(kind));
  if (key === "title")
    return (
      ["scientific", "title", "part"].includes(String(kind)) ||
      (kind === "simple" && attrs.environment === "tcblisting")
    );
  if (key === "body")
    return ["scientific", "abstract", "simple", "documentCommand"].includes(String(kind));
  if (key === "widestLabel") return kind === "bibliography";
  if (["author", "date", "frontMatter"].includes(key)) return kind === "title";
  if (["descriptionStyle", "descriptionLeftMargin"].includes(key)) return kind === "description";
  if (["columnAlignments", "tableStyle", "tableKind"].includes(key)) return kind === "table";
  if (FIGURE_FIELDS.has(key)) return kind === "figure";
  return true;
}

const FALSE_BY_DEFAULT = new Set([
  "unnumbered",
  "resume",
  "latexNoIndent",
  "captionRemoved",
  "titleRemoved",
]);

/** The authored part of an attribute, or null for a default or a source location. */
function comparableAttribute(node: JSONContent, key: string, value: unknown): unknown {
  const { type, attrs } = node;
  if (key === "sourceId" || key === "examAnswerSetting" || key === "latexCommand") return null;
  if (!isLatexListCompared(type, key)) return null;
  if (type === "latexRichPreview" && !previewCompares(attrs!, key)) return null;
  if (type === "heading" && key === "latexSource") return null;
  if (type === "latexDisplayMath" && key === "numberingSource") return null;
  if (type === "latexScientific") {
    if (key === "raw" || key === "titleSource") return null;
    // Solution visibility depends on settings elsewhere in the document.
    if (key === "layout" && value) return { ...(value as object), hidden: undefined };
  }
  if (type === "latexInlineCommand" && key === "raw") return null;
  if (key === "argument") {
    if (isLatexEmptyWrapper(node)) return null;
    // The note's field and its source spell the same text differently (– and --).
    if (type === "latexInlineCommand" && attrs?.name === "footnote")
      return latexTableInlineContent(String(value ?? "")) ?? value;
  }
  if (key === "sourceMeta") {
    if (type === "bulletList" || type === "orderedList") return null;
    // An item's own marker is content; its source offsets are not.
    if (type === "listItem") return (value as { itemLabel?: unknown } | null)?.itemLabel;
  }
  if (key === "latexListOptions") return parseLatexListOptions(String(value ?? ""))?.label;
  if (key === "latexExamList") return (value as { kind?: unknown } | null)?.kind;
  if (key === "latexExamItem" && value) {
    // The opening determines how the points and title print.
    const item = value as { opening?: unknown };
    return {
      ...item,
      points: undefined,
      title: undefined,
      opening: latexExamOpeningIdentity(item.opening),
    };
  }
  if (value === false && FALSE_BY_DEFAULT.has(key)) return null;
  if (key === "referenceLabel" && value === "") return null;
  if (key === "start" && value === 1) return null;
  if (key === "wrapper" && (value === "paren" || value === "bracket")) return null;
  return value;
}

export function comparableNode(node: JSONContent): ComparableVisualNode {
  const attrs = Object.fromEntries(
    Object.entries(examListStartAttributes(node) ?? {})
      .map(([key, value]) => [key, comparableAttribute(node, key, value)] as const)
      .filter(([, value]) => value != null)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  const content: ComparableVisualNode[] = [];
  for (const child of node.content ?? []) {
    const item = comparableNode(child);
    const last = content.at(-1);
    if (
      last?.type === "text" &&
      item.type === "text" &&
      JSON.stringify(last.marks) === JSON.stringify(item.marks)
    ) {
      content[content.length - 1] = { ...last, text: (last.text ?? "") + (item.text ?? "") };
    } else content.push(item);
  }
  const marks =
    node.marks?.map(comparableNode).sort((a, b) => (a.type ?? "").localeCompare(b.type ?? "")) ??
    [];
  return {
    ...(node.type === undefined ? {} : { type: node.type }),
    ...(node.text === undefined ? {} : { text: node.text }),
    ...(Object.keys(attrs).length === 0 ? {} : { attrs }),
    ...(marks.length === 0 ? {} : { marks }),
    ...(content.length === 0 ? {} : { content }),
  };
}

const nodeSignatures = new WeakMap<JSONContent, string>();

/**
 * Retained source also owns properties which do not change visible text: colors, spans, caption
 * position, listing options and citation notes. Ordinary field edits keep that snapshot;
 * explicit property operations replace it.
 */
export function retainedSource(value: JSONContent): unknown {
  return [
    ["latexRichPreview", "latexScientific", "latexInlineCommand"].includes(value.type ?? "")
      ? (value.attrs?.raw ?? null)
      : null,
    // Adjacent text runs with equal marks can coalesce. Their contents
    // are compared above and they carry no retained command bytes.
    value.content?.filter((child) => child.type !== "text").map(retainedSource) ?? [],
  ];
}

// Source maps create a fresh node for every grapheme. Reuse the same
// comparison for plain ASCII without retaining document text or formatting.
export const asciiSignatures: string[] = [];

export function latexVisualNodeSignature(node: JSONContent): string {
  if (
    node.type === "text" &&
    node.text?.length === 1 &&
    !node.attrs &&
    !node.marks?.length &&
    !node.content?.length
  ) {
    const code = node.text.charCodeAt(0);
    if (code < 128)
      return (asciiSignatures[code] ??= JSON.stringify([
        comparableNode(node),
        retainedSource(node),
      ]));
  }
  const cached = nodeSignatures.get(node);
  if (cached !== undefined) return cached;
  const signature = JSON.stringify([comparableNode(node), retainedSource(node)]);
  nodeSignatures.set(node, signature);
  return signature;
}
