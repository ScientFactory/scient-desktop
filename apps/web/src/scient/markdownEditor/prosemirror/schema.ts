import MarkdownIt from "markdown-it";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";
import type Token from "markdown-it/lib/token.mjs";
import {
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  MarkdownSerializerState,
} from "prosemirror-markdown";
import type {
  DOMOutputSpec,
  MarkSpec,
  Node as ProseMirrorNode,
  NodeSpec,
  SchemaSpec,
} from "prosemirror-model";
import { Fragment, Mark, Schema } from "prosemirror-model";
import {
  escapeMarkdownLabel,
  parseResultTarget,
  RESULT_PROTOCOL,
  unescapeMarkdownLabel,
} from "@t3tools/shared/computeResults";
import { tableNodes } from "prosemirror-tables";

import {
  MARKDOWN_FONT_SPAN_CLOSE,
  MARKDOWN_SMALL_CAPS_STYLE,
  MARKDOWN_STYLE_MARK_EXCLUDES,
  MARKDOWN_STYLE_TAGS,
  catalogueFont,
  markdownFontSpanOpen,
  normalizeFontSize,
  parseMarkdownFontSpanOpen,
  markdownStyleTagPairKey,
  readMarkdownStyleTagOpen,
} from "@scientfactory/scient-markdown";
import {
  findScientBackslashMathSpans,
  type ScientBackslashMathSpan,
} from "~/scient/math/scientMathText";
import {
  isPlausibleScientSingleDollarTex,
  isScientShellConcatenation,
} from "~/scient/math/scientSingleDollarMath";
import {
  MARKDOWN_NESTING,
  parsedReferenceAttributes,
  preserveMarkdownReferences,
  referenceAttributes,
  retainedReferenceLabel,
} from "./referenceLinks";

const SOURCE_ID_ATTR = { default: null } as const;
const SOURCE_COPY_ID_ATTR = { default: null } as const;
const TOP_LEVEL_SOURCE_NODE_NAMES = [
  "paragraph",
  "blockquote",
  "horizontal_rule",
  "heading",
  "code_block",
  "ordered_list",
  "bullet_list",
  "table",
  "display_math",
  "footnote_definition",
  "raw_block",
] as const;

type InternalMarkdownSerializerState = MarkdownSerializerState & { out: string };
type InternalMarkdownSerializerStateConstructor = new (
  nodes: MarkdownSerializer["nodes"],
  marks: MarkdownSerializer["marks"],
  options: MarkdownSerializer["options"] & { readonly tightLists?: boolean },
) => InternalMarkdownSerializerState;

// prosemirror-markdown deliberately omits this internal constructor and its
// output field from the public declaration, although MarkdownSerializer uses
// both at runtime. Keep the compatibility cast in this one owned adapter.
const InternalMarkdownSerializerState =
  MarkdownSerializerState as unknown as InternalMarkdownSerializerStateConstructor;

/**
 * Marks written as `**`, `*` and `~~`: they cannot open or close on a space, and the writer closes
 * and reopens them wherever the styles around them change.
 */
const DELIMITER_MARKS = new Set(["em", "strong", "strike"]);

/** Size and font: a space at the edge of one carries none. */
const FONT_MARKS = ["font_size", "font_family"];

/** The style tags hold the spaces written inside them, so only a change unstyles their edges. */
const TAG_MARKS = Object.keys(MARKDOWN_STYLE_TAGS);

/** Range in a textblock's content. */
interface ContentRange {
  readonly from: number;
  readonly to: number;
}

/** Widen `bounds` to the first and last non-whitespace content of `node`, at `offset`. */
function measureContent(
  node: ProseMirrorNode,
  offset: number,
  bounds: { first: number; last: number },
): void {
  if (node.isText) {
    const text = node.text!;
    const lead = text.search(/\S/u);
    if (lead >= 0) {
      bounds.first = Math.min(bounds.first, offset + lead);
      bounds.last = offset + text.trimEnd().length;
    }
  } else if (node.type.name !== "hard_break") {
    bounds.first = Math.min(bounds.first, offset);
    bounds.last = offset + node.nodeSize;
  }
}

/**
 * Whitespace at the edges of each run of one mark (by value) of `names`, within `within`, loses
 * that mark.
 */
function unstyleMarkEdges(
  children: readonly ProseMirrorNode[],
  names: readonly string[],
  within: ContentRange,
): readonly ProseMirrorNode[] {
  const removals: Array<{ from: number; to: number; mark: Mark }> = [];
  for (const name of names) {
    let run: { mark: Mark; start: number; first: number; last: number } | null = null;
    const close = (end: number) => {
      if (!run) return;
      const edges: Array<readonly [number, number]> =
        run.first === Infinity
          ? [[run.start, end]]
          : [
              [run.start, run.first],
              [run.last, end],
            ];
      for (const [from, to] of edges) {
        const start = Math.max(from, within.from);
        const stop = Math.min(to, within.to);
        if (start < stop) removals.push({ from: start, to: stop, mark: run.mark });
      }
      run = null;
    };
    let offset = 0;
    for (const node of children) {
      const mark = node.marks.find((candidate) => candidate.type.name === name);
      if (!mark || !run?.mark.eq(mark)) close(offset);
      if (mark) {
        run ??= { mark, start: offset, first: Infinity, last: offset };
        measureContent(node, offset, run);
      }
      offset += node.nodeSize;
    }
    close(offset);
  }
  if (removals.length === 0) return children;
  const result: ProseMirrorNode[] = [];
  let offset = 0;
  for (const node of children) {
    const end = offset + node.nodeSize;
    const cuts = [
      ...new Set(
        removals.flatMap(({ from, to }) => [from, to]).filter((cut) => cut > offset && cut < end),
      ),
      end,
    ].sort((a, b) => a - b);
    let start = offset;
    for (const cut of cuts) {
      let piece = node.isText ? node.cut(start - offset, cut - offset) : node;
      for (const { from, to, mark } of removals) {
        if (from <= start && cut <= to) piece = piece.mark(mark.removeFromSet(piece.marks));
      }
      result.push(piece);
      start = cut;
    }
    offset = end;
  }
  return result;
}

/**
 * The styles the file cannot hold, or does not give, on whitespace at their edges, taken off:
 * `DELIMITER_MARKS` wherever the styles change, a size or font at its own edges, and a style tag
 * at its own edges inside `changed` (absent for the writer, which keeps authored tag spaces).
 * Shared by the writer and the live document, so the file and the editor agree.
 */
