import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { latexFrontMatterText } from "../latexFrontMatter";
import { latexHeadingSource } from "../latexHeadingSource";
import { existingStatementStyle, statementBody, statementStyle } from "./inkProse";
import { algorithmKeywords, algorithmLineLayout, parseLatexAlgorithm } from "../latexAlgorithm";
import { latexColorBoxOpening, latexColorBoxSplit, latexColorCss } from "../latexColorBoxes";
import { latexBasicBoxOpening } from "../latexBasicBoxes";
import { latexFramedFigureOpening } from "../latexFramedFigure";
import { readLatexBeamerContainer, seminarFrameSlots, TITLE_FIELDS } from "../latexBeamer";
import { matchingEnvironmentEnd } from "./syntax";
import { slideObject, slideTitlePicture, unnumberedAlgorithm } from "./inkSlideObjects";
import { slideLists } from "./inkListEditing";
import { parseBibliographyPreview } from "./rich";
import { latexBlockSwitchRun } from "../latexBlockSwitches";
import { minipageRowRanges } from "./boundaries";
import { pageLayoutBody } from "./layout";
import {
  type InkAlgorithmLine,
  type InkColorBox,
  type InkDescriptionItem,
  type InkEmbeddedBlock,
  type InkExamItem,
  type InkNode,
  type InkSlide,
  type InkSlideBlock,
} from "../display";
import { compileScientex, type LatexVisualSourceBlock } from "../latexVisualDocument";
import {
  BlockState,
  listingTheme,
  hasEditableRun,
  makeDisplaySymbol,
  cell,
  proseCell,
  readListItems,
  parseFieldLine,
  registerCell,
} from "./inkFields";
import { readRawTabular } from "./inkFloats";
import { protectedBlockLabel } from "./inkProjection";

function resolveCssColor(expr: string, colors: Readonly<Record<string, string>>): string {
  if (!expr) return "";
  const css = latexColorCss(expr, colors as Record<string, string>) ?? latexColorCss(expr);
  if (!css) return expr;
  return css.replace(
    /var\(--scient-color-([A-Za-z0-9-]+)\)/gu,
    (_m, name: string) => colors[name] ?? name,
  );
}

function toRoman(n: number, upper = false): string {
  const table: [number, string][] = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let rem = Math.max(1, n);
  let out = "";
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return upper ? out.toUpperCase() : out;
}

const LOWER_GREEK = [
  "α",
  "β",
  "γ",
  "δ",
  "ε",
  "ζ",
  "η",
  "θ",
  "ι",
  "κ",
  "λ",
  "μ",
  "ν",
  "ξ",
  "ο",
  "π",
  "ρ",
  "σ",
  "τ",
  "υ",
  "φ",
  "χ",
  "ψ",
  "ω",
];

function formatExamMarker(
  style: string | null,
  index: number,
  prefix: string,
  suffix: string,
  symbol?: string,
): string {
  if (style === "checkbox") return symbol ?? "\u2610";
  if (!style) return "";
  const n = index + 1;
  let num = String(n);
  if (style === "lower-alpha") num = String.fromCharCode(97 + ((n - 1) % 26));
  else if (style === "upper-alpha") num = String.fromCharCode(65 + ((n - 1) % 26));
  else if (style === "lower-roman") num = toRoman(n, false);
  else if (style === "upper-roman") num = toRoman(n, true);
  else if (style === "lower-greek") num = LOWER_GREEK[(n - 1) % LOWER_GREEK.length]!;
  return prefix + num + suffix;
}
// Beamer icon switches between entries are layout commands. Mask them
// before finding the body bounds, keeping offsets into the original source.
function readSlideBibliography(state: BlockState, source: string, base: number): InkNode | null {
  const deck = state.context.setup?.beamer;
  if (!deck?.enabled || deck.redefined.has("thebibliography") || deck.redefined.has("bibitem"))
    return null;
  const syntax = maskLatexSource(source, { literals: true });
  const switches = /\\(beamertemplate(?:book|article)bibitems)(?![A-Za-z@])(?=\s*\\bibitem\b)/gu;
  const masked = syntax.replace(switches, (command, name: string) =>
    deck.redefined.has(name) ? command : " ".repeat(command.length),
  );
  // Never drop a literal or a verbatim example to create an editable range.
  if (syntax !== maskLatexSource(source)) return null;
  const attrs = parseBibliographyPreview(masked)?.attrs;
  const meta = attrs?.sourceMeta;
  if (!attrs?.editable || !meta?.entries?.length || typeof meta.header !== "string") return null;
  let cursor = meta.header.length;
  const items: InkNode[] = [];
  for (const entry of meta.entries) {
    if (entry.displayLabel !== null || !masked.startsWith(entry.source, cursor)) return null;
    const from = cursor + entry.bodyFrom,
      to = cursor + entry.bodyTo;
    items.push(cell(state, source.slice(from, to), base + from, true, false, true));
    cursor += entry.source.length;
  }
  return { kind: "row", presentation: "orderedList", items };
}

