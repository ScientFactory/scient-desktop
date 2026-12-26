import type { Nodes, Parent, RootContent } from "mdast";
import { detachedSourceText } from "@scientfactory/scient-document";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { readMarkdownStyleTags } from "./styleTags.ts";
import type { MarkdownSourceBlock, MarkdownSourceTextSpan } from "./sourceLedger.ts";

function requiredOffset(
  position: { readonly offset?: number | undefined } | undefined,
  side: "start" | "end",
): number {
  const offset = position?.offset;
  if (typeof offset !== "number") {
    throw new Error(`Markdown parser did not provide a ${side} source offset.`);
  }
  return offset;
}

interface MdastValueNode {
  readonly type: string;
  readonly value?: unknown;
  readonly children?: ReadonlyArray<MdastValueNode> | undefined;
  readonly position?:
    | {
        readonly start?: { readonly offset?: number | undefined } | undefined;
        readonly end?: { readonly offset?: number | undefined } | undefined;
      }
    | undefined;
}

const LOGICAL_VALUE_NODE_KINDS = new Set(["code", "inlineCode", "text"]);

const CONTAINER_NODE_KINDS = new Set(["blockquote", "list", "listItem", "footnoteDefinition"]);

/** A `<div dir>` / `</div>` line pair inside a container, which the editor reads as direction. */
const DIRECTION_WRAPPER_KIND = "directionWrapper";

function isDirectionWrapperLine(node: MdastValueNode): "open" | "close" | null {
  if (node.type !== "html" || typeof node.value !== "string") return null;
  const value = node.value.trim();
  if (DIRECTION_OPEN_PATTERN.test(value)) return "open";
  return value === DIRECTION_CLOSE_TEXT ? "close" : null;
}

const DIRECTABLE_KINDS = new Set(["heading", "paragraph", "table"]);

/**
 * Indexes of wrapper lines that form a supported region: an opening line, one
 * paragraph, heading or table, then a closing line. Any other arrangement
 * (reversed, unbalanced, nested, or around a block that has no direction)
 * stays HTML, so the container keeps its exact source.
 */
function directionWrapperIndexes(children: ReadonlyArray<MdastValueNode>): Set<number> {
  const indexes = new Set<number>();
  for (let index = 0; index < children.length; index += 1) {
    const open = children[index];
    const inner = children[index + 1];
    const close = children[index + 2];
    if (!open || !inner || !close || isDirectionWrapperLine(open) !== "open") continue;
    if (isDirectionWrapperLine(close) !== "close" || !DIRECTABLE_KINDS.has(inner.type)) continue;
    indexes.add(index);
    indexes.add(index + 2);
    index += 2;
  }
  return indexes;
}

const PHRASING_NODE_KINDS = new Set(["paragraph", "heading", "tableCell"]);

function phrasingNodes(node: MdastValueNode): MdastValueNode[] {
  if (PHRASING_NODE_KINDS.has(node.type)) return [node];
  return node.children?.flatMap(phrasingNodes) ?? [];
}

function nestedBlockKinds(node: MdastValueNode, styleTags: ReadonlySet<unknown>): string[] {
  const kinds = new Set<string>();
  // Inline HTML inside a nested paragraph, heading or table is source the
  // rich document shows as literal text, except recognised style tags;
  // report it like an HTML block.
  const visitInline = (parent: MdastValueNode): void => {
    for (const child of parent.children ?? []) {
      if (child.type === "html" && !styleTags.has(child)) kinds.add(child.type);
      visitInline(child);
    }
  };
  const visit = (container: MdastValueNode): void => {
    if (!CONTAINER_NODE_KINDS.has(container.type)) return;
    const children = container.children ?? [];
    const wrapperIndexes = directionWrapperIndexes(children);
    children.forEach((child, index) => {
      kinds.add(wrapperIndexes.has(index) ? DIRECTION_WRAPPER_KIND : child.type);
      if (CONTAINER_NODE_KINDS.has(child.type)) visit(child);
      else visitInline(child);
    });
  };
  visit(node);
  return [...kinds];
}

const CONTEXT_NODE_KINDS = new Set(["definition", "footnoteDefinition", "yaml", "toml", "html"]);

function contextSources(node: MdastValueNode, source: string, parserOffset: number): string[] {
  if (CONTEXT_NODE_KINDS.has(node.type)) {
    return [
      detachedSourceText(
        source.slice(
          requiredOffset(node.position?.start, "start") + parserOffset,
          requiredOffset(node.position?.end, "end") + parserOffset,
        ),
      ),
    ];
  }
  return node.children?.flatMap((child) => contextSources(child, source, parserOffset)) ?? [];
}