export function unstyleBoundaryWhitespace(
  block: ProseMirrorNode,
  changed?: ContentRange,
): Fragment {
  const result: ProseMirrorNode[] = [];
  const children = Array.from({ length: block.childCount }, (_, i) => block.child(i));
  for (let start = 0; start < children.length;) {
    const marks = children[start]!.marks;
    let end = start;
    let offset = 0;
    const bounds = { first: Infinity, last: 0 };
    while (end < children.length && Mark.sameSet(marks, children[end]!.marks)) {
      const node = children[end++]!;
      measureContent(node, offset, bounds);
      offset += node.nodeSize;
    }
    const edge = marks.filter((mark) => !DELIMITER_MARKS.has(mark.type.name));
    offset = 0;
    for (let i = start; i < end; i++) {
      const node = children[i]!;
      const size = node.nodeSize;
      const left = Math.max(0, Math.min(size, bounds.first - offset));
      const right = Math.max(left, Math.min(size, bounds.last - offset));
      if (edge.length === marks.length || (left === 0 && right === size)) result.push(node);
      else if (right === left) result.push(node.mark(edge));
      else {
        if (left) result.push(node.cut(0, left).mark(edge));
        result.push(node.cut(left, right));
        if (right < size) result.push(node.cut(right).mark(edge));
      }
      offset += size;
    }
    start = end;
  }
  const fonts = unstyleMarkEdges(result, FONT_MARKS, { from: 0, to: block.content.size });
  return Fragment.fromArray(changed ? unstyleMarkEdges(fonts, TAG_MARKS, changed) : fonts);
}

/** The same document with `unstyleBoundaryWhitespace` applied to every paragraph and heading. */
function withUnstyledBoundaryWhitespace(node: ProseMirrorNode): ProseMirrorNode {
  if (["paragraph", "heading"].includes(node.type.name))
    return node.copy(unstyleBoundaryWhitespace(node));
  if (node.isLeaf || node.isTextblock) return node;
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => children.push(withUnstyledBoundaryWhitespace(child)));
  return node.copy(Fragment.fromArray(children));
}

class ScientMarkdownSerializer extends MarkdownSerializer {
  override serialize(
    content: ProseMirrorNode,
    options: { readonly tightLists?: boolean } = {},
  ): string {
    const state = new InternalMarkdownSerializerState(this.nodes, this.marks, {
      ...this.options,
      ...options,
    });
    const escapeMarkdown = state.esc.bind(state);
    // CommonMark escapes literal square brackets as `\[` and `\]`, which is
    // byte-for-byte indistinguishable from authored TeX display delimiters.
    // Numeric entities are portable Markdown and are used only for escaped
    // ordinary text. Math serializers bypass esc(), preserving their syntax.
    state.esc = (text, startOfLine = false) =>
      escapeMarkdown(text, startOfLine)
        .replace(/(?<!\\)\\\[/gu, "&#91;")
        .replace(/(?<!\\)\\\]/gu, "&#93;");
    state.renderContent(withUnstyledBoundaryWhitespace(content));
    return state.out;
  }
}

const inlineMathSpec: NodeSpec = {
  attrs: {
    tex: { default: "" },
    delimiter: { default: "$" },
    display: { default: false },
  },
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  parseDOM: [
    {
      tag: "span[data-scient-markdown-inline-math]",
      getAttrs: (element) => ({
        tex: element.getAttribute("data-tex") ?? "",
        delimiter: element.getAttribute("data-delimiter") ?? "$",
        display: element.getAttribute("data-display") === "true",
      }),
    },
  ],
  toDOM: (node) => {
    const delimiter = String(node.attrs.delimiter);
    const source =
      delimiter === "\\("
        ? `\\(${String(node.attrs.tex)}\\)`
        : delimiter === "\\["
          ? `\\[${String(node.attrs.tex)}\\]`
          : `$${String(node.attrs.tex)}$`;
    return [
      "span",
      {
        "data-delimiter": delimiter,
        "data-display": String(node.attrs.display === true),
        "data-scient-markdown-inline-math": "true",
        "data-tex": String(node.attrs.tex),
      },
      source,
    ];
  },
};

const wikiLinkSpec: NodeSpec = {
  attrs: {
    target: { default: "" },
    label: { default: null },
  },
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  leafText: (node) => String(node.attrs.label ?? node.attrs.target),
  parseDOM: [
    {
      tag: "span[data-scient-markdown-wiki-link]",
      getAttrs: (element) => ({
        target: element.getAttribute("data-target") ?? "",
        label: element.getAttribute("data-label"),
      }),
    },
  ],
  toDOM: (node) => [
    "span",
    {
      "data-scient-markdown-wiki-link": "true",
      "data-target": String(node.attrs.target),
      "data-label": typeof node.attrs.label === "string" ? node.attrs.label : null,
    },
    String(node.attrs.label ?? node.attrs.target),
  ],
};

/** A value pinned from a linked result: `[0.72](scient-result:<revision>/values.json#/hr)`. */
const resultValueSpec: NodeSpec = {
  attrs: { target: { default: "" }, text: { default: "" } },
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  leafText: (node) => String(node.attrs.text),
  parseDOM: [
    {
      tag: "span[data-scient-result-value]",
      getAttrs: (element) => ({
        target: element.getAttribute("data-result-target") ?? "",
        text: element.textContent ?? "",
      }),
    },
  ],
  toDOM: (node) => [
    "span",
    { "data-scient-result-value": "true", "data-result-target": String(node.attrs.target) },
    String(node.attrs.text),
  ],
};

const citationSpec: NodeSpec = {
  attrs: { source: { default: "@citation" } },
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  leafText: (node) => `[${String(node.attrs.source)}]`,
  parseDOM: [
    {
      tag: "span[data-scient-markdown-citation]",
      getAttrs: (element) => ({ source: element.getAttribute("data-source") ?? "@citation" }),
    },
  ],
  toDOM: (node) => [
    "span",
    { "data-scient-markdown-citation": "true", "data-source": String(node.attrs.source) },
    `[${String(node.attrs.source)}]`,
  ],
};