export function readDescriptionBlock(
  state: BlockState,
  src: string,
  base: number,
): InkEmbeddedBlock | null {
  const opening = /^\\begin\{description\}(?:\[([^\]]*)\])?/u.exec(src);
  const ending = src.lastIndexOf("\\end{description}");
  if (!opening || ending < opening[0].length) return null;
  const bodyFrom = opening[0].length;
  const body = src.slice(bodyFrom, ending);
  const masked = maskLatexSource(body, { literals: true });
  // TeXPower may reveal the label separately from the body. The
  // braces of a wrapped \item belong to neither adjacent editable body.
  const setup = state.context.setup;
  const steps =
    setup?.beamer.enabled &&
    setup.math.packages.loaded.has("beamertexpower") &&
    !setup.beamer.redefined.has("step") &&
    !Object.hasOwn(setup.math.macros, "step");
  const marker = steps
    ? /\\step\s*\{\s*\\item\s*\[([^\]]*)\]\s*\}|\\item\s*\[([^\]]*)\]/gu
    : /\\item\s*\[([^\]]*)\]/gu;
  const matches = [...masked.matchAll(marker)];
  if (!matches.length || matches.length > 100) return null;
  if (masked.slice(0, matches[0]!.index).trim()) return null;
  const items: InkDescriptionItem[] = [];
  for (let idx = 0; idx < matches.length; idx++) {
    const m = matches[idx]!;
    const itemFrom = bodyFrom + m.index!;
    const itemTo = idx + 1 < matches.length ? bodyFrom + matches[idx + 1]!.index! : ending;
    const bracketAt = src.indexOf("[", itemFrom);
    const labelLen = (m[1] ?? m[2])!.length;
    let tFrom = bracketAt + 1;
    let tTo = tFrom + labelLen;
    while (tFrom < tTo && /\s/u.test(src[tFrom]!)) tFrom++;
    while (tTo > tFrom && /\s/u.test(src[tTo - 1]!)) tTo--;
    let bFrom = itemFrom + m[0].length;
    let bTo = itemTo;
    while (bFrom < bTo && /\s/u.test(src[bFrom]!)) bFrom++;
    while (bTo > bFrom && /\s/u.test(src[bTo - 1]!)) bTo--;
    const term = cell(state, src.slice(tFrom, tTo), base + tFrom, true, false, true);
    const itemBody = cell(state, src.slice(bFrom, bTo), base + bFrom, true, false, true);
    items.push({ term, body: itemBody });
  }
  const style = /(?:^|,)\s*style\s*=\s*nextline(?:\s*,|$)/u.test(opening[1] ?? "")
    ? ("nextline" as const)
    : ("standard" as const);
  const leftMargin =
    /(?:^|,)\s*leftmargin\s*=\s*((?:\d+(?:\.\d*)?|\.\d+)\s*(?:in|cm|mm|pt|em))(?:\s*,|$)/u
      .exec(opening[1] ?? "")?.[1]
      ?.replace(/\s+/gu, "");
  state.rich = true;
  return {
    description: {
      items,
      style,
      ...(leftMargin ? { leftMargin } : {}),
    },
    rich: true,
    tree: { kind: "row", items: [] },
  };
}

export function readAlgorithmBlock(
  state: BlockState,
  src: string,
  base: number,
  blockId?: string,
): InkEmbeddedBlock | null {
  const parsed = parseLatexAlgorithm(src, state.context.setup?.algorithm2e);
  if (!parsed) return null;
  const lineLayouts = algorithmLineLayout(
    parsed.rows.map((r) => r.command),
    parsed.layout.interval,
  );
  if (!lineLayouts) return null;
  const caption = parsed.caption
    ? cell(
        state,
        src.slice(parsed.caption.from, parsed.caption.to),
        base + parsed.caption.from,
        true,
        false,
        true,
      )
    : undefined;
  const lines: InkAlgorithmLine[] = [];
  for (let idx = 0; idx < parsed.rows.length; idx++) {
    const row = parsed.rows[idx]!;
    const lay = lineLayouts[idx]!;
    if (row.command === "KwBlockEnd") continue;
    const kw = algorithmKeywords[row.command] ?? { prefix: "", suffix: "" };
    const bodyParts: InkNode[] = [];
    const procedure = row.command === "Procedure" || row.command === "Function";
    const parameters = procedure && row.segments[2];
    let indent = lay.indent;
    for (const seg of row.segments) {
      if (seg.display !== undefined) {
        // algpseudocode omits generated parentheses for an empty argument list.
        if (parameters && parameters.from === parameters.to) continue;
        const boldMatch = /^\\textbf\{([^{}]*)\}$/u.exec(seg.display.trim());
        if (boldMatch) {
          bodyParts.push(makeDisplaySymbol(state, boldMatch[1]!, true));
        } else {
          const cleaned = seg.display.replace(/\\textbf\{([^{}]*)\}/gu, "$1");
          bodyParts.push(makeDisplaySymbol(state, cleaned, false));
        }
      } else {
        let sf = seg.from;
        let st = seg.to;
        while (sf < st && /\s/u.test(src[sf]!)) sf++;
        while (st > sf && /\s/u.test(src[st - 1]!)) st--;
        if (seg === row.segments[0]) {
          // Preserve the source prefix outside the editable range, including
          // its spaces. The extra indentation belongs to the step layout.
          const pad = /^\\hspace\*?\s*\{\s*\\algorithmicindent\s*\}\s*/u.exec(src.slice(sf, st));
          if (pad) {
            indent++;
            sf += pad[0].length;
          }
        }
        if (sf < st) {
          const text = cell(state, src.slice(sf, st), base + sf, true, false, true);
          bodyParts.push(
            procedure && seg === row.segments[0]
              ? { kind: "row", presentation: "procedureName", items: [text] }
              : text,
          );
        }
      }
    }
    let comment: InkNode | undefined;
    if (row.commentRange) {
      let cf = row.commentRange.from;
      let ct = row.commentRange.to;
      while (cf < ct && /\s/u.test(src[cf]!)) cf++;
      while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
      if (cf < ct) {
        comment = cell(state, src.slice(cf, ct), base + cf, true, false, true);
      }
    }
    lines.push({
      indent,
      ...(lay.number ? { number: lay.number } : {}),
      ...(kw.prefix ? { prefix: kw.prefix } : {}),
      ...(kw.suffix ? { suffix: kw.suffix } : {}),
      body: bodyParts.length === 1 ? bodyParts[0]! : { kind: "row", items: bodyParts },
      ...(comment ? { comment } : {}),
      ...(row.commentKind === "tcc" ? { blockComment: true } : {}),
    });
  }
  const floating = parsed.layout.floating !== false;
  const fontSize = parsed.layout.fontSize;
  const headingText = floating
    ? ((blockId ? state.context.algorithmNumbers.get(blockId) : undefined) ?? "Algorithm")
    : undefined;
  state.rich = true;
  return {
    algorithm: {
      ...(headingText ? { heading: headingText } : {}),
      ...(caption ? { caption } : {}),
      ...(fontSize ? { fontSize, fontScale: state.context.fontScales[fontSize] ?? 1 } : {}),
      floating,
      lines,
    },
    rich: true,
    tree: { kind: "row", items: [] },
  };
}

