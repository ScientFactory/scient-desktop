import type { JSONContent } from "@tiptap/core";
import {
  applyDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import { Slice, type Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { latexSourceLineEnding } from "./latexBlockConversion";
import { latexLabelInventory, renameLatexLabel } from "./latexLabelAuthoring";
import { activeLatexSource } from "./latexLiteral";
import { ensureLatexPackages, newLatexCommandPackages } from "./latexPackages";
import { fixedMathGrid, subequationAlignment } from "./latexMathNumbering";
import { latexReadsAsMarked } from "./latexCarriedPieces";
import { latexPastedLink } from "./latexPastedLinks";
import {
  isLatexBodyDefinition,
  isLatexMovablePiece,
  isLatexRetainedPiece,
  isSupportedLatexInlineCommand,
  latexAuthoredHeadingSource,
  latexVisualNodeSignature,
  projectLatexVisualDocument,
  latexVisualMathSource,
  parseLatexVisualDisplayMath,
  parseLatexVisualMathSource,
  parseStructuredMathEnvironment,
  serializeLatexVisualBlock,
  type LatexVisualDocument,
  type LatexVisualMathAttributes,
} from "./latexVisualDocument";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import { latexDocumentBoundary } from "./latexSourceSyntax";
import { newMathSymbolPackages } from "./mathSymbols";

/** Give copied equations their own labels without redirecting references in the paper.
 * A cut or a replacement of the original equation keeps its key. */
export function latexEquationPasteSource(
  source: string,
  documentSource: string,
  setupSource: string,
  replaced: () => string,
): string {
  if (!source.includes("\\label") || !source.includes("\\begin")) return source;
  const incoming = latexLabelInventory(source);
  if (!incoming.targets.length || incoming.incomplete) return source;
  const destination = latexLabelInventory(documentSource);
  const defined = new Set(destination.targets.map(({ key }) => key));
  const conflicts = incoming.targets.filter(({ key, duplicate }) => !duplicate && defined.has(key));
  if (!conflicts.length) return source;

  const removed = new Set(latexLabelInventory(replaced()).targets.map(({ key }) => key));
  const reserved = new Set([...defined, ...destination.unresolved, ...incoming.unresolved]);
  for (const target of incoming.targets) reserved.add(target.key);
  if (setupSource !== documentSource) {
    const setup = latexLabelInventory(setupSource);
    for (const target of setup.targets) reserved.add(target.key);
    for (const key of setup.unresolved) reserved.add(key);
  }
  const { blocks } = projectLatexVisualDocument(source, 0, setupSource);
  let result = source;
  for (const { key, from, to } of conflicts) {
    if (removed.has(key) || source.slice(from, to) !== key) continue;
    const equation = blocks.find((block) => block.from <= from && to <= block.to);
    if (
      equation?.node.type !== "latexDisplayMath" ||
      !equation.node.attrs?.numberingSource ||
      equation.node.attrs.lockedSource
    )
      continue;
    let next = key + "-copy";
    for (let n = 2; reserved.has(next); n++) next = key + "-copy-" + n;
    const renamed = renameLatexLabel(result, key, next);
    if ("error" in renamed) return source;
    reserved.add(next);
    result = renamed.source;
  }
  return result;
}

/** A copied formula carries its whole source: wrapper arguments, labels and comments. */
export function latexMathNodeSource(
  attributes: Readonly<Record<string, unknown>>,
  display: boolean,
): string {
  return latexVisualMathSource(
    { ...attributes, tex: String(attributes.tex ?? "") } as LatexVisualMathAttributes,
    display,
  );
}

export function copiedMathFieldSource(
  attributes: LatexVisualMathAttributes,
  tex: string,
  display: boolean,
) {
  if (display && /^alignat\*?$/u.test(attributes.environment ?? "")) {
    const wrapper = attributes.numberingSource?.trim() ?? "";
    const grid = fixedMathGrid(subequationAlignment(wrapper)?.inner ?? wrapper);
    if (grid) return grid.head + "\n" + tex + "\n\\end{" + attributes.environment + "}";
    return latexVisualMathSource(
      { ...attributes, environment: "align*", numbering: null, numberingSource: null, tex },
      true,
    );
  }
  return latexVisualMathSource(
    { ...attributes, numbering: null, numberingSource: null, tex },
    display,
  );
}

export function latexMathClipboardSource(
  source: string,
): { readonly display: boolean; readonly attributes: LatexVisualMathAttributes } | null {
  const inline = parseLatexVisualMathSource(source, false);
  if (inline) return { display: false, attributes: inline };
  const display = parseLatexVisualDisplayMath(source);
  if (display) return { display: true, attributes: display };
  const structured = parseStructuredMathEnvironment(source);
  return structured ? { display: true, attributes: { tex: structured, wrapper: "bracket" } } : null;
}

/** A box, a declaration group or an exact-source piece: its wrapper or bytes are protected. */
function protectedSource(node: ProseMirrorNode): boolean {
  return protectedSourceNode(node.type.name, node.attrs);
}

function protectedSourceNode(
  name: string | undefined,
  attrs: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const layout = attrs?.layout as { readonly kind?: unknown } | null | undefined;
  return (
    name === "latexRawBlock" ||
    (name === "latexRichPreview" &&
      (["switch", "spacing"].includes(String(attrs?.kind)) ||
        (attrs?.kind === "documentCommand" && attrs.environment === "definition"))) ||
    (name === "latexScientific" && ["environment", "contentGroup"].includes(String(layout?.kind)))
  );
}

/** `$…$` as TeX would read it in typed prose: no space inside either dollar, no digit after. */
const COMPLETE_FORMULA = /(?<!\\)\$(?=\S)(?:[^$\\]|\\.)*?(?<=\S)\$(?!\d)/u;

/**
 * Pasted LaTeX as the destination reads it; null for ordinary text, including `plainText` (not
 * LaTeX) with no backslash or complete formula outside a comment, or a Windows path. Refused ("source") unless every byte would be
 * written back as it is and nothing in it needs an explicit edit (a piece, a definition, a box,
 * a layout switch or a block Visual keeps as source).
 */
export function latexClipboardContent(
  source: string,
  setupSource: string,
  plainText = false,
): JSONContent[] | "source" | null {
  if (!/[\\$]/u.test(source)) return null;
  // A backslash TeX would only meet inside a comment makes no LaTeX of the text: reading
  // it as LaTeX would hide everything after the percent sign.
  const read = plainText ? source.replace(/(?<!\\)%[^\r\n]*/gu, "") : source;
  if (plainText && !read.includes("\\") && !COMPLETE_FORMULA.test(read)) return null;
  // A Windows path from elsewhere is text, whatever its folder names spell in TeX.
  if (plainText && /^[A-Za-z]:\\[^\r\n]*$/u.test(source)) return null;
  const blocks = latexClipboardBlocks(source, setupSource);
  if (!Array.isArray(blocks)) return blocks;
  // A locked piece or a command goes in as the bytes that were copied.
  if (blocks.some(holdsPiece)) return "source";
  const written = blocks.map((node) =>
    node.type === "heading" ? latexAuthoredHeadingSource(node) : serializeLatexVisualBlock(node),
  );
  if (written.join("\n\n") !== source.replace(/\r\n/gu, "\n")) return "source";
  return blocks;
}

/**
 * Pasted LaTeX as the destination reads it, however Visual would spell it. "source" when
 * something in it needs an explicit edit; null for text with no command in it. A locked
 * note or piece comes whole, as Visual would lock it.
 */
export function latexClipboardBlocks(
  source: string,
  setupSource: string,
): JSONContent[] | "source" | null {
  const parsed = projectLatexVisualDocument(source, 0, setupSource);
  const blocks = parsed.content.content ?? [];
  if (parsed.rawBlocks > 0 || blocks.some(holdsProtectedSource))
    return /\\/u.test(source) ? "source" : null;
  return blocks.map((node) => ({ ...node, attrs: { ...node.attrs, sourceId: null } }));
}

/** Typed at the caret to find where pasted bytes go in the source. */
export const LATEX_PASTE_MARKER = "\uE000";

/**
 * Pasted LaTeX as its own bytes, in place of the marker `typed` puts at the caret, with the
 * packages they need in the preamble or in the writable `root`. Null unless the document then
 * reads as the marked one with `nodes`, the pasted content, where the marker stands.
 */
export function latexExactPasteEdit(
  bytes: string,
  setupSource: string,
  typed: LatexSourceEdit | null,
  nodes: readonly JSONContent[],
  root: string | null = null,
): LatexSourceEdit | null {
  if (!typed || typed.root?.patches.length) return null;
  const marked = typed.patches.filter((patch) => patch.replacement.includes(LATEX_PASTE_MARKER));
  if (marked.length !== 1 || marked[0]!.replacement.split(LATEX_PASTE_MARKER).length !== 2)
    return null;
  const patches = typed.patches.map((patch) =>
    patch === marked[0]
      ? { ...patch, replacement: patch.replacement.replace(LATEX_PASTE_MARKER, () => bytes) }
      : patch,
  );
  const packages = latexPastedPackages(bytes, setupSource);
  const own = latexDocumentBoundary(typed.source) !== null;
  const declarations: DocumentSourcePatch[] = [];
  const record = (added: readonly DocumentSourcePatch[]) => declarations.push(...added);
  const eol = latexSourceLineEnding(typed.source);
  if (own) ensureLatexPackages(typed.source, packages, eol, record, setupSource);
  else if (ensureLatexPackages(setupSource, packages, eol) !== setupSource) {
    if (root === null || latexDocumentBoundary(root) === null) return null;
    ensureLatexPackages(root, packages, eol, record, setupSource);
  }
  const edit: LatexSourceEdit = own
    ? { source: typed.source, patches: [...declarations, ...patches] }
    : {
        source: typed.source,
        patches,
        ...(declarations.length ? { root: { source: root!, patches: declarations } } : {}),
      };
  // Both sides are fresh reads of the source: the live document's spaces do not count.
  const markedSource = applyDocumentSourcePatches(edit.source, [
    ...(own ? declarations : []),
    ...typed.patches,
  ]);
  return latexReadsAsMarked(
    markedSource,
    applyDocumentSourcePatches(edit.source, edit.patches),
    setupSource,
    [LATEX_PASTE_MARKER],
    { nodes, bytes },
  )
    ? edit
    : null;
}

/** The packages pasted LaTeX needs, as for typed text. */
function latexPastedPackages(bytes: string, setupSource: string): Set<string> {
  const active = activeLatexSource(bytes);
  return new Set([
    ...newLatexCommandPackages("", active, setupSource),
    ...newMathSymbolPackages("", active),
  ]);
}

/** HTML from another app with each link as the link Insert › Link writes. */
export function latexPastedLinksHtml(html: string): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  return latexResolvePastedLinks(page) ? page.body.innerHTML : html;
}

/** Resolve in the original document, while its head still supplies the clipboard base. */
export function latexResolvePastedLinks(page: Document): boolean {
  const links = [...page.querySelectorAll("a[href]")].flatMap((link) => {
    const read = latexPastedLink(link);
    return read ? [{ link, read }] : [];
  });

  for (const { link, read } of links) {
    // A link Visual cannot keep is its words; one without words, its name.
    if (!read.node) {
      if (!read.shown) link.replaceWith(`${read.lead}${read.label}${read.trail}`);
      continue;
    }
    const span = page.createElement("span");
    span.setAttribute("data-latex-command", "");
    for (const [name, value] of Object.entries(read.node.attrs!)) span.setAttribute(name, value);
    link.replaceWith(read.lead, span, read.trail);
  }
  return links.length > 0;
}

/** `slice` with the spaces its pasted text began or ended with, which parsing HTML drops. */
export function latexPastedSliceWithSpaces(slice: Slice, lead: string, trail: string): Slice {
  const edge = (fragment: Fragment, depth: number, text: string, end: boolean): Fragment => {
    const index = end ? fragment.childCount - 1 : 0;
    const child = fragment.maybeChild(index);
    if (!text || !child) return fragment;
    if (depth > 0)
      return fragment.replaceChild(index, child.copy(edge(child.content, depth - 1, text, end)));
    if (!child.isInline || (child.isText && (end ? /\s$/u : /^\s/u).test(child.text!)))
      return fragment;
    const space = child.type.schema.text(text);
    return end ? fragment.addToEnd(space) : fragment.addToStart(space);
  };
  const content = edge(
    edge(slice.content, slice.openStart, lead, false),
    slice.openEnd,
    trail,
    true,
  );
  return new Slice(content, slice.openStart, slice.openEnd);
}

const holdsPiece = (node: JSONContent): boolean =>
  isLatexMovablePiece(node) ||
  node.type === "latexInlineCommand" ||
  (node.content ?? []).some(holdsPiece);

function holdsProtectedSource(node: JSONContent): boolean {
  return (
    (isLatexRetainedPiece(node) && !isLatexMovablePiece(node)) ||
    isLatexBodyDefinition(node) ||
    protectedSourceNode(node.type, node.attrs) ||
    (node.content ?? []).some(holdsProtectedSource)
  );
}

/** The tokens between a block's edge and its first (or last) character. */
function edgeDepth(node: ProseMirrorNode, last: boolean): number {
  let depth = 0;
  for (
    let at: ProseMirrorNode | null = node;
    at && !at.isLeaf && !at.isAtom;
    at = last ? at.lastChild : at.firstChild
  ) {
    depth++;
    if (at.isTextblock) break;
  }
  return depth;
}

/**
 * Whole top-level blocks copy as the exact source they were read from, with their comments,
 * spacing, line endings and the source between them. Null when the selection cuts into a
 * block or the blocks no longer match the current source.
 */
export function latexSelectedBlocksSource(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  projection: LatexVisualDocument,
  source: string,
): string | null {
  if (from >= to || projection.source !== source) return null;
  if (doc.childCount !== projection.blocks.length) return null;
  let first: number | null = null;
  let last: number | null = null;
  let exact = true;
  let whole = true;
  doc.forEach((node, position, index) => {
    const end = position + node.nodeSize;
    if (to <= position || from >= end) return;
    const block = projection.blocks[index];
    const signature = latexVisualNodeSignature(node.toJSON());
    // A block is whole from its first to its last character: a list too, selected to the
    // end of its last item.
    if (from > position + edgeDepth(node, false) || to < end - edgeDepth(node, true)) whole = false;
    if (
      !block ||
      latexVisualNodeSignature(block.node) !== signature ||
      latexVisualNodeSignature(block.sourceNode ?? block.node) !== signature ||
      source.slice(block.from, block.to) !== block.source
    )
      exact = false;
    first ??= index;
    last = index;
  });
  if (!exact || first === null || last === null) return null;
  if (whole) return source.slice(projection.blocks[first]!.from, projection.blocks[last]!.to);
  // A whole box inside one unchanged block copies as the source that block read it from.
  const box = doc.nodeAt(from);
  const raw = box?.attrs.raw;
  return first === last &&
    box &&
    from + box.nodeSize === to &&
    protectedSource(box) &&
    typeof raw === "string" &&
    projection.blocks[first]!.source.includes(raw)
    ? raw
    : null;
}

/**
 * Whether the selection holds protected source. Visual never inserts such source, so a Cut
 * of it could not be pasted back and is refused.
 */
export function latexSelectionHoldsProtectedSource(content: Slice): boolean {
  return holdsWholeProtectedNode(content.content, content.openStart, content.openEnd);
}

/** A box the selection only cuts into stays in the document: only whole nodes count. */
function holdsWholeProtectedNode(fragment: Fragment, openStart: number, openEnd: number): boolean {
  const last = fragment.childCount - 1;
  return Array.from({ length: fragment.childCount }, (_, index) => fragment.child(index)).some(
    (node, index) => {
      const start = index === 0 ? openStart : 0;
      const end = index === last ? openEnd : 0;
      if (start > 0 || end > 0)
        return holdsWholeProtectedNode(node.content, Math.max(start - 1, 0), Math.max(end - 1, 0));
      if (protectedSource(node)) return true;
      let found = false;
      node.descendants((child) => {
        if (protectedSource(child)) found = true;
        return !found;
      });
      return found;
    },
  );
}

export function latexSelectionClipboard(content: Slice): string {
  // A command selected alone copies as its own bytes, not the formatting around it.
  const only = content.openStart ? null : content.content.firstChild;
  if (content.content.childCount === 1 && only?.type.name === "latexInlineCommand")
    if (typeof only.attrs.raw === "string" && only.attrs.raw) return only.attrs.raw;
  const fallback = () => content.content.textBetween(0, content.content.size, "\n\n");
  let containsStructuredContent = false;
  content.content.forEach((node, _offset, index) => {
    // A whole code block, algorithm, box or piece copies as its exact source; one cut open
    // at an edge is just text.
    const complete =
      !(index === 0 && content.openStart > 0) &&
      !(index === content.content.childCount - 1 && content.openEnd > 0);
    if (
      complete &&
      ((node.type.name === "latexRichPreview" && node.attrs.sourceMeta?.literal === true) ||
        (node.type.name === "latexScientific" && node.attrs.layout?.kind === "algorithm") ||
        protectedSource(node))
    )
      containsStructuredContent = true;
    if (node.type.name === "latexInlineMath" || node.type.name === "latexDisplayMath")
      containsStructuredContent = true;
    if (
      node.type.name === "latexInlineCommand" &&
      isSupportedLatexInlineCommand(String(node.attrs.name ?? ""))
    )
      containsStructuredContent = true;
    if (node.type.name === "latexRichPreview" && node.attrs.kind === "table")
      containsStructuredContent = true;
    if (node.type.name === "heading" && typeof node.attrs.latexSource === "string")
      containsStructuredContent = true;
    node.descendants((child) => {
      if (child.type.name === "latexInlineMath" || child.type.name === "latexDisplayMath")
        containsStructuredContent = true;
      if (
        child.type.name === "latexInlineCommand" &&
        isSupportedLatexInlineCommand(String(child.attrs.name ?? ""))
      )
        containsStructuredContent = true;
      if (child.type.name === "latexRichPreview" && child.attrs.kind === "table")
        containsStructuredContent = true;
    });
  });
  if (!containsStructuredContent) return fallback();
  const blocks: string[] = [];
  let inline: JSONContent[] = [];
  const flushInline = () => {
    if (!inline.length) return true;
    const serialized = serializeLatexVisualBlock({ type: "paragraph", content: inline });
    inline = [];
    if (serialized === null) return false;
    blocks.push(serialized);
    return true;
  };
  let supported = true;
  content.content.forEach((node) => {
    if (!supported) return;
    if (node.isInline) {
      inline.push(node.toJSON());
      return;
    }
    if (!flushInline()) {
      supported = false;
      return;
    }
    const serialized =
      node.type.name === "heading"
        ? latexAuthoredHeadingSource(node.toJSON())
        : serializeLatexVisualBlock(node.toJSON());
    if (serialized === null) supported = false;
    else blocks.push(serialized);
  });
  if (!supported || !flushInline()) return fallback();
  return blocks.join("\n\n");
}