const footnoteReferenceSpec: NodeSpec = {
  attrs: { label: { default: "note" } },
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  leafText: (node) => `[^${String(node.attrs.label)}]`,
  parseDOM: [
    {
      tag: "sup[data-scient-markdown-footnote-reference]",
      getAttrs: (element) => ({ label: element.getAttribute("data-label") ?? "note" }),
    },
  ],
  toDOM: (node) => [
    "sup",
    {
      "data-scient-markdown-footnote-reference": "true",
      "data-label": String(node.attrs.label),
    },
    String(node.attrs.label),
  ],
};

const footnoteDefinitionSpec: NodeSpec = {
  attrs: {
    label: { default: "note" },
    source: { default: "[^note]: " },
    sourceId: SOURCE_ID_ATTR,
  },
  group: "block",
  atom: true,
  defining: true,
  selectable: true,
  parseDOM: [
    {
      tag: "aside[data-scient-markdown-footnote-definition]",
      getAttrs: (element) => ({
        label: element.getAttribute("data-label") ?? "note",
        source: element.getAttribute("data-source") ?? element.textContent ?? "",
      }),
    },
  ],
  toDOM: (node) => [
    "aside",
    {
      "data-scient-markdown-footnote-definition": "true",
      "data-label": String(node.attrs.label),
      "data-source": String(node.attrs.source),
    },
    String(node.attrs.source),
  ],
};

const strikeSpec: MarkSpec = {
  parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }],
  toDOM: () => ["s", 0],
};

/** A pasted style rule that becomes a mark only for the one CSS value it stands for. */
function styleRule(style: string, value: RegExp) {
  return { style, getAttrs: (css: string) => (value.test(css) ? null : false) } as const;
}

const underlineSpec: MarkSpec = {
  parseDOM: [
    { tag: "u" },
    {
      // CSS underline, except inside a link: Google Docs, Word and web pages underline links
      // for display. Not consuming, so the element still becomes its own node or mark.
      tag: "*",
      consuming: false,
      getAttrs: (element) =>
        /\bunderline\b/u.test(element.style.getPropertyValue("text-decoration")) &&
        element.closest("a") === null
          ? null
          : false,
    },
  ],
  toDOM: () => ["u", 0],
};

// Subscript and superscript exclude each other, as in Word: applying one removes the other.
const subscriptSpec: MarkSpec = {
  excludes: MARKDOWN_STYLE_MARK_EXCLUDES.subscript.join(" "),
  parseDOM: [{ tag: "sub" }, styleRule("vertical-align", /^sub$/u)],
  toDOM: () => ["sub", 0],
};

const superscriptSpec: MarkSpec = {
  excludes: MARKDOWN_STYLE_MARK_EXCLUDES.superscript.join(" "),
  parseDOM: [{ tag: "sup" }, styleRule("vertical-align", /^super$/u)],
  toDOM: () => ["sup", 0],
};

/**
 * Marks written as HTML tags, which the file cannot hold around inline code (a tag around a
 * code span reads back as literal text). Code excludes them, so commands and pastes alike
 * drop them where text is code.
 */
export const CODE_FREE_MARKS = [
  "underline",
  "subscript",
  "superscript",
  "small_caps",
  "font_size",
  "font_family",
] as const;

const smallCapsSpec: MarkSpec = {
  parseDOM: [styleRule("font-variant", /^small-caps$/u)],
  toDOM: () => ["span", { style: MARKDOWN_SMALL_CAPS_STYLE }, 0],
};

const fontSizeSpec: MarkSpec = {
  attrs: { size: { default: 12 } },
  parseDOM: [
    {
      tag: "span[data-scient-font-size]",
      // Pasted HTML is untrusted: only a size inside the allowed range becomes a mark.
      getAttrs: (element) => {
        const size = normalizeFontSize(Number(element.getAttribute("data-scient-font-size")));
        return size === null ? false : { size };
      },
    },
  ],
  toDOM: (mark) => [
    "span",
    { style: `font-size:${mark.attrs.size}pt`, "data-scient-font-size": String(mark.attrs.size) },
    0,
  ],
};

const fontFamilySpec: MarkSpec = {
  attrs: { family: { default: "Times New Roman" } },
  parseDOM: [
    {
      tag: "span[data-scient-font-family]",
      // Only a name from the catalogue becomes a mark; the CSS never comes from the paste.
      getAttrs: (element) => {
        const family = element.getAttribute("data-scient-font-family");
        return family !== null && catalogueFont(family) !== null ? { family } : false;
      },
    },
  ],
  toDOM: (mark) => [
    "span",
    {
      style: `font-family:${catalogueFont(String(mark.attrs.family))?.css ?? "inherit"}`,
      "data-scient-font-family": String(mark.attrs.family),
    },
    0,
  ],
};

const displayMathSpec: NodeSpec = {
  attrs: {
    tex: { default: "" },
    delimiter: { default: "$$" },
    sourceId: SOURCE_ID_ATTR,
  },
  group: "block",
  atom: true,
  selectable: true,
  defining: true,
  parseDOM: [
    {
      tag: "div[data-scient-markdown-display-math]",
      getAttrs: (element) => ({
        tex: element.getAttribute("data-tex") ?? "",
        delimiter: element.getAttribute("data-delimiter") ?? "$$",
      }),
    },
  ],
  toDOM: (node) => {
    const delimiter = String(node.attrs.delimiter);
    const source =
      delimiter === "\\["
        ? `\\[\n${String(node.attrs.tex)}\n\\]`
        : `$$\n${String(node.attrs.tex)}\n$$`;
    return [
      "div",
      {
        "data-scient-markdown-display-math": "true",
        "data-delimiter": delimiter,
        "data-tex": String(node.attrs.tex),
      },
      source,
    ];
  },
};

const rawBlockSpec: NodeSpec = {
  attrs: {
    source: { default: "" },
    sourceId: SOURCE_ID_ATTR,
    sourceKind: { default: "unknown" },
  },
  group: "block",
  atom: true,
  selectable: true,
  defining: true,
  parseDOM: [
    {
      tag: "pre[data-scient-markdown-raw]",
      getAttrs: (element) => ({
        source: element.textContent ?? "",
        sourceKind: element.getAttribute("data-scient-markdown-kind") ?? "unknown",
      }),
    },
  ],
  toDOM: (node) => [
    "pre",
    {
      "data-scient-markdown-kind": String(node.attrs.sourceKind),
      "data-scient-markdown-raw": "true",
    },
    ["code", String(node.attrs.source)],
  ],
  toDebugString: (node) => `raw_block(${JSON.stringify(node.attrs.sourceKind)})`,
};