// Sub-blocks share their slide's source coordinates. If a child cannot
// project all its runs, discard only its partial registration. A later
// field must never inherit the failed child's caret, scope or table owner.
function readSlidePart(
  state: BlockState,
  sub: LatexVisualSourceBlock,
  base: number,
  depth: number,
): InkNode | null {
  const fields = state.fields.length;
  const scopes = state.scopes.length;
  const owners = state.owners.length;
  const { offset, nestedDisplay, requiresMathLayout } = state;
  const protectedCount = state.protectedRanges?.length ?? 0;
  const cellCount = state.slideCells?.length ?? 0;
  const artworkCount = state.panelArtworks?.size ?? 0;
  const part = sub.node.attrs?.lockedSource ? null : readSubBlock(state, sub, base, depth);
  if (!state.invalid && part && !(part.kind === "block" && part.block.protectedBlock)) return part;
  for (let i = fields; i < state.ranges.length; i++) {
    state.singleTokenRanges?.delete(state.ranges[i]!);
    state.textArgumentRanges?.delete(state.ranges[i]!);
  }
  state.fields.length = state.ranges.length = fields;
  state.scopes.length = scopes;
  state.owners.length = owners;
  state.offset = offset;
  state.nestedDisplay = nestedDisplay;
  state.requiresMathLayout = requiresMathLayout;
  state.invalid = false;
  if (state.slideCells) state.slideCells.length = cellCount;
  if (state.protectedRanges) state.protectedRanges.length = protectedCount;
  if (state.panelArtworks && state.panelArtworks.size > artworkCount) {
    for (const key of [...state.panelArtworks.keys()].slice(artworkCount))
      state.panelArtworks.delete(key);
  }
  state.protect(base, base + sub.source.length);
  return {
    kind: "block",
    block: { protectedBlock: { label: protectedBlockLabel(sub) }, tree: null },
  };
}

export function readInnerSequence(
  state: BlockState,
  fullSrc: string,
  from: number,
  to: number,
  base: number,
  depth: number,
): InkNode[] {
  if (depth > 12 || from >= to) return [];
  const slice = fullSrc.slice(from, to);
  if (!slice.trim()) return [];
  const subDoc = compileScientex(slice, depth + 1, state.context.setup ?? slice);
  const items: InkNode[] = [];
  let searchFrom = 0;
  for (const sub of subDoc.blocks) {
    const idx = slice.indexOf(sub.source, searchFrom);
    if (idx < 0) continue;
    searchFrom = idx + sub.source.length;
    const rendered =
      !state.invalid && state.node.attrs?.layout?.kind === "slide"
        ? readSlidePart(state, sub, base + from + idx, depth + 1)
        : readSubBlock(state, sub, base + from + idx, depth + 1);
    if (rendered) items.push(rendered);
  }
  return items;
}

export function readColorBoxBlock(
  state: BlockState,
  src: string,
  base: number,
  depth: number,
): InkEmbeddedBlock | null {
  const box = latexColorBoxOpening(src);
  if (!box) return null;
  const bodyText = src.slice(box.from, box.to);
  if (/\\(?:loop|newcount)\b/u.test(bodyText)) return null;
  const title = box.titleRange
    ? cell(
        state,
        src.slice(box.titleRange.from, box.titleRange.to),
        base + box.titleRange.from,
        true,
        false,
        true,
      )
    : box.title
      ? makeDisplaySymbol(state, box.title, box.layout.boldTitle)
      : undefined;
  const split = latexColorBoxSplit(bodyText);
  const upper = split
    ? readInnerSequence(state, src, box.from, box.from + split.from, base, depth + 1)
    : readInnerSequence(state, src, box.from, box.to, base, depth + 1);
  const lower = split
    ? readInnerSequence(state, src, box.from + split.to, box.to, base, depth + 1)
    : undefined;
  const built: InkColorBox = {
    ...(title ? { title } : {}),
    background: resolveCssColor(box.layout.colback, state.context.colors) || "#f8fafc",
    ...(box.layout.colbacklower
      ? { lowerBackground: resolveCssColor(box.layout.colbacklower, state.context.colors) }
      : {}),
    frameColor: resolveCssColor(box.layout.colframe, state.context.colors) || "#334155",
    titleColor: resolveCssColor(box.layout.coltitle, state.context.colors) || "#ffffff",
    ...(box.layout.borderColor
      ? { borderColor: resolveCssColor(box.layout.borderColor, state.context.colors) }
      : {}),
    borderWidth: box.layout.borderWidth,
    borderSide: box.layout.borderSide === "west" ? "west" : "all",
    borderStyle: box.layout.borderStyle === "dashed" ? "dashed" : "solid",
    padding: box.layout.padding,
    radius: box.layout.radius,
    ...(box.layout.boldTitle ? { boldTitle: true } : {}),
    ...(box.layout.shadow ? { shadow: true } : {}),
    ...(box.layout.frameHidden ? { frameHidden: true } : {}),
    ...(box.layout.alignment === "center" || box.layout.alignment === "right"
      ? { alignment: box.layout.alignment }
      : {}),
    upper,
    ...(lower ? { lower } : {}),
  };
  state.rich = true;
  return { colorBox: built, rich: true, tree: { kind: "row", items: [] } };
}

