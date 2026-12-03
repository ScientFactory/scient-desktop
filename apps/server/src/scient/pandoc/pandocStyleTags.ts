/**
 * Word export of the Markdown character styles written as HTML: `<u>`, `<sub>`, `<sup>` and the
 * small caps span become Pandoc's own Underline, Subscript, Superscript and SmallCaps inlines
 * before raw HTML is stripped. Any other HTML is left for the strip.
 */
import {
  MARKDOWN_STYLE_TAGS,
  markdownStyleTagOfOpen,
  type MarkdownStyleTag,
} from "@scientfactory/scient-markdown";
import * as Predicate from "effect/Predicate";

import { rawHtmlInline, type PandocNode } from "./pandocAst.ts";

const PANDOC_STYLE_NODES: Readonly<Record<MarkdownStyleTag, string>> = {
  underline: "Underline",
  subscript: "Subscript",
  superscript: "Superscript",
  small_caps: "SmallCaps",
};

/** Index of the tag that closes the one opened at `open`, counting nested tags of that name. */
function closingIndex(inlines: Array<unknown>, open: number, tag: MarkdownStyleTag): number {
  const { name, close } = MARKDOWN_STYLE_TAGS[tag];
  const sameName = new RegExp(`^<${name}\\b`, "iu");
  let depth = 0;
  for (let index = open; index < inlines.length; index += 1) {
    const html = rawHtmlInline(inlines[index]);
    if (html === null) continue;
    if (html.toLowerCase() === close) depth -= 1;
    else if (sameName.test(html)) depth += 1;
    if (depth === 0) return index;
  }
  return -1;
}

function wrapStyleTags(inlines: Array<unknown>): void {
  for (let index = 0; index < inlines.length; index += 1) {
    const html = rawHtmlInline(inlines[index]);
    const tag = html === null ? null : markdownStyleTagOfOpen(html);
    if (tag === null) continue;
    const close = closingIndex(inlines, index, tag);
    if (close < 0) continue;
    const inner = inlines.slice(index + 1, close) as Array<PandocNode>;
    inlines.splice(index, close - index + 1, { t: PANDOC_STYLE_NODES[tag], c: inner });
  }
}

/** Replace each recognised style tag pair, at every depth, with the Pandoc inline it stands for. */
export function applyStyleTags(value: unknown): void {
  if (Array.isArray(value)) {
    wrapStyleTags(value);
    for (const item of value) applyStyleTags(item);
    return;
  }
  if (!Predicate.isObject(value)) return;
  for (const child of Object.values(value)) applyStyleTags(child);
}