let nodes = defaultMarkdownParser.schema.spec.nodes.addBefore(
  "image",
  "inline_math",
  inlineMathSpec,
);
nodes = nodes.addBefore("image", "wiki_link", wikiLinkSpec);
nodes = nodes.addBefore("image", "citation", citationSpec);
nodes = nodes.addBefore("image", "result_value", resultValueSpec);
nodes = nodes.addBefore("image", "footnote_reference", footnoteReferenceSpec);
nodes = nodes.addBefore("image", "display_math", displayMathSpec);
nodes = nodes.addBefore("image", "footnote_definition", footnoteDefinitionSpec);
nodes = nodes.addBefore("image", "raw_block", rawBlockSpec);
const headingSpec = nodes.get("heading");
if (!headingSpec) throw new Error("Missing ProseMirror node spec 'heading'.");
// A heading holds the same inline content as a paragraph (math, citations,
// wiki links, footnote markers), except line breaks, which a Markdown heading
// cannot contain.
nodes = nodes.update("heading", {
  ...headingSpec,
  content:
    "(text | image | inline_math | wiki_link | citation | result_value | footnote_reference)*",
});
const imageSpec = nodes.get("image");
if (!imageSpec) throw new Error("Missing ProseMirror node spec 'image'.");
nodes = nodes.update("image", {
  ...imageSpec,
  attrs: { ...imageSpec.attrs, ...referenceAttributes },
});
const listItemSpec = nodes.get("list_item");
if (!listItemSpec) throw new Error("Missing ProseMirror node spec 'list_item'.");
nodes = nodes.update("list_item", {
  ...listItemSpec,
  attrs: { ...listItemSpec.attrs, taskChecked: { default: null } },
  parseDOM: [
    {
      tag: "li",
      getAttrs: (element) => {
        const checked = element.getAttribute("data-task-checked");
        return { taskChecked: checked === null ? null : checked === "true" };
      },
    },
  ],
  toDOM: (node) => [
    "li",
    {
      "data-task-checked":
        typeof node.attrs.taskChecked === "boolean" ? String(node.attrs.taskChecked) : null,
    },
    0,
  ],
});
const bulletListSpec = nodes.get("bullet_list");
if (!bulletListSpec) throw new Error("Missing ProseMirror node spec 'bullet_list'.");
nodes = nodes.update("bullet_list", {
  ...bulletListSpec,
  attrs: { ...bulletListSpec.attrs, bullet: { default: "*" } },
});
nodes = nodes.append(
  tableNodes({
    tableGroup: "block",
    cellContent: "inline*",
    cellAttributes: {
      alignment: {
        default: null,
        getFromDOM: (element) => element.getAttribute("data-alignment"),
        setDOMAttr: (value, attrs) => {
          if (typeof value === "string" && value.length > 0) attrs["data-alignment"] = value;
        },
      },
    },
  }),
);
const tableRowSpec = nodes.get("table_row");
if (!tableRowSpec) throw new Error("Missing ProseMirror node spec 'table_row'.");
// Inline cells are textblocks, which otherwise makes gapCursor treat the
// spaces between cells as places to type. A caret belongs inside a cell or
// outside the table, never directly in a row.
nodes = nodes.update("table_row", { ...tableRowSpec, allowGapCursor: false });
const codeBlockSpec = nodes.get("code_block");
if (!codeBlockSpec) throw new Error("Missing ProseMirror node spec 'code_block'.");
// Code is edited in its own editor, never through the outer caret: like an equation, it has a
// gap on each side for that caret, rather than its hidden text taking it.
nodes = nodes.update("code_block", { ...codeBlockSpec, createGapCursor: true });
for (const name of TOP_LEVEL_SOURCE_NODE_NAMES) {
  const spec = nodes.get(name);
  if (!spec) throw new Error(`Missing ProseMirror node spec '${name}'.`);
  nodes = nodes.update(name, {
    ...spec,
    attrs: {
      ...spec.attrs,
      sourceId: SOURCE_ID_ATTR,
      sourceCopyId: SOURCE_COPY_ID_ATTR,
    },
  });
}

// Direction belongs to a block. Tables share the existing wrapper convention;
// individual GFM cells do not acquire unpersistable direction attributes.
function withTextDirectionAttrs(
  name: "paragraph" | "heading" | "table",
  extraAttrs: (element: HTMLElement) => Record<string, unknown>,
): void {
  const spec = nodes.get(name);
  if (!spec) throw new Error(`Missing ProseMirror node spec '${name}'.`);
  nodes = nodes.update(name, {
    ...spec,
    attrs: { ...spec.attrs, dir: { default: null } },
    parseDOM: (spec.parseDOM ?? []).map((rule) => ({
      ...rule,
      getAttrs: (element: HTMLElement) => ({
        ...rule.getAttrs?.(element),
        ...extraAttrs(element),
        dir: ["ltr", "rtl"].includes(element.getAttribute("dir") ?? "")
          ? element.getAttribute("dir")
          : null,
      }),
    })),
    toDOM: (node) => {
      const dom: DOMOutputSpec = spec.toDOM ? spec.toDOM(node) : [name, 0];
      if (typeof node.attrs.dir !== "string") return dom;
      if (!Array.isArray(dom) || typeof dom[0] !== "string") return dom;

      const [tag, second, ...rest] = dom;
      const secondIsAttrs =
        second === null ||
        (typeof second === "object" &&
          second !== null &&
          !Array.isArray(second) &&
          !("nodeType" in second) &&
          !("dom" in second));
      if (secondIsAttrs) {
        return [tag, { ...second, dir: node.attrs.dir }, ...rest] as DOMOutputSpec;
      }

      // A node spec such as ["p", 0] has no attributes object; its second
      // item is the content hole. Insert attributes before it and preserve the
      // hole so changing direction cannot hide the node's text.
      return [
        tag,
        { dir: node.attrs.dir },
        ...(second === undefined ? [] : [second]),
        ...rest,
      ] as DOMOutputSpec;
    },
  });
}

withTextDirectionAttrs("paragraph", () => ({}));
withTextDirectionAttrs("heading", (element) => ({
  level: Number(element.tagName.slice(1)),
}));
withTextDirectionAttrs("table", () => ({}));