export function readExamListBlock(
  state: BlockState,
  src: string,
  base: number,
  blockNode: LatexVisualSourceBlock["node"],
  depth: number,
): InkEmbeddedBlock | null {
  const meta = blockNode.attrs?.sourceMeta;
  const examMeta = blockNode.attrs?.latexExamList as
    | {
        kind: string;
        style: string | null;
        prefix: string;
        suffix: string;
        answers?: true;
        symbol?: string;
      }
    | undefined;
  if (!meta || !examMeta || !Array.isArray(meta.items)) return null;
  const listItemNodes = Array.isArray(blockNode.content) ? blockNode.content : [];
  const items: InkExamItem[] = [];
  for (let idx = 0; idx < meta.items.length; idx++) {
    const item = meta.items[idx] as {
      from: number;
      to: number;
      bodyFrom: number;
      bodyTo: number;
      blocks?: readonly LatexVisualSourceBlock[];
    };
    const itemNode = listItemNodes[idx];
    const examItem = itemNode?.attrs?.latexExamItem as
      | { points?: string; correct?: true; title?: string; opening?: string }
      | undefined;
    const marker = formatExamMarker(
      examMeta.style,
      idx,
      examMeta.prefix,
      examMeta.suffix,
      examMeta.symbol,
    );
    let titleNode: InkNode | undefined;
    if (examItem?.title) {
      const openSlice = src.slice(item.from, item.bodyFrom);
      const tMatch = /\\(?:bonus)?titledquestion(?![A-Za-z@])/u.exec(openSlice);
      if (tMatch) {
        const tArg = latexSourceArgument(src, item.from + tMatch.index + tMatch[0].length);
        if (tArg && tArg.end <= item.bodyFrom) {
          titleNode = cell(
            state,
            src.slice(tArg.from, tArg.to),
            base + tArg.from,
            true,
            false,
            true,
          );
        }
      }
    }
    const content: InkNode[] = [];
    let cursor = item.bodyFrom;
    for (const child of item.blocks ?? []) {
      if (!child.source && (child.id === "exam-item-lead" || child.id === "item-slot")) continue;
      const found = src.indexOf(child.source, cursor);
      if (found < 0 || found + child.source.length > item.bodyTo) continue;
      cursor = found + child.source.length;
      const rendered = readSubBlock(state, child, base + found, depth + 1);
      if (rendered) content.push(rendered);
    }
    items.push({
      ...(marker ? { marker } : {}),
      ...(titleNode ? { title: titleNode } : {}),
      ...(examItem?.points ? { points: examItem.points } : {}),
      ...(examItem?.correct ? { correct: true } : {}),
      content,
    });
  }
  const env = String(meta.environment ?? examMeta.kind ?? "");
  const inline = env === "oneparchoices" || env === "oneparcheckboxes";
  state.rich = true;
  return {
    examList: {
      style: examMeta.style,
      prefix: examMeta.prefix,
      suffix: examMeta.suffix,
      ...(inline ? { inline: true } : {}),
      ...(examMeta.symbol ? { symbol: examMeta.symbol } : {}),
      ...(examMeta.answers ? { answers: true } : {}),
      items,
    },
    rich: true,
    tree: { kind: "row", items: [] },
  };
}

function slideDesign(state: BlockState): InkSlide["design"] {
  const settings = state.context.setup?.beamer.appearance;
  if (!settings) return;
  const { style, serif, background, foreground, author, title } = settings;
  const color = (value: string) =>
    latexColorCss(value, state.context.colors)
      ? resolveCssColor(value, state.context.colors)
      : undefined;
  const paper = color(background);
  const text = color(foreground);
  if (!style && !serif && !paper && !text) return;
  return {
    ...(style ? { style } : {}),
    ...(serif ? { serif } : {}),
    ...(paper ? { background: paper } : {}),
    ...(text ? { foreground: text } : {}),
    ...(style === "split"
      ? {
          sections: state.context.headingsList
            .filter((h) => h.level === 1)
            .slice(0, 5)
            .map((h) => latexFrontMatterText(h.label)),
          footer: [latexFrontMatterText(author), latexFrontMatterText(title)] as const,
        }
      : {}),
  };
}