function markdownLogicalText(
  node: MdastValueNode,
  source: string,
  parserOffset: number,
): {
  readonly logicalText: string;
  readonly textSpans: ReadonlyArray<MarkdownSourceTextSpan>;
} {
  let logicalText = "";
  const textSpans: MarkdownSourceTextSpan[] = [];
  const visit = (current: MdastValueNode): void => {
    if (LOGICAL_VALUE_NODE_KINDS.has(current.type) && typeof current.value === "string") {
      const value = current.type === "text" ? current.value.replace(/\r\n/gu, "\n") : current.value;
      const textStart = logicalText.length;
      logicalText += value;
      const textEnd = logicalText.length;
      const parsedStart = current.position?.start?.offset;
      const parsedEnd = current.position?.end?.offset;
      if (typeof parsedStart === "number" && typeof parsedEnd === "number") {
        const sourceStart = parsedStart + parserOffset;
        const sourceEnd = parsedEnd + parserOffset;
        const sourceValue = source.slice(sourceStart, sourceEnd);
        if (
          current.type === "text" &&
          sourceValue !== value &&
          sourceValue.replace(/\r\n/gu, "\n") === value
        ) {
          // mdast normalizes CRLF to LF inside text values. Keep the visible
          // offsets aligned while exposing each ordinary text run as a direct
          // source span; the newline itself remains intentionally non-direct.
          let sourceOffset = 0;
          let logicalOffset = textStart;
          for (const part of sourceValue.split(/(\r\n)/gu)) {
            if (part.length === 0) continue;
            const normalized = part === "\r\n" ? "\n" : part;
            textSpans.push({
              textStart: logicalOffset,
              textEnd: logicalOffset + normalized.length,
              sourceStart: sourceStart + sourceOffset,
              sourceEnd: sourceStart + sourceOffset + part.length,
              direct: part !== "\r\n",
            });
            logicalOffset += normalized.length;
            sourceOffset += part.length;
          }
          return;
        }
        textSpans.push({
          textStart,
          textEnd,
          sourceStart,
          sourceEnd,
          direct: current.type === "text" && sourceValue === value,
        });
      }
      return;
    }
    current.children?.forEach(visit);
  };
  visit(node);
  return { logicalText: detachedSourceText(logicalText), textSpans };
}

export const DIRECTION_OPEN_PATTERN = /^<div dir="(ltr|rtl|auto)">$/u;
export const DIRECTION_CLOSE_TEXT = "</div>";

/** Facts about one unmerged top-level block that the incremental ledger needs. */
export interface MarkdownSourceBlockFacts {
  /**
   * Link and footnote definitions the block declares, nested ones included. They change how
   * every other block's inline syntax parses, so the incremental ledger tracks them globally.
   */
  readonly definitions: ReadonlyArray<MarkdownDefinitionLabel>;
  readonly context: ReadonlyArray<string>;
  readonly direction: "open" | "close" | null;
}

export interface MarkdownDefinitionLabel {
  readonly kind: "link" | "footnote";
  /** Normalized identifier, as micromark compares labels. */
  readonly identifier: string;
  /** The label exactly as written, so a parse window can redeclare it. */
  readonly label: string;
  /** What a link definition points to; null for a footnote. */
  readonly target: MarkdownLinkTarget | null;
}

export interface MarkdownLinkTarget {
  readonly url: string;
  readonly title: string | null;
  /** Where the definition's opening bracket is, from the start of its top-level block. */
  readonly offset: number;
}

interface MdastDefinitionNode extends MdastValueNode {
  readonly identifier?: unknown;
  readonly label?: unknown;
  readonly url?: unknown;
  readonly title?: unknown;
}

/** `blockStart` is where the block starts in the parsed text. */
function definitionLabels(node: MdastValueNode, blockStart: number): MarkdownDefinitionLabel[] {
  const labels: MarkdownDefinitionLabel[] = [];
  const visit = (current: MdastDefinitionNode): void => {
    if (
      (current.type === "definition" || current.type === "footnoteDefinition") &&
      typeof current.identifier === "string" &&
      typeof current.label === "string"
    ) {
      labels.push({
        kind: current.type === "definition" ? "link" : "footnote",
        identifier: detachedSourceText(current.identifier),
        label: detachedSourceText(current.label),
        target:
          current.type === "definition"
            ? {
                url: detachedSourceText(String(current.url)),
                title: typeof current.title === "string" ? detachedSourceText(current.title) : null,
                offset: requiredOffset(current.position?.start, "start") - blockStart,
              }
            : null,
      });
    }
    current.children?.forEach(visit);
  };
  visit(node);
  return labels;
}