const linkSpec = defaultMarkdownParser.schema.spec.marks.get("link");
if (!linkSpec) throw new Error("Missing ProseMirror mark spec 'link'.");
export const scientMarkdownSchema: Schema = new Schema({
  nodes,
  marks: defaultMarkdownParser.schema.spec.marks
    .remove("link")
    .update("code", {
      ...defaultMarkdownParser.schema.spec.marks.get("code"),
      excludes: ["code", ...CODE_FREE_MARKS].join(" "),
    })
    .addBefore("code", "strike", strikeSpec)
    // Rank sets nesting: a link stays whole, size and font tags go outside every other style, and
    // the other HTML tags outside bold, italic and strike, so a `**`, `*` or `~~` never touches a
    // tag inside a word (CommonMark misreads it there).
    .addToStart("small_caps", smallCapsSpec)
    .addToStart("superscript", superscriptSpec)
    .addToStart("subscript", subscriptSpec)
    .addToStart("underline", underlineSpec)
    .addToStart("font_family", fontFamilySpec)
    .addToStart("font_size", fontSizeSpec)
    .addToStart("link", { ...linkSpec, attrs: { ...linkSpec.attrs, ...referenceAttributes } }),
} satisfies SchemaSpec);

function tableAlignment(token: { readonly attrGet: (name: string) => string | null }): {
  readonly alignment: string | null;
} {
  const style = token.attrGet("style") ?? "";
  const match = /(?:^|;)\s*text-align\s*:\s*(left|center|right)\s*(?:;|$)/iu.exec(style);
  return { alignment: match?.[1]?.toLowerCase() ?? null };
}

function listIsTight(
  tokens: ReadonlyArray<{ readonly type: string; readonly hidden: boolean }>,
  index: number,
) {
  for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
    const token = tokens[cursor];
    if (token?.type !== "list_item_open") return token?.hidden ?? false;
  }
  return false;
}

const gfmTokenizer = MarkdownIt("commonmark", {
  html: false,
  linkify: true,
  ...MARKDOWN_NESTING,
}).enable(["linkify", "strikethrough", "table"]);
// GFM autolinks protocol URLs, email addresses, and `www.` links, but does not
// treat every domain-like filename (for example `file.md`) as a link. Keep the
// editor on that narrower contract so saving literal Markdown cannot acquire an
// unrelated link mark when the document is reopened.
gfmTokenizer.linkify.set({ fuzzyLink: false }).add("www.", {
  validate(text, position, linkify) {
    const httpPrefix = "http://www.";
    const matchedLength = linkify.testSchemaAt(
      `${httpPrefix}${text.slice(position)}`,
      "http:",
      "http:".length,
    );
    return matchedLength > 0 ? matchedLength - "//www.".length : 0;
  },
  normalize(match) {
    match.url = `http://${match.url}`;
  },
});
preserveMarkdownReferences(gfmTokenizer);

const backslashMathSpanCache = new WeakMap<object, ReadonlyMap<number, ScientBackslashMathSpan>>();

function backslashMathSpanAt(state: { readonly pos: number; readonly src: string }) {
  let spans = backslashMathSpanCache.get(state);
  if (!spans) {
    spans = new Map(findScientBackslashMathSpans(state.src).map((span) => [span.start, span]));
    backslashMathSpanCache.set(state, spans);
  }
  return spans.get(state.pos);
}

// Recognize only this inert Markdown line-break form, not arbitrary HTML.
gfmTokenizer.inline.ruler.before("html_inline", "scient_hard_break", (state, silent) => {
  const match = /^<br\s*\/?\s*>/iu.exec(state.src.slice(state.pos));
  if (!match) return false;
  if (!silent) state.push("hardbreak", "br", 0);
  state.pos += match[0].length;
  return true;
});

/**
 * Offset of `close` at the top level of `src[from, state.posMax)`, or -1. Every other inline
 * rule skips its whole span, so a tag inside math, code, a link or a nested pair is not seen.
 */
function styleTagCloseOffset(state: StateInline, from: number, close: string): number {
  const start = state.pos;
  state.pos = from;
  let found = -1;
  while (state.pos < state.posMax) {
    if (state.src.startsWith(close, state.pos) && state.pos + close.length <= state.posMax) {
      found = state.pos;
      break;
    }
    state.md.inline.skipToken(state);
  }
  state.pos = start;
  return found;
}

// HTML is disabled, so only the exact style tags the package lists are read here: font spans,
// `<u>`, `<sub>`, `<sup>` and the small caps span. Each pair is reported in `env.styleTags`, for
// the projection to check against the source ledger, which decides which pairs are faithful.
// Tokenizing the content between the tags guarantees every open token its close.
gfmTokenizer.inline.ruler.before("html_inline", "scient_style_tag", (state, silent) => {
  const tag = readMarkdownStyleTagOpen(state.src, state.pos, state.posMax);
  if (tag === null) return false;
  const contentStart = state.pos + tag.open.length;
  const contentEnd = styleTagCloseOffset(state, contentStart, tag.close);
  if (contentEnd < 0) return false;
  if (!silent) {
    const content = state.src.slice(contentStart, contentEnd);
    state.env.styleTags?.push(markdownStyleTagPairKey(tag.open, content));
    const open = state.push(`${tag.mark}_open`, "", 1);
    open.meta = parseMarkdownFontSpanOpen(tag.open);
    const oldMax = state.posMax;
    state.pos = contentStart;
    state.posMax = contentEnd;
    state.md.inline.tokenize(state);
    state.posMax = oldMax;
    state.push(`${tag.mark}_close`, "", -1);
  }
  state.pos = contentEnd + tag.close.length;
  return true;
});

// TeX-style delimiters are source syntax, not preprocessing. Recognizing them
// here keeps the file bytes and ProseMirror positions aligned while sharing the
// same code/HTML exclusions as the established Markdown preview.
gfmTokenizer.inline.ruler.before("escape", "scient_backslash_math", (state, silent) => {
  const span = backslashMathSpanAt(state);
  if (!span) return false;
  if (!silent) {
    const token = state.push("scient_inline_math", "math", 0);
    token.content = span.content;
    token.meta = { delimiter: span.delimiter, display: span.delimiter === "\\[" };
  }
  state.pos = span.end;
  return true;
});