export function readBeamerContainer(
  state: BlockState,
  src: string,
  base: number,
  containerKind: string,
  blockId: string | undefined,
  depth: number,
): InkEmbeddedBlock | null {
  const beamer = state.context.setup?.beamer;
  if (!beamer?.enabled) return null;
  const shape = readLatexBeamerContainer(src, beamer, containerKind);
  if (!shape) return null;
  function body(from: number, to: number): InkNode[] {
    const raw = src.slice(from, to);
    if (raw.trim()) return readInnerSequence(state, src, from, to, base, depth + 1);
    // A blank frame, block or column has a real insertion point. Keep
    // the closing command on its own line and preserve CRLF and padding.
    const lastLine = /\r?\n[ \t]*$/u.exec(raw);
    const at = from + (lastLine?.index ?? raw.length);
    return [{ kind: "row", presentation: "paragraph", items: [cell(state, "", base + at, true)] }];
  }
  const layout = shape.layout as Record<string, unknown>;
  if (layout.kind === "slide") {
    let titleNode: InkNode | undefined;
    let subtitleNode: InkNode | undefined;
    const items: InkNode[] = [];
    const slots =
      state.context.setup?.math.packages.loaded.has("beamerseminar") &&
      !beamer.redefined.has("slide") &&
      !beamer.redefined.has("frametitle") &&
      !beamer.redefined.has("framesubtitle")
        ? seminarFrameSlots(src, shape.slots)
        : shape.slots;
    for (const slot of slots) {
      if (slot.type === "title") {
        const parsed = proseCell(state, src.slice(slot.from, slot.to), base + slot.from);
        if (slot.role === "subtitle") subtitleNode = parsed;
        else titleNode = parsed;
      } else if (slot.type === "inherited") {
        const sym = makeDisplaySymbol(state, slot.value);
        if (slot.role === "subtitle") subtitleNode = sym;
        else titleNode = sym;
      } else if (slot.type === "body") {
        items.push(...body(slot.from, slot.to));
      }
    }
    const slideNum = blockId ? state.context.slideNumbers.get(blockId) : undefined;
    const align = layout.align === "t" || layout.align === "b" ? layout.align : "c";
    const design = slideDesign(state);
    const built: InkSlide = {
      ...(design ? { design } : {}),
      ...(slideNum !== undefined ? { number: slideNum } : {}),
      ...(typeof layout.aspect === "string" ? { aspect: layout.aspect } : {}),
      align,
      ...(layout.plain ? { plain: true } : {}),
      ...(layout.poster ? { poster: true } : {}),
      ...(titleNode ? { title: titleNode } : {}),
      ...(subtitleNode ? { subtitle: subtitleNode } : {}),
      items,
    };
    state.rich = true;
    return { slide: built, rich: true, tree: { kind: "row", items: [] } };
  }
  if (layout.kind === "slideBlock") {
    let titleNode: InkNode | undefined;
    const items: InkNode[] = [];
    for (const slot of shape.slots) {
      if (slot.type === "title") {
        titleNode = proseCell(state, src.slice(slot.from, slot.to), base + slot.from);
      } else if (slot.type === "body") {
        items.push(...body(slot.from, slot.to));
      }
    }
    const built: InkSlideBlock = {
      variant: typeof layout.variant === "string" ? layout.variant : "block",
      ...(titleNode ? { title: titleNode } : {}),
      items,
    };
    state.rich = true;
    return { slideBlock: built, rich: true, tree: { kind: "row", items: [] } };
  }
  if (layout.kind === "slideColumns") {
    const parts: InkNode[] = [];
    const widths: (string | undefined)[] = [];
    for (const slot of shape.slots) {
      if (slot.type === "child") {
        const childLayout = slot.child.layout as { width?: string | null };
        widths.push(typeof childLayout.width === "string" ? childLayout.width : undefined);
        const colItems: InkNode[] = [];
        for (const inner of slot.child.slots) {
          if (inner.type === "body") {
            colItems.push(...body(slot.from + inner.from, slot.from + inner.to));
          }
        }
        parts.push({ kind: "row", items: colItems });
      }
    }
    if (!parts.length) return null;
    state.rich = true;
    return {
      columns: { count: parts.length, widths, parts },
      rich: true,
      tree: { kind: "row", items: parts },
    };
  }
  if (layout.kind === "slideNote") {
    const items: InkNode[] = [];
    for (const slot of shape.slots) {
      if (slot.type === "body") {
        items.push(...body(slot.from, slot.to));
      }
    }
    state.rich = true;
    return {
      callout: { kind: "note" },
      rich: true,
      tree: { kind: "row", items },
    };
  }
  if (layout.kind === "slideOverlay") {
    const items: InkNode[] = [];
    for (const slot of shape.slots) {
      if (slot.type === "body") {
        items.push(...body(slot.from, slot.to));
      }
    }
    state.rich = true;
    return { rich: true, tree: { kind: "row", items } };
  }
  return null;
}

export function readMinipage(
  state: BlockState,
  src: string,
  base: number,
  depth: number,
): InkEmbeddedBlock | null {
  if (!state.context.setup) return null;
  const body = pageLayoutBody(src, state.context.setup);
  if (!body) return null;
  const items = readInnerSequence(state, src, body.from, body.to, base, depth + 1);
  state.rich = true;
  return { rich: true, tree: { kind: "row", items } };
}

export function readMinipageRow(
  state: BlockState,
  src: string,
  base: number,
  depth: number,
): InkEmbeddedBlock | null {
  if (!state.context.setup) return null;
  const ranges = minipageRowRanges(src);
  if (!ranges || ranges.at(-1)!.to !== src.length) return null;
  const parts: InkNode[] = [];
  const widths: (string | undefined)[] = [];
  for (const r of ranges) {
    const slice = src.slice(r.from, r.to);
    const body = pageLayoutBody(slice, state.context.setup);
    if (!body) return null;
    const layout = body.layout as { width?: string | null };
    widths.push(typeof layout.width === "string" ? layout.width : undefined);
    const items = readInnerSequence(
      state,
      src,
      r.from + body.from,
      r.from + body.to,
      base,
      depth + 1,
    );
    parts.push({ kind: "row", items });
  }
  state.rich = true;
  return {
    columns: { count: parts.length, widths, parts },
    rich: true,
    tree: { kind: "row", items: parts },
  };
}

export function readBasicBox(
  state: BlockState,
  src: string,
  base: number,
  depth: number,
): InkEmbeddedBlock | null {
  const basicBox = latexBasicBoxOpening(src);
  if (!basicBox) return null;
  const items = readInnerSequence(state, src, basicBox.from, basicBox.to, base, depth + 1);
  const borderColor = basicBox.layout.color
    ? resolveCssColor(basicBox.layout.color, state.context.colors)
    : undefined;
  const background = basicBox.layout.background
    ? resolveCssColor(basicBox.layout.background, state.context.colors)
    : undefined;
  state.rich = true;
  return {
    framedBox: {
      ...(borderColor ? { borderColor } : {}),
      ...(background ? { background } : {}),
      items,
    },
    rich: true,
    tree: { kind: "row", items: [] },
  };
}

export function readFramedFigure(
  state: BlockState,
  src: string,
  base: number,
  depth: number,
): InkEmbeddedBlock | null {
  const fig = latexFramedFigureOpening(src);
  if (!fig) return null;
  const items = readInnerSequence(state, src, fig.from, fig.to, base, depth + 1);
  const caption = fig.caption
    ? cell(
        state,
        src.slice(fig.caption.from, fig.caption.to),
        base + fig.caption.from,
        true,
        false,
        true,
      )
    : undefined;
  state.rich = true;
  return {
    framedBox: {
      ...(caption ? { caption } : {}),
      items,
    },
    rich: true,
    tree: { kind: "row", items: [] },
  };
}

