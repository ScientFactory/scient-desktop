import type { Node as ProseMirrorNode } from "prosemirror-model";

import {
  canWriteMarkdownDocumentFont,
  readMarkdownDocumentFont,
  type MarkdownDocumentFont,
} from "../documentFont";
import { isLeadingFrontMatter } from "./blocks";

interface FrontMatterFont {
  readonly font: MarkdownDocumentFont;
  readonly editable: boolean;
}

const NO_FRONT_MATTER: FrontMatterFont = {
  font: readMarkdownDocumentFont(null),
  editable: true,
};

// Nodes never change, and an edit elsewhere keeps the block's node, so its YAML isn't parsed again.
const fontByBlock = new WeakMap<ProseMirrorNode, FrontMatterFont>();

/** The leading YAML or TOML front matter block, if the document starts with one. */
export function leadingFrontMatter(doc: ProseMirrorNode): ProseMirrorNode | null {
  const first = doc.firstChild;
  return isLeadingFrontMatter(first) ? first : null;
}

function frontMatterFont(doc: ProseMirrorNode): FrontMatterFont {
  const block = leadingFrontMatter(doc);
  if (block === null) return NO_FRONT_MATTER;
  const known = fontByBlock.get(block);
  if (known) return known;
  const source = String(block.attrs.source);
  const read = {
    font: readMarkdownDocumentFont(source),
    editable: block.attrs.sourceKind === "yaml" && canWriteMarkdownDocumentFont(source),
  };
  fontByBlock.set(block, read);
  return read;
}

export function documentFontOf(doc: ProseMirrorNode): MarkdownDocumentFont {
  return frontMatterFont(doc).font;
}

/** Whether the document's front matter can carry font keys (none yet, or YAML). */
export function documentFontEditable(doc: ProseMirrorNode): boolean {
  return frontMatterFont(doc).editable;
}