gfmTokenizer.inline.ruler.before("link", "scient_footnote_reference", (state, silent) => {
  const start = state.pos;
  if (state.src.slice(start, start + 2) !== "[^") return false;
  const end = state.src.indexOf("]", start + 2);
  if (end < 0) return false;
  const label = state.src.slice(start + 2, end).trim();
  if (label.length === 0 || /\s/u.test(label) || label.includes("[") || label.includes("]")) {
    return false;
  }
  if (!silent) {
    const token = state.push("scient_footnote_reference", "sup", 0);
    token.meta = { label };
  }
  state.pos = end + 1;
  return true;
});

// A linked result's value. Its figure form, `[![alt](src)](scient-result:…)`, stays an ordinary
// linked image so every image feature keeps working.
gfmTokenizer.inline.ruler.before(
  "scient_footnote_reference",
  "scient_result_value",
  (state, silent) => {
    const start = state.pos;
    if (state.src[start] !== "[" || state.src[start + 1] === "!") return false;
    const labelEnd = state.md.helpers.parseLinkLabel(state, start, true);
    if (labelEnd < 0 || state.src[labelEnd + 1] !== "(") return false;
    if (!state.src.startsWith(RESULT_PROTOCOL, labelEnd + 2)) return false;
    const destination = state.md.helpers.parseLinkDestination(
      state.src,
      labelEnd + 2,
      state.posMax,
    );
    if (!destination.ok || state.src[destination.pos] !== ")") return false;
    if (parseResultTarget(destination.str) === null) return false;
    if (!silent) {
      const token = state.push("scient_result_value", "span", 0);
      token.meta = {
        target: destination.str,
        text: unescapeMarkdownLabel(state.src.slice(start + 1, labelEnd)),
      };
    }
    state.pos = destination.pos + 1;
    return true;
  },
);