function readSubBlock(
  state: BlockState,
  sub: LatexVisualSourceBlock,
  absBase: number,
  depth: number,
): InkNode | null {
  if (depth > 12) return null;
  const s = sub.source;
  const n = sub.node;
  const a = n.attrs;
  if (state.node.attrs?.layout?.kind === "slide" && !a?.lockedSource) {
    const setup = state.context.setup;
    if (
      setup?.beamer.enabled &&
      /^\\(?:begin\{(?:figure\*?|minipage|center|tikzpicture|algorithm(?:ic)?)\}|(?:scalebox|only|visible|uncover|onslide)\b)/u.test(
        s,
      )
    ) {
      const object = slideObject(s, setup.beamer);
      if (object) {
        const source = s.slice(object.from, object.to);
        const start = absBase + object.from;
        if (object.name === "tikzpicture") {
          const artwork = (state.panelArtworks ??= new Map());
          const id = "slide-" + artwork.size;
          artwork.set(id, { kind: "tikz", code: source });
          state.protect(start, absBase + object.to);
          return {
            kind: "block",
            block: {
              figureLayout: { panels: [{ id }] },
              rich: true,
              tree: { kind: "row", items: [] },
            },
          };
        }
        const plain = unnumberedAlgorithm(source);
        const caption = plain
          ? cell(state, plain.caption.value, start + plain.caption.from, true, false, true)
          : undefined;
        const algorithm = plain
          ? readAlgorithmBlock(state, source.slice(plain.from, plain.to), start + plain.from)
          : readAlgorithmBlock(state, source, start, sub.id);
        if (!algorithm?.algorithm) return null;
        return {
          kind: "block",
          block: {
            ...algorithm,
            ...(caption ? { algorithm: { ...algorithm.algorithm, caption } } : {}),
            ...(object.fontScale !== 1 && object.fontScale >= 0.5 && object.fontScale <= 2
              ? { slideScale: object.fontScale }
              : {}),
          },
        };
      }
    }
    if (s.startsWith("\\begin{thebibliography}") && matchingEnvironmentEnd(s, 0) === s.length)
      return readSlideBibliography(state, s, absBase);
    if (n.type === "latexRawBlock" && setup?.math.packages.loaded.has("beamertexpower")) {
      const sequence = /^\\((?:par|list)?stepwise)(?![A-Za-z@])/u.exec(s);
      if (
        sequence &&
        !setup.beamer.redefined.has(sequence[1]!) &&
        !Object.hasOwn(setup.math.macros, sequence[1]!)
      ) {
        const group = latexSourceArgument(s, sequence[0].length);
        if (!group || group.end !== s.length) return null;
        const items = readInnerSequence(state, s, group.from, group.to, absBase, depth + 1);
        return items.length ? { kind: "row", items } : null;
      }
      if (s.startsWith("\\begin{description}") && matchingEnvironmentEnd(s, 0) === s.length) {
        const description = readDescriptionBlock(state, s, absBase);
        if (description) return { kind: "block", block: description };
      }
    }
    // beamerseminar keeps a legacy slide environment inside a frame.
    // Its optional dimensions are layout metadata, never visible text.
    if (
      (a?.layout?.kind === "environment" || n.type === "latexRawBlock") &&
      setup?.math.packages.loaded.has("beamerseminar") &&
      !setup.beamer.redefined.has("slide")
    ) {
      const opening = /^\\begin\{(slide\*?)\}/u.exec(s);
      if (opening) {
        const close = "\\end{" + opening[1] + "}";
        if (!s.endsWith(close) || matchingEnvironmentEnd(s, 0) !== s.length) return null;
        const start = opening[0].length;
        const option = latexSourceArgument(s, start, "[", "]");
        if (!option && /^\s*\[/u.test(s.slice(start))) return null;
        return {
          kind: "row",
          items: readInnerSequence(
            state,
            s,
            option?.end ?? start,
            s.length - close.length,
            absBase,
            depth + 1,
          ),
        };
      }
    }
    if (a?.kind === "switch") {
      if (
        !setup?.beamer.redefined.has("selectlanguage") &&
        /^\\selectlanguage\s*\{[a-zA-Z-]+\}\s*$/u.test(s)
      ) {
        state.protect(absBase, absBase + s.length);
        return { kind: "row", items: [] };
      }
      const run = latexBlockSwitchRun(s);
      if (run && !s.slice(run.end).trim() && run.commands.every((name) => name === "vskip"))
        return { kind: "block", block: { spacing: 0.6, tree: { kind: "row", items: [] } } };
    }
    if (
      s.startsWith("\\begin{verse}") &&
      !setup?.beamer.redefined.has("verse") &&
      matchingEnvironmentEnd(s, 0) === s.length
    )
      return cell(state, s, absBase, true, false, true);
    if (a?.layout?.kind === "contentGroup") return cell(state, s, absBase, true, false, true);
    if (
      n.type === "latexRawBlock" &&
      /^\\begin\{(itemize|enumerate)\}[\s\S]*\\end\{\1\}$/u.test(s)
    ) {
      return cell(state, s, absBase, true, false, true);
    }
  }
  if (n.type === "paragraph") {
    if (/\\begin\{(?:tabularx?|longtable)\}/u.test(s)) {
      const tab = readRawTabular(state, s, absBase);
      if (tab) return { kind: "block", block: { table: tab.table, rich: true, tree: tab.tree } };
    }
    return {
      kind: "row",
      presentation: "paragraph",
      items: [proseCell(state, s, absBase)],
    };
  }
  if (n.type === "heading") {
    const h = latexHeadingSource(s);
    if (!h) return null;
    return {
      kind: "row",
      presentation: "heading",
      level: Number(a?.level ?? 2),
      items: [
        cell(state, s.slice(h.title.from, h.title.to), absBase + h.title.from, true, false, true),
      ],
    };
  }
  if (n.type === "latexDisplayMath") {
    const parsed = parseFieldLine(state, s, absBase);
    if (
      parsed.kind === "row" &&
      parsed.items.length === 1 &&
      parsed.items[0]!.kind === "run" &&
      !parsed.items[0]!.math &&
      /[\\$]/u.test(parsed.items[0]!.text)
    )
      return { kind: "block", block: { protectedBlock: { label: "Equation" }, tree: null } };
    const tree = registerCell(state, parsed, s, absBase);
    const label = /^\s*\\begin\{equation\}[\s\S]*?\\label\{([^{}\\%\s]+)\}/u.exec(s);
    const number = label && state.context.numbers.get(label[1]!);
    if (number) return { kind: "block", block: { tree, equationNumber: "(" + number + ")" } };
    return { kind: "row", presentation: "display", items: [tree] };
  }
  if (n.type === "orderedList" && a?.latexExamList) {
    const ex = readExamListBlock(state, s, absBase, n, depth);
    if (ex) return { kind: "block", block: ex };
  }
  if (n.type === "bulletList" || n.type === "orderedList") {
    const meta = a?.sourceMeta;
    if (meta?.raw === s && Array.isArray(meta.items)) {
      const first = state.fields.length;
      const items = readListItems(state, s, absBase, meta.items);
      if (items) {
        if (state.node.attrs?.layout?.kind === "slide") {
          const list = { items: meta.items, base: absBase, close: absBase + s.length };
          for (let i = first; i < state.fields.length; i++) slideLists.set(state.fields[i]!, list);
        }
        return {
          kind: "row",
          presentation: n.type === "orderedList" ? "orderedList" : "list",
          items,
        };
      }
    }
  }
  if (a?.kind === "description") {
    const desc = readDescriptionBlock(state, s, absBase);
    if (desc) return { kind: "block", block: desc };
  }
  if (a?.kind === "beamer") {
    const meta = a.sourceMeta;
    const role = meta?.role;
    const preview =
      role === "setup" && /^\\(?:titlepage|maketitle)\s*$/u.test(s)
        ? state.context.setup?.beamer.titlePreview
        : undefined;
    if (role === "titlepage" || preview) {
      const fields = state.context.slideTitles.get(state.block.id);
      const lines: string[] = [];
      const roles: (typeof TITLE_FIELDS)[number][] = [];
      for (const name of preview?.order ?? TITLE_FIELDS) {
        const value = fields?.get(name) ?? preview?.values[name] ?? meta?.[name];
        if (typeof value !== "string" || !value.trim()) continue;
        roles.push(name);
        lines.push(latexFrontMatterText(value));
      }
      if (preview) {
        if (!lines.length) return null;
        // A custom template can contain artwork beyond the text we preview.
        state.protect(absBase, absBase + s.length);
      }
      const deck = state.context.setup?.beamer;
      const picture = deck && slideTitlePicture(deck, fields?.get("titlegraphic"));
      const artworkId = "slide-title-" + (state.panelArtworks?.size ?? 0);
      if (picture)
        (state.panelArtworks ??= new Map()).set(artworkId, { kind: "tikz", code: picture });
      return {
        kind: "block",
        block: {
          ...(picture ? { slideTitleArtwork: artworkId } : {}),
          title: lines.length ? lines : ["Title slide"],
          slideTitleRoles: roles,
          tree: { kind: "row", items: [] },
        },
      };
    }
    if (role === "contents") {
      return {
        kind: "block",
        block: {
          contents: { heading: "Outline", items: state.context.headingsList },
          rich: true,
          tree: { kind: "row", items: [] },
        },
      };
    }
    if (role === "pause") {
      return { kind: "block", block: { spacing: 0.25, tree: { kind: "row", items: [] } } };
    }
    return null;
  }
  if (a?.kind === "table" || /\\begin\{(?:tabularx?|longtable)\}/u.test(s)) {
    const tab = readRawTabular(state, s, absBase);
    if (tab) return { kind: "block", block: { table: tab.table, rich: true, tree: tab.tree } };
  }
  if (n.type === "blockquote") {
    const env = s.startsWith("\\begin{quotation}") ? "quotation" : "quote";
    const open = `\\begin{${env}}`;
    const close = `\\end{${env}}`;
    if (s.startsWith(open) && s.endsWith(close)) {
      return {
        kind: "block",
        block: {
          callout: { kind: env },
          rich: true,
          tree: cell(
            state,
            s.slice(open.length, -close.length),
            absBase + open.length,
            true,
            false,
            true,
          ),
        },
      };
    }
  }
  if (n.type === "latexScientific" && a) {
    const lk = a.layout?.kind as string | undefined;
    if (lk === "algorithm") {
      const alg = readAlgorithmBlock(state, s, absBase, sub.id);
      if (alg) return { kind: "block", block: alg };
    }
    if (lk === "colorBox") {
      const cb = readColorBoxBlock(state, s, absBase, depth);
      if (cb) return { kind: "block", block: cb };
    }
    if (
      lk === "slideBlock" ||
      lk === "slideColumns" ||
      lk === "slideNote" ||
      lk === "slideOverlay" ||
      lk === "slide"
    ) {
      const bm = readBeamerContainer(state, s, absBase, lk, sub.id, depth);
      if (bm) return { kind: "block", block: bm };
    }
    if (lk === "row") {
      const mr = readMinipageRow(state, s, absBase, depth);
      if (mr) return { kind: "block", block: mr };
    }
    if (lk === "minipage") {
      const mp = readMinipage(state, s, absBase, depth);
      if (mp) return { kind: "block", block: mp };
    }
    if (lk === "framedFigure") {
      const ff = readFramedFigure(state, s, absBase, depth);
      if (ff) return { kind: "block", block: ff };
    }
    if (lk === "basicBox" || ["fbox", "colorbox", "fcolorbox"].includes(String(a.environment))) {
      const bb = readBasicBox(state, s, absBase, depth);
      if (bb) return { kind: "block", block: bb };
    }
    if (lk === "columns" && a.environment === "multicols") {
      const openMatch = /^\\begin\{multicols\}\{(\d+)\}\s*/u.exec(s);
      const closeTag = "\\end{multicols}";
      if (openMatch && s.endsWith(closeTag)) {
        const colCount = Math.max(2, Math.min(4, Number(openMatch[1])));
        const innerFrom = openMatch[0].length;
        const innerTo = s.length - closeTag.length;
        const inner = s.slice(innerFrom, innerTo);
        const parts: InkNode[] = [];
        const breakRe = /\\columnbreak\b/gu;
        const slices: { from: number; to: number }[] = [];
        let lastStart = 0;
        let bm: RegExpExecArray | null;
        while ((bm = breakRe.exec(inner)) !== null) {
          slices.push({ from: lastStart, to: bm.index });
          lastStart = bm.index + bm[0].length;
        }
        slices.push({ from: lastStart, to: inner.length });
        for (const sl of slices) {
          parts.push({
            kind: "row",
            items: readInnerSequence(
              state,
              s,
              innerFrom + sl.from,
              innerFrom + sl.to,
              absBase,
              depth + 1,
            ),
          });
        }
        return {
          kind: "block",
          block: {
            columns: { count: colCount, parts },
            rich: true,
            tree: { kind: "row", items: parts },
          },
        };
      }
    }
    if (lk === "alignment") {
      const env = String(a.environment ?? "");
      const open = `\\begin{${env}}`;
      const close = `\\end{${env}}`;
      if (s.startsWith(open) && s.endsWith(close)) {
        const align = env === "flushleft" ? "left" : env === "flushright" ? "right" : "center";
        const innerItems = readInnerSequence(
          state,
          s,
          open.length,
          s.length - close.length,
          absBase,
          depth + 1,
        );
        return {
          kind: "block",
          block: {
            alignment: align,
            rich: true,
            tree: { kind: "row", items: innerItems },
          },
        };
      }
    }
  }
  // A column wrapper must not turn an otherwise editable statement into a
  // protected box just because one command in its body needs a chip.
  const rawEnv =
    n.type === "latexRawBlock" && !a?.lockedSource && s.length <= 24000
      ? /^\\begin\{([A-Za-z]+\*?)\}/u.exec(s)?.[1]
      : undefined;
  const env =
    n.type === "latexScientific"
      ? String(a?.environment ?? "")
      : rawEnv && statementStyle(rawEnv, state.context.setup)?.environment;
  if (env) {
    const body = statementBody(s, env);
    const style = existingStatementStyle(env, state.context.setup);
    if (body && body.from < body.to && style) {
      const qed = env === "proof" && /\\qedhere\s*\\\]\s*$/u.test(s.slice(body.from, body.to));
      const items: InkNode[] = [];
      if (body.title) {
        items.push({
          kind: "row",
          presentation: env === "proof" ? "proofTitle" : "note",
          items: [cell(state, body.title.value, absBase + body.title.from, true, false, true)],
        });
      }
      items.push(cell(state, s.slice(body.from, body.to), absBase + body.from, true, qed, true));
      return {
        kind: "block",
        block: {
          statement: {
            ...style,
            label: body.title && env === "proof" ? "" : style.label,
            end: style.end && !qed,
          },
          rich: true,
          tree: { kind: "row", items },
        },
      };
    }
  }
  if (
    a?.kind === "simple" &&
    a.editable &&
    a.sourceMeta?.literal &&
    ["lstlisting", "verbatim"].includes(a.environment ?? "") &&
    typeof a.body === "string"
  ) {
    const open = /^\\begin\{(?:lstlisting|verbatim)\}(?:\[[^\]\r\n]*\])?[ \t]*\r?\n/u.exec(s);
    if (open) {
      const lFrom = open[0].length;
      const lTo = lFrom + a.body.length;
      if (s.slice(lFrom, lTo) === a.body) {
        const style = a.sourceMeta.listingPresentation;
        const lineItems: InkNode[] = [];
        let at = lFrom;
        while (at <= lTo) {
          const next = s.indexOf("\n", at);
          const end = next < 0 || next >= lTo ? lTo : s[next - 1] === "\r" ? next - 1 : next;
          const text = s.slice(at, end);
          state.fields.push({ text, from: state.offset, math: false });
          state.ranges.push(absBase + at);
          lineItems.push({
            kind: "run",
            math: false,
            text,
            from: state.offset,
            to: state.offset + text.length,
          });
          state.offset += text.length + 1;
          if (next < 0 || next >= lTo) break;
          at = next + 1;
        }
        return {
          kind: "block",
          block: {
            listing: {
              ...(style?.numbers === "left" ? { first: style.firstNumber ?? 1 } : {}),
              step: style?.step ?? 1,
              tabSize: style?.tabSize ?? 8,
              ...listingTheme(style, state.context),
              framed: style?.frame === "single",
            },
            rich: true,
            tree: { kind: "row", items: lineItems },
          },
        };
      }
    }
  }
  if (a?.kind === "spacing") {
    return { kind: "block", block: { spacing: 0.6, tree: { kind: "row", items: [] } } };
  }
  if (n.type === "latexRawBlock" && !/^\\begin\{/u.test(s.trim())) {
    const parsed = cell(state, s, absBase, true, false, true);
    if (hasEditableRun(parsed)) {
      return { kind: "row", presentation: "paragraph", items: [parsed] };
    }
  }
  return {
    kind: "block",
    block: { protectedBlock: { label: protectedBlockLabel(sub) }, tree: null },
  };
}