function directionLineOf(source: string): "open" | "close" | null {
  const trimmed = source.trim();
  if (DIRECTION_OPEN_PATTERN.test(trimmed)) return "open";
  return trimmed === DIRECTION_CLOSE_TEXT ? "close" : null;
}

const MICROMARK_OPTIONS = {
  extensions: [frontmatter(["yaml", "toml"]), gfm(), math()],
  mdastExtensions: [
    frontmatterFromMarkdown(["yaml", "toml"]),
    gfmFromMarkdown(),
    mathFromMarkdown(),
  ],
};
// Front matter exists only at the start of a file. A parse window that starts later must not
// read a thematic break pair as YAML.
const MICROMARK_BODY_OPTIONS = {
  extensions: [gfm(), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};

/** @internal Parse Markdown text into top-level mdast nodes. */
export function parseMarkdownRoot(text: string, atFileStart: boolean) {
  const root = fromMarkdown(text, atFileStart ? MICROMARK_OPTIONS : MICROMARK_BODY_OPTIONS);
  startHeadingsAfterDefinitions(root);
  return root;
}

/**
 * Link definitions and a setext heading can share one paragraph's lines. mdast starts the
 * heading where the definitions start, so the two overlap; its text starts on the line after
 * them, and so does the heading.
 */
function startHeadingsAfterDefinitions(parent: Parent): void {
  let previous: Nodes | undefined;
  for (const node of parent.children as Nodes[]) {
    const first = node.type === "heading" ? node.children[0]?.position?.start : undefined;
    if (
      first &&
      node.position &&
      previous?.type === "definition" &&
      previous.position &&
      node.position.start.offset! <= previous.position.start.offset! &&
      first.offset! >= previous.position.end.offset!
    ) {
      node.position.start = { ...first };
    }
    if (
      node.type === "blockquote" ||
      node.type === "list" ||
      node.type === "listItem" ||
      node.type === "footnoteDefinition"
    ) {
      startHeadingsAfterDefinitions(node);
    }
    previous = node;
  }
}

export interface MarkdownRawBlock {
  readonly block: MarkdownSourceBlock;
  readonly facts: MarkdownSourceBlockFacts;
}

/**
 * Map parser offsets to document offsets and reject blocks crossing the window edge.
 * Detach derived strings and, for incremental edits, the block text too. Otherwise a
 * small retained block can keep a whole draft alive.
 */
export function rawBlocksFromRoot(
  root: { readonly children: ReadonlyArray<RootContent> },
  source: string,
  offsetDelta: number,
  regionStart: number,
  regionEnd: number,
  idFor: (index: number, kind: RootContent["type"], start: number, contentEnd: number) => string,
  detachSource = false,
): MarkdownRawBlock[] | null {
  const own = detachSource ? detachedSourceText : (text: string) => text;
  const positioned: Array<{ node: RootContent; start: number; contentEnd: number }> = [];
  for (const node of root.children) {
    const start = requiredOffset(node.position?.start, "start") + offsetDelta;
    const contentEnd = requiredOffset(node.position?.end, "end") + offsetDelta;
    if (start < regionStart || start >= regionEnd) continue;
    if (contentEnd > regionEnd) return null;
    positioned.push({ node, start, contentEnd });
  }
  const blocks: MarkdownRawBlock[] = [];
  for (let index = 0; index < positioned.length; index += 1) {
    const { node, start, contentEnd } = positioned[index]!;
    const end = positioned[index + 1]?.start ?? regionEnd;
    if (start > contentEnd || contentEnd > end) {
      throw new Error(`Invalid Markdown source range for top-level ${node.type} block.`);
    }
    const value = node as MdastValueNode;
    const text = markdownLogicalText(value, source, offsetDelta);
    const styleTags = readMarkdownStyleTags(phrasingNodes(value), (open, close) =>
      source.slice(
        requiredOffset(open.position?.end, "end") + offsetDelta,
        requiredOffset(close.position?.start, "start") + offsetDelta,
      ),
    );
    const blockSource = own(source.slice(start, contentEnd));
    blocks.push({
      block: {
        id: idFor(index, node.type, start, contentEnd),
        kind: node.type,
        start,
        contentEnd,
        end,
        source: blockSource,
        trailing: own(source.slice(contentEnd, end)),
        logicalText: text.logicalText,
        textSpans: text.textSpans,
        nestedBlockKinds: nestedBlockKinds(
          value,
          styleTags === "unreadable" ? new Set() : styleTags.tags,
        ),
        styleTags: styleTags === "unreadable" ? styleTags : styleTags.pairs.map(detachedSourceText),
      },
      facts: {
        definitions: definitionLabels(value, start - offsetDelta),
        context: contextSources(value, source, offsetDelta),
        direction: directionLineOf(blockSource),
      },
    });
  }
  return blocks;
}