gfmTokenizer.inline.ruler.before("link", "scient_citation", (state, silent) => {
  const start = state.pos;
  if (state.src[start] !== "[") return false;
  const end = state.src.indexOf("]", start + 1);
  if (end < 0) return false;
  // Let ordinary inline/reference links containing citation-like text reach
  // Markdown's link tokenizer instead of consuming only their label.
  if (state.src[end + 1] === "(" || state.src[end + 1] === "[") return false;
  const source = state.src.slice(start + 1, end).trim();
  if (!/(?:^|[;\s])-?@[\p{L}\p{N}_:.#-]+/u.test(source)) return false;
  if (!silent) {
    const token = state.push("scient_citation", "span", 0);
    token.meta = { source };
  }
  state.pos = end + 1;
  return true;
});

gfmTokenizer.inline.ruler.before("link", "scient_wiki_link", (state, silent) => {
  const start = state.pos;
  if (state.src.slice(start, start + 2) !== "[[") return false;
  const end = state.src.indexOf("]]", start + 2);
  if (end < 0) return false;
  const inner = state.src.slice(start + 2, end).trim();
  if (inner.length === 0 || inner.includes("\n")) return false;
  const separator = inner.indexOf("|");
  const target = (separator < 0 ? inner : inner.slice(0, separator)).trim();
  const label = separator < 0 ? null : inner.slice(separator + 1).trim();
  if (target.length === 0 || label === "") return false;
  if (!silent) {
    const token = state.push("scient_wiki_link", "span", 0);
    token.meta = { label, target };
  }
  state.pos = end + 2;
  return true;
});

gfmTokenizer.inline.ruler.after("escape", "scient_inline_math", (state, silent) => {
  const start = state.pos;
  if (state.src[start] !== "$" || state.src[start + 1] === "$") return false;
  const previous = start > 0 ? state.src[start - 1] : "";
  if (previous && /[\p{L}\p{N}$]/u.test(previous)) return false;
  let end = start + 1;
  while (end < state.posMax) {
    if (state.src[end] === "$" && state.src[end - 1] !== "\\") break;
    end += 1;
  }
  if (end >= state.posMax) return false;
  const tex = state.src.slice(start + 1, end);
  if (!isPlausibleScientSingleDollarTex(tex)) return false;
  if (isScientShellConcatenation(tex, state.src[end + 1])) return false;
  if (!silent) {
    const token = state.push("scient_inline_math", "math", 0);
    token.content = tex;
  }
  state.pos = end + 1;
  return true;
});

// Content past the nesting limit is dropped without a token, so a container that reaches it is
// reported in `env.nestedTooDeep`, for the projection to keep the block as source.
gfmTokenizer.core.ruler.after("block", "scient_nesting_limit", (state) => {
  if (
    state.tokens.some(
      ({ type, level }) =>
        level + 1 >= MARKDOWN_NESTING.maxNesting &&
        (type === "list_item_open" || type === "blockquote_open"),
    )
  )
    state.env.nestedTooDeep = true;
});

gfmTokenizer.core.ruler.after("inline", "scient_task_lists", (state) => {
  for (let index = 0; index < state.tokens.length; index += 1) {
    const listItem = state.tokens[index];
    if (listItem?.type !== "list_item_open") continue;
    // As in GFM, only a paragraph that opens the item: not a nested list's, a quote's or a later one.
    if (state.tokens[index + 1]?.type !== "paragraph_open") continue;
    const inline = state.tokens[index + 2];
    if (inline?.type !== "inline") continue;
    const match = /^\[([ xX])\](?:\s+|$)/u.exec(inline.content);
    const firstChild = inline.children?.[0];
    if (!match || firstChild?.type !== "text" || !firstChild.content.startsWith(match[0])) {
      continue;
    }
    listItem.meta = { ...listItem.meta, scientTaskChecked: match[1]?.toLowerCase() === "x" };
    inline.content = inline.content.slice(match[0].length);
    firstChild.content = firstChild.content.slice(match[0].length);
  }
});

// Text-direction convention: the only interoperable Markdown form is the HTML
// wrapper the serializer emits (`<div dir="rtl">` ... `</div>` blocks). The
// tokenizer keeps HTML disabled, so these lines arrive as literal paragraph
// text and are rewritten here into attributes on the enclosed blocks.
gfmTokenizer.core.ruler.after("scient_task_lists", "scient_direction_divs", (state) => {
  let pendingDir: string | null = null;
  const kept: typeof state.tokens = [];
  for (let index = 0; index < state.tokens.length; index += 1) {
    const token = state.tokens[index];
    if (!token) continue;
    const inline = state.tokens[index + 1];
    if (token.type === "paragraph_open" && inline?.type === "inline") {
      const content = inline.content.trim();
      const openMatch = /^<div dir="(ltr|rtl|auto)">$/u.exec(content);
      if (openMatch) {
        pendingDir = openMatch[1] === "auto" || openMatch[1] === undefined ? null : openMatch[1];
        index += 2;
        continue;
      }
      if (/^<\/div>$/u.test(content)) {
        pendingDir = null;
        index += 2;
        continue;
      }
    }
    if (
      pendingDir !== null &&
      (token.type === "paragraph_open" ||
        token.type === "heading_open" ||
        token.type === "table_open")
    ) {
      token.attrSet("data-scient-dir", pendingDir);
    }
    kept.push(token);
  }
  state.tokens = kept;
});

function imageAlternativeText(tokens: ReadonlyArray<Token>): string {
  return tokens
    .map((token) => {
      if (token.children) return imageAlternativeText(token.children);
      if (token.type === "softbreak" || token.type === "hardbreak") return "\n";
      if (token.type === "scient_wiki_link") return token.meta.label ?? token.meta.target;
      if (token.type === "scient_footnote_reference") return `[^${token.meta.label}]`;
      if (token.type === "scient_citation") return `[${token.meta.source}]`;
      if (token.type === "scient_result_value") return token.meta.text;
      // Formatting delimiters have empty content. Text, escapes, entities,
      // inline code and math each contribute their complete readable content.
      return token.content;
    })
    .join("");
}

export const scientMarkdownParser = new MarkdownParser(scientMarkdownSchema, gfmTokenizer, {
  ...defaultMarkdownParser.tokens,
  link: {
    mark: "link",
    getAttrs: (token) => ({
      href: token.attrGet("href"),
      title: token.attrGet("title") || null,
      ...parsedReferenceAttributes(token, "href"),
    }),
  },
  image: {
    node: "image",
    getAttrs: (token) => ({
      src: token.attrGet("src"),
      title: token.attrGet("title") || null,
      alt: imageAlternativeText(token.children ?? []) || null,
      ...parsedReferenceAttributes(token, "src"),
    }),
  },
  paragraph: {
    block: "paragraph",
    getAttrs: (token) => ({ dir: token.attrGet("data-scient-dir") }),
  },
  heading: {
    block: "heading",
    getAttrs: (token) => ({
      level: Number(token.tag.slice(1)),
      dir: token.attrGet("data-scient-dir"),
    }),
  },
  table: { block: "table", getAttrs: (token) => ({ dir: token.attrGet("data-scient-dir") }) },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "table_row" },
  th: { block: "table_header", getAttrs: tableAlignment },
  td: { block: "table_cell", getAttrs: tableAlignment },
  bullet_list: {
    block: "bullet_list",
    getAttrs: (token, tokens, index) => ({
      bullet: token.markup || "*",
      tight: listIsTight(tokens, index),
    }),
  },
  list_item: {
    block: "list_item",
    getAttrs: (token) => ({
      taskChecked:
        typeof token.meta?.scientTaskChecked === "boolean" ? token.meta.scientTaskChecked : null,
    }),
  },
  s: { mark: "strike" },
  underline: { mark: "underline" },
  subscript: { mark: "subscript" },
  superscript: { mark: "superscript" },
  small_caps: { mark: "small_caps" },
  font_size: { mark: "font_size", getAttrs: (token) => ({ size: token.meta.size }) },
  font_family: { mark: "font_family", getAttrs: (token) => ({ family: token.meta.family }) },
  scient_inline_math: {
    node: "inline_math",
    getAttrs: (token) => ({
      tex: token.content,
      delimiter: token.meta?.delimiter ?? "$",
      display: token.meta?.display === true,
    }),
  },
  scient_wiki_link: {
    node: "wiki_link",
    getAttrs: (token) => token.meta,
  },
  scient_citation: {
    node: "citation",
    getAttrs: (token) => token.meta,
  },
  scient_result_value: {
    node: "result_value",
    getAttrs: (token) => token.meta,
  },
  scient_footnote_reference: {
    node: "footnote_reference",
    getAttrs: (token) => token.meta,
  },
});

function tableCellMarkdown(cell: ProseMirrorNode): string {
  const paragraphType = scientMarkdownSchema.nodes.paragraph;
  if (!paragraphType) throw new Error("Scient Markdown schema is missing paragraph.");
  const paragraph = paragraphType.create(null, cell.content);
  const document = scientMarkdownSchema.topNodeType.createAndFill(null, [paragraph]);
  if (!document) throw new Error("Unable to serialize a Markdown table cell.");
  return (
    tableCellSerializer
      .serialize(document)
      // Literal line endings in a cell must not create a new Markdown table row.
      .replace(/\r/gu, "&#13;")
      .replace(/\n/gu, "&#10;")
      .replace(
        /(\\*)\|/gu,
        (_match, escapes: string) => `${escapes}${escapes.length % 2 === 0 ? "\\" : ""}|`,
      )
      .replace(/^ +| +$/gu, (spaces) => "&#32;".repeat(spaces.length))
  );
}

function tableDelimiter(alignment: unknown): string {
  switch (alignment) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

function tableMarkdown(table: ProseMirrorNode): string {
  const rows: string[] = [];
  table.forEach((row, _rowOffset, rowIndex) => {
    const cells: string[] = [];
    const delimiters: string[] = [];
    row.forEach((cell) => {
      cells.push(tableCellMarkdown(cell));
      delimiters.push(tableDelimiter(cell.attrs.alignment));
    });
    rows.push(`| ${cells.join(" | ")} |`);
    if (rowIndex === 0) rows.push(`| ${delimiters.join(" | ")} |`);
  });
  return rows.join("\n");
}

function blockWithDirection(
  state: MarkdownSerializerState,
  node: ProseMirrorNode,
  render: () => void,
): void {
  const dir = node.attrs.dir;
  if (typeof dir !== "string") {
    render();
    return;
  }
  state.write(`<div dir="${dir}">`);
  state.closeBlock(node);
  render();
  state.closeBlock(node);
  state.write("</div>");
  state.closeBlock(node);
}

export const scientMarkdownSerializer = new ScientMarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    image: (state, node, parent, index) => {
      const label = retainedReferenceLabel(node.attrs, "src");
      if (label === null) defaultMarkdownSerializer.nodes.image?.(state, node, parent, index);
      else state.write(`![${state.esc(node.attrs.alt || "")}][${label}]`);
    },
    text: (state, node, parent, index) => {
      const text = node.text!;
      // Preserve a separate whitespace run at a mark boundary, and indentation after a break.
      const isolated = parent.childCount > 1 && /^[ \t]+$/u.test(text);
      const lead =
        (index === 0 && isolated) ||
        (index > 0 && parent.child(index - 1).type.name === "hard_break")
          ? (/^[ \t]+/u.exec(text)?.[0] ?? "")
          : "";
      const rest = text.slice(lead.length);
      const tail = isolated && index === parent.childCount - 1 ? rest : "";
      if (!lead && !tail) {
        defaultMarkdownSerializer.nodes.text!(state, node, parent, index);
        return;
      }
      const entities = (spaces: string) => spaces.replaceAll(" ", "&#32;").replaceAll("\t", "&#9;");
      if (lead) state.write(entities(lead));
      if (rest.length > tail.length) state.text(rest.slice(0, rest.length - tail.length));
      if (tail) state.write(entities(tail));
    },
    paragraph: (state, node, parent, index) => {
      blockWithDirection(state, node, () => {
        defaultMarkdownSerializer.nodes.paragraph?.(state, node, parent, index);
      });
    },
    heading: (state, node, parent, index) => {
      blockWithDirection(state, node, () => {
        defaultMarkdownSerializer.nodes.heading?.(state, node, parent, index);
      });
    },
    code_block: (state, node) => {
      const params = typeof node.attrs.params === "string" ? node.attrs.params : "";
      // A backtick fence cannot carry an info string that contains a backtick.
      const marker = params.includes("`") ? "~" : "`";
      // A loop, not Math.max(...runs): a long block can hold more runs than
      // a call accepts arguments.
      let length = 3;
      for (const run of node.textContent.match(marker === "`" ? /`{3,}/gu : /~{3,}/gu) ?? []) {
        length = Math.max(length, run.length + 1);
      }
      const fence = marker.repeat(length);
      state.write(`${fence}${params}\n`);
      state.text(node.textContent, false);
      state.write("\n");
      state.write(fence);
      state.closeBlock(node);
    },
    raw_block: (state, node) => state.write(String(node.attrs.source)),
    wiki_link: (state, node) => {
      const target = String(node.attrs.target);
      const label = typeof node.attrs.label === "string" ? `|${node.attrs.label}` : "";
      state.write(`[[${target}${label}]]`);
    },
    citation: (state, node) => state.write(`[${String(node.attrs.source)}]`),
    result_value: (state, node) =>
      state.write(
        `[${escapeMarkdownLabel(String(node.attrs.text))}](${String(node.attrs.target)})`,
      ),
    footnote_reference: (state, node) => state.write(`[^${String(node.attrs.label)}]`),
    footnote_definition: (state, node) => {
      state.write(String(node.attrs.source));
      state.closeBlock(node);
    },
    inline_math: (state, node) => {
      const delimiter = String(node.attrs.delimiter);
      if (delimiter === "\\(") state.text(`\\(${String(node.attrs.tex)}\\)`, false);
      else if (delimiter === "\\[") state.text(`\\[${String(node.attrs.tex)}\\]`, false);
      else state.text(`$${String(node.attrs.tex)}$`, false);
    },
    display_math: (state, node) => {
      const delimiter = String(node.attrs.delimiter);
      state.write(
        delimiter === "\\["
          ? `\\[\n${String(node.attrs.tex)}\n\\]`
          : `$$\n${String(node.attrs.tex)}\n$$`,
      );
      state.closeBlock(node);
    },
    table: (state, node) => {
      blockWithDirection(state, node, () => {
        // Prefix every row with the surrounding list/quote delimiter.
        state.text(tableMarkdown(node), false);
        state.closeBlock(node);
      });
    },
    // These are consumed by the table serializer and cannot be reached as
    // standalone document blocks, but strict mode requires named handlers.
    list_item: (state, node) => {
      if (typeof node.attrs.taskChecked === "boolean") {
        state.write(node.attrs.taskChecked ? "[x] " : "[ ] ");
      }
      state.renderContent(node);
    },
    table_row: () => undefined,
    table_cell: () => undefined,
    table_header: () => undefined,
  },
  {
    ...defaultMarkdownSerializer.marks,
    link: {
      mixable: true,
      open: (state, mark, parent, index) => {
        if (retainedReferenceLabel(mark.attrs, "href") !== null) {
          return "[";
        }
        const open = defaultMarkdownSerializer.marks.link!.open;
        return typeof open === "string" ? open : open(state, mark, parent, index);
      },
      close: (state, mark, parent, index) => {
        const label = retainedReferenceLabel(mark.attrs, "href");
        if (label !== null) {
          return `][${label}]`;
        }
        const close = defaultMarkdownSerializer.marks.link!.close;
        return typeof close === "string" ? close : close(state, mark, parent, index);
      },
    },
    font_size: {
      open: (_state, mark) => markdownFontSpanOpen({ size: mark.attrs.size as number }),
      close: MARKDOWN_FONT_SPAN_CLOSE,
      expelEnclosingWhitespace: true,
    },
    font_family: {
      open: (_state, mark) => markdownFontSpanOpen({ family: String(mark.attrs.family) }),
      close: MARKDOWN_FONT_SPAN_CLOSE,
      expelEnclosingWhitespace: true,
    },
    strike: {
      close: "~~",
      expelEnclosingWhitespace: true,
      mixable: true,
      open: "~~",
    },
    ...Object.fromEntries(
      Object.entries(MARKDOWN_STYLE_TAGS).map(([name, tag]) => [
        name,
        // Not mixable: the writer would reorder them inside the delimiters already open. A tag can
        // hold a space at its edge, so a space written inside one stays there.
        { open: tag.open, close: tag.close },
      ]),
    ),
  },
  { escapeExtraCharacters: /[<&$]/gu },
);

const tableCellSerializer = new ScientMarkdownSerializer(
  {
    ...scientMarkdownSerializer.nodes,
    hard_break: (state) => state.write("<br>"),
  },
  scientMarkdownSerializer.marks,
  { escapeExtraCharacters: /[<&$]/gu },
);

export function withMarkdownSourceId(node: ProseMirrorNode, sourceId: string): ProseMirrorNode {
  return node.type.create({ ...node.attrs, sourceId }, node.content, node.marks);
}
