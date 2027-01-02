import type {
  InkBlock,
  InkCitation,
  InkEmbeddedBlock,
  InkLength,
  InkNode,
  InkRowPresentation,
} from "@scientfactory/scientex/display";

import { alphabetWithin, letterClass, applyFace, type Alphabet } from "./mathAlphabets";
import { mapAlphabetField } from "./fieldRange";

const citationTargets = new WeakMap<Element, { citation: InkCitation; index: number | null }>();

export function citationAt(target: EventTarget | null) {
  const element = target instanceof Element ? target.closest("[data-ink-citation]") : null;
  const hit = element && citationTargets.get(element);
  return hit && { ...hit, element };
}

function renderCitation(citation: InkCitation) {
  const group = document.createElement("span");
  group.dataset.inkCitation = "";
  group.style.color = "var(--scient-latex-citation-color,inherit)";
  function target(element: HTMLElement, index: number) {
    const local = citation.local?.[index];
    if (!local) return;
    element.dataset.inkDestination = String(local.block);
    element.dataset.inkReferenceKey = local.key;
    element.style.cursor = "pointer";
  }
  if (citation.labels.length === 1) target(group, 0);
  citationTargets.set(group, { citation, index: null });
  group.append(citation.prefix);
  citation.labels.forEach((label, index) => {
    if (index) group.append(", ");
    const key = document.createElement("span");
    key.dataset.inkCitation = String(index);
    key.setAttribute("role", "link");
    key.tabIndex = 0;
    key.textContent = label;
    target(key, index);
    citationTargets.set(key, { citation, index });
    group.append(key);
  });
  group.append(citation.suffix);
  return group;
}

/** Optional renderer. Only exact text matches may become editable fields. */
export type MathRenderer = (expression: string, upright?: boolean) => MathMLElement | null;
export type DrawNode = (node: InkNode, inMath?: boolean, prior?: InkNode) => Element;
const math = (tag: string) => document.createElementNS("http://www.w3.org/1998/Math/MathML", tag);

// MathML normally maps a lone identifier to a mathematical Unicode
// code point. The bundled TeX faces use the original letter instead.
// Leave fences and large operators to the browser's stretchy math font.
function typesetAtom(atom: MathMLElement, token: string) {
  // Infinity is an ordinary symbol, including after a unary sign.
  if (token === "∞") {
    atom.setAttribute("lspace", "0");
    atom.setAttribute("rspace", "0");
  }
  // Bare bars, braces and other delimiters have their own glyph height.
  // Only an automatic pair may stretch to its contents. In particular the
  // opening bar in a squared norm must ignore a neighbouring large operator.
  if (atom.localName === "mo" && /^[()[\]{}|‖∣∥⌊⌋⌈⌉⟨⟩/]$/u.test(token)) {
    atom.setAttribute("stretchy", "false");
    if (token !== "∣" && token !== "∥") {
      atom.setAttribute("lspace", "0");
      atom.setAttribute("rspace", "0");
    }
  }
  if (atom.localName === "mi" && /^[a-zA-Zα-ωϵϑϕϖϱϰ]$/u.test(token)) {
    atom.style.textTransform = "none";
    atom.style.fontFamily = "var(--ink-alphabet,KaTeX_Math,'Latin Modern Math',math)";
    atom.style.fontStyle = "var(--ink-slant,italic)";
  } else if (
    atom.localName === "mn" ||
    atom.localName === "mtext" ||
    /^[Α-Ω=+−<>×±÷⋅∘∙•○◯,;:.∈≤≥→↔∞]$/u.test(token)
  ) {
    atom.style.textTransform = "none";
    atom.style.fontFamily = "var(--ink-alphabet,KaTeX_Main,'Latin Modern Math',math)";
  }
}

// Built-in named operators are upright words. Chromium treats an unknown
// multi-letter mo as an infix relation, adding space even before a fence.
const operatorName =
  /^(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim(?: inf| sup)?|max|min|sup|inf|det|dim|deg|arg|gcd|hom|ker|Pr)$/u;

/** The edge of a neighbouring atom that decides operator spacing. Undefined for a structure. */
function atomText(node: InkNode | undefined) {
  if (node?.kind === "symbol" || node?.kind === "run") return node.text;
  return node?.kind === "row" && node.mathClass ? "=" : undefined;
}

function spaceOperator(atom: Element, prior: InkNode | undefined, next: InkNode | undefined) {
  // Adjacent ordinary atoms get one thin space. Punctuation, relations,
  // binary signs and explicit spacing already carry their own glue.
  const left = atomText(prior)?.trimEnd();
  const right = atomText(next)?.trimStart();
  atom.setAttribute(
    "lspace",
    prior && (left === undefined || /[\p{L}\p{N})\]}∞]$/u.test(left)) ? "0.16667em" : "0",
  );
  atom.setAttribute(
    "rspace",
    next && (right === undefined || (/^[\p{L}\p{N}∞]/u.test(right) && !operatorName.test(right)))
      ? "0.16667em"
      : "0",
  );
  if (atom instanceof MathMLElement) atom.style.fontFamily = "KaTeX_Main,'Latin Modern Math',math";
}

// An editable run is an mrow. Its first sign can follow an operand in
// another field (x_i+G), and its middle sign can be unary (f(-k)).
// Classify against the preceding math atom, ignoring source whitespace.
function spaceSign(sign: MathMLElement, display: boolean, prior: InkNode | undefined, local = "") {
  const before = local || (atomText(prior)?.trimEnd() ?? (prior ? "operand" : ""));
  const unary = !before || /[([{,;:=<>≤≥≈≠∈+\-−±×÷⋅→]$/u.test(before);
  // Retain the native compact spacing of inline formulas in paragraphs.
  if (!unary && !display) return;
  sign.setAttribute("form", unary ? "prefix" : "infix");
  const glue = unary ? "0" : "0.22222em";
  sign.setAttribute("lspace", glue);
  sign.setAttribute("rspace", glue);
}

type Row = Extract<InkNode, { kind: "row" }>;

// CSS points use 72 per inch. The source measurements use 72.27.
function cssLength({ width, unit }: InkLength) {
  return String(Number((unit === "pt" ? width * (72 / 72.27) : width).toFixed(5))) + unit;
}

function setMathStyle(target: MathMLElement, style: NonNullable<Row["mathStyle"]>) {
  const depth = style === "scriptscript" ? 2 : style === "script" ? 1 : 0;
  target.style.mathStyle = style === "display" ? "normal" : "compact";
  target.style.setProperty("math-depth", String(depth));
  target.style.fontSize = "math";
}

/** Move a drawn box, or let it overlap, as TeX places it. */
function placeBox(content: Element, { raise, lap, mathStyle }: Row) {
  const box = math("mpadded");
  // The distance is measured in the size of the box itself.
  if (mathStyle) setMathStyle(box, mathStyle);
  if (raise) {
    box.setAttribute("voffset", cssLength(raise));
    // The offset moves only the ink. Extend the box with it, so that a display that scrolls
    // sideways never cuts it off.
    const reach = cssLength({ ...raise, width: Math.abs(raise.width) });
    if (raise.width > 0) box.style.paddingTop = reach;
    else box.style.paddingBottom = reach;
  }
  if (lap) {
    box.setAttribute("width", "0");
    if (lap !== "right" && content instanceof MathMLElement)
      content.style.transform = `translateX(${lap === "left" ? -100 : -50}%)`;
  }
  box.append(content);
  return box;
}

/** A source space or an insertion point, which prints nothing beside its neighbour. */
const printsNothing = (atom: Element) =>
  atom.hasAttribute("data-ink-boundary") || (atom.localName === "mi" && !atom.textContent.trim());

/**
 * MathML gives an operator its space even where a formula begins or ends. TeX does not.
 * A construction spaced as one operator has its space outside, so its edges have none either.
 */
function trimEdges(list: Element) {
  for (const [edge, inward, side, margin] of [
    ["firstElementChild", "nextElementSibling", "lspace", "marginInlineStart"],
    ["lastElementChild", "previousElementSibling", "rspace", "marginInlineEnd"],
  ] as const) {
    let atom: Element | null = list;
    while (atom) {
      if (atom.localName === "mo") atom.setAttribute(side, "0");
      if (atom !== list && atom instanceof MathMLElement && atom.hasAttribute("data-ink-operator"))
        atom.style[margin] = "0";
      // Scripts and limits leave the spacing to their base.
      if (/^(?:msub|msup|msubsup|mover|munder|munderover)$/u.test(atom.localName))
        atom = atom.firstElementChild;
      else if (/^(?:mrow|mpadded)$/u.test(atom.localName)) {
        atom = atom[edge];
        while (atom && printsNothing(atom)) atom = atom[inward];
      } else break;
    }
  }
}

export function formulaElement(display: boolean) {
  const m = math("math");
  m.setAttribute("dir", "ltr");
  // The native compact face keeps inline operators within the text line.
  // Display fences need a font with extensible glyphs.
  m.style.fontFamily = display
    ? "'Latin Modern Math', 'Cambria Math', math"
    : "var(--ink-inline-math,math)";
  m.style.whiteSpace = "nowrap";
  m.style.fontStyle = "normal";
  m.style.mathStyle = display ? "normal" : "compact";
  if (!display) m.dataset.inkInline = "";
  m.style.wordSpacing = "normal";
  m.style.letterSpacing = "normal";
  return m;
}

// Keep the native MathML glyph in layout and the accessibility tree.
// Its outline varies considerably between platform math fonts. Draw the
// brace at the measured size without adding editable characters.
function braceOutline(vertical: boolean, over = false) {
  const layer = math("mtext");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText =
    "position:absolute;pointer-events:none;left:0;line-height:0;" +
    (vertical
      ? "top:6%;height:88%;width:.65em"
      : "width:100%;height:.54em;" + (over ? "top:0;transform:scaleY(-1)" : "bottom:0"));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", vertical ? "0 0 20 110" : "0 0 120 14");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.style.cssText = "display:block;width:100%;height:100%;fill:currentColor";
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute(
    "d",
    vertical
      ? "M19 0Q9 3 9 12V45Q9 53 2 55Q9 57 9 65V98Q9 107 19 110V109Q12 105 12 98V65Q12 57 5 55Q12 53 12 45V12Q12 5 19 1Z"
      : "M0 0Q3 5 11 5H50Q58 5 60 11Q62 5 70 5H109Q117 5 120 0V2Q117 8 109 8H70Q62 8 60 14Q58 8 50 8H11Q3 8 0 2Z",
  );
  svg.append(path);
  layer.append(svg);
  return layer;
}

// For engines without grid layout in MathML, such as WebKit, which ignores a
// grid on a math table. The tags stay in the table and scroll with a long row.
function numberAlignment(aligned: MathMLElement, numbers: readonly string[]) {
  // The label shares its row with the formula. A fraction or matrix can make
  // that row arbitrarily taller than its neighbours.
  aligned.style.width = "100cqi";
  const rows = Array.from(aligned.children);
  const width = rows.reduce((size, tr) => Math.max(size, tr.childElementCount), 0);
  for (const [i, tr] of rows.entries()) {
    if (tr.childElementCount < width) {
      const space = math("mtd");
      space.setAttribute("columnspan", String(width - tr.childElementCount));
      space.style.padding = "0";
      tr.append(space);
    }
    const gap = math("mtd");
    gap.style.cssText = "width:50%;padding:0 .5em 0 0;user-select:none";
    gap.setAttribute("aria-hidden", "true");
    gap.style.visibility = "hidden";
    const tag = math("mtd");
    tag.style.cssText =
      "width:50%;text-align:right;justify-items:end;padding:0 0 0 .5em;vertical-align:middle";
    const number = numbers[i];
    if (number) {
      const label = math("mtext");
      label.dataset.inkEquation = number;
      label.textContent = number;
      tag.append(label);
      // Mirror the intrinsic tag width so the formula stays centred.
      const extent = math("mtext");
      extent.textContent = number;
      gap.append(extent);
    }
    tr.prepend(gap);
    tr.append(tag);
  }
}

// The tags stay outside the scrolling formula, so they share its rows through
// subgrid. A fraction or matrix can make one row arbitrarily taller than its
// neighbours, and its tag still sits on that row's baseline.
function shareRows(body: HTMLElement, aligned: MathMLElement) {
  // An engine with this display value takes MathML layout from CSS.
  if (!CSS.supports("display", "math") || !CSS.supports("grid-template-rows", "subgrid"))
    return false;
  let box: HTMLElement | MathMLElement | null = aligned;
  while (box) {
    box.style.display = "grid";
    box.style.gridRow = "1/-1";
    box.style.gridTemplateRows = "subgrid";
    box.style.alignSelf = "stretch";
    box = box === body ? null : box.parentElement;
  }
  const rows = aligned.children;
  // Rows with fewer alignment points leave their last columns empty.
  const columns = Array.from(rows).reduce((size, tr) => Math.max(size, tr.childElementCount), 0);
  aligned.style.gridTemplateColumns = "repeat(" + columns + ",max-content)";
  // Share the rows with the cells too. Chromium otherwise aligns a wrapped
  // tag to a tall row without growing that row to hold it.
  for (const tr of rows) {
    tr.setAttribute(
      "style",
      "display:grid;grid-column:1/-1;grid-template:subgrid/subgrid;align-items:baseline",
    );
  }
  return true;
}

export function renderEquationNumber(
  target: HTMLElement,
  draw: DrawNode,
  equationNumber: NonNullable<InkEmbeddedBlock["equationNumber"]>,
  numbers: InkEmbeddedBlock["equationRows"],
  tree: NonNullable<InkEmbeddedBlock["tree"]>,
) {
  const row = document.createElement("div");
  // Balance short displays about the page centre. Let a wide formula
  // consume the left gutter before it has to scroll beside the number.
  row.style.cssText =
    "display:grid;grid-template-columns:minmax(0,1fr) minmax(0,max-content) 1fr;align-items:baseline;width:100%";
  row.style.containerType = "inline-size";
  row.dataset.inkEquation = "";
  // Math runs left to right in a Hebrew paper, with its tags on the right.
  row.dir = "ltr";
  const body = document.createElement("div");
  body.style.cssText = "grid-column:2;min-width:0;scrollbar-width:none";
  const formula = formulaElement(true);
  formula.append(draw(tree, true));
  body.append(formula);
  body.dataset.inkScrollable = "";
  body.style.overflowX = "auto";
  body.style.paddingBlock = numbers ? ".37em" : ".14em .28em";
  row.append(body);
  const aligned = numbers && formula.querySelector<MathMLElement>("[data-ink-aligned]");
  const perRow = aligned && aligned.children.length === numbers.length;
  if (perRow && !shareRows(body, aligned)) {
    numberAlignment(aligned, numbers);
    body.style.gridColumn = "1/-1";
    target.append(row);
    return;
  }
  if (perRow) {
    row.style.gridTemplateRows = "repeat(" + numbers.length + ",auto)";
  } else {
    row.dataset.inkEquation = equationNumber;
  }
  for (const [i, number] of (perRow ? numbers : [equationNumber]).entries()) {
    if (!number) continue;
    const num = document.createElement("span");
    // A long tag wraps in its own half and leaves the other half to the formula.
    // Its padding is the minimum gap. Inside the gutter it keeps short
    // equations centred. A compact line never spreads the formula's rows.
    num.style.cssText =
      "grid-column:3;justify-self:end;box-sizing:border-box;width:max-content;max-width:50cqi;padding-inline-start:.5em;text-align:right;unicode-bidi:plaintext;overflow-wrap:anywhere;line-height:1.05;font-size:1em;color:inherit;font-style:normal;font-weight:normal";
    num.style.gridRow = String(i + 1);
    if (perRow) num.dataset.inkEquation = number;
    num.textContent = number;
    row.append(num);
  }
  target.append(row);
}

// A font change can wrap one letter in several rows, each with an
// insertion point after the closing brace. None of those stops add ink.
function singleAccentGlyph(node: InkNode): boolean {
  if (node.kind === "run" || node.kind === "symbol")
    return /^[\p{Letter}\p{Number}]$/u.test(node.text);
  if (node.kind !== "row" || node.annotation || (node.presentation && !node.mathGroup))
    return false;
  const [first, exit] = node.items;
  return (
    !!first &&
    (node.items.length === 1 || (node.items.length === 2 && exit?.kind === "run" && !!exit.exit)) &&
    singleAccentGlyph(first)
  );
}

/** TeX suppresses binary and relation glue at script sizes. */
function tightenScript(script: Element) {
  for (const op of script.querySelectorAll("mo")) {
    if (!op.closest("mfrac,mtable") && /^[+−=<>±×÷≥≤∈→←↔]$/u.test(op.textContent ?? "")) {
      op.setAttribute("lspace", "0");
      op.setAttribute("rspace", "0");
    }
  }
  for (const op of script.querySelectorAll<MathMLElement>("[data-ink-operator]"))
    op.style.marginInline = "0";
}

/** A rule as wide as the contents. Its character has no size and only names it to a reader. */
function ruled(body: MathMLElement, under: boolean) {
  const wrap = math(under ? "munder" : "mover");
  const side = under ? "Bottom" : "Top";
  body.style[`border${side}`] = ".04em solid";
  body.style[`padding${side}`] = ".12em";
  const rule = math("mo");
  rule.textContent = under ? "_" : "\u00af";
  rule.setAttribute("stretchy", "false");
  rule.style.fontSize = "0";
  wrap.append(body, rule);
  return wrap;
}

function drawPresentation(n: Extract<InkNode, { kind: "row" }>, draw: DrawNode, inMath: boolean) {
  const style = n.presentation;
  if (style === "alphabet") {
    const group = math("mrow");
    group.setAttribute("data-ink-argument", "");
    for (const item of n.items) group.append(draw(item, true));
    return group;
  }
  if (style === "vector") {
    const group = math("mrow");
    group.style.fontWeight = "bold";
    if (n.mathGroup === "bold") {
      group.style.setProperty("--ink-alphabet", "KaTeX_Main,serif");
      group.style.setProperty("--ink-slant", "normal");
    }
    if (n.mathGroup) group.setAttribute("data-ink-argument", "");
    for (const item of n.items) group.append(draw(item, true));
    return group;
  }
  if (
    style === "blackboard" ||
    style === "calligraphic" ||
    style === "fraktur" ||
    style === "script"
  ) {
    const group = math("mrow");
    group.setAttribute(
      "mathvariant",
      style === "blackboard" ? "double-struck" : style === "fraktur" ? "fraktur" : "script",
    );
    const face =
      style === "blackboard"
        ? "AMS"
        : style === "fraktur"
          ? "Fraktur"
          : style === "script"
            ? "Script"
            : "Caligraphic";
    group.style.setProperty("--ink-alphabet", "KaTeX_" + face + ",KaTeX_Main,serif");
    group.style.setProperty("--ink-slant", "normal");
    group.setAttribute("data-ink-argument", "");
    for (const item of n.items) group.append(draw(item, true));
    return group;
  }
  if (style === "boxed") {
    const group = inMath ? math("mrow") : document.createElement("span");
    group.setAttribute(
      "style",
      "border:1px solid currentColor;padding:1px 4px;display:inline-block",
    );
    for (const item of n.items) group.append(draw(item, inMath));
    return group;
  }
  if (style === "cancel") {
    const group = math("mrow");
    group.setAttribute("style", "text-decoration:line-through");
    for (const item of n.items) group.append(draw(item, true));
    return group;
  }
  if (style === "accent") {
    const over = math(n.under ? "munder" : "mover");
    over.setAttribute(n.under ? "accentunder" : "accent", "true");
    const body = math("mrow");
    for (const item of n.items) body.append(draw(item, true));
    const mark = math("mo");
    mark.textContent = n.accent ?? "\u00af";
    const single = n.items.length === 1 && singleAccentGlyph(n.items[0]!);
    const arrow = n.accent === "\u20d7";
    // The TeX text face has the narrow accent for a single nucleus.
    // Let the extensible math face cover wider expressions.
    if (arrow || (single && /^[\^~\u00af]$/u.test(mark.textContent))) {
      mark.setAttribute("stretchy", "false");
      mark.style.fontFamily = "KaTeX_Main,'Latin Modern Math',math";
    }
    if (n.under) mark.style.paddingTop = ".1em";
    // The arrow is a combining glyph, which draws to the left of its origin.
    if (arrow) mark.style.marginInline = ".235em -.235em";
    // Any other accent can be wider than its letter without moving the neighbours.
    else if (single && /^[^\u2190-\u21ff\u2322]$/u.test(mark.textContent))
      mark.style.marginInline = "-.5em";
    over.append(body, mark);
    return over;
  }
  if (style === "overset" || style === "underset") {
    const wrap = math(style === "overset" ? "mover" : "munder");
    const body = math("mrow");
    for (const item of n.items) body.append(draw(item, true));
    const note = n.annotation ? draw(n.annotation, true) : math("mrow");
    tightenScript(note);
    wrap.append(body, note);
    return wrap;
  }
  if (style === "overline" || (inMath && style === "underline")) {
    const body = math("mrow");
    for (const item of n.items) body.append(draw(item, true));
    return ruled(body, style === "underline");
  }
  if (style === "underbrace" || style === "overbrace") {
    const tag = style === "underbrace" ? "munder" : "mover";
    const body = math("mrow");
    for (const item of n.items) body.append(draw(item, true));
    const brace = math("mo");
    brace.textContent = style === "underbrace" ? "\u23df" : "\u23de";
    const braced = math(tag);
    brace.style.opacity = "0";
    braced.append(body, brace);
    const decorated = math("mrow");
    decorated.style.position = "relative";
    decorated.append(braced, braceOutline(false, style === "overbrace"));
    if (n.annotation) {
      const outer = math(tag);
      const note = draw(n.annotation, true);
      if (note instanceof MathMLElement) {
        note.style.fontSize = ".78em";
        note.style.transform = style === "underbrace" ? "translateY(-.1em)" : "translateY(.1em)";
      }
      outer.append(decorated, note);
      return outer;
    }
    return decorated;
  }
  if (style === "math" || style === "display") {
    if (style === "display" && n.equationNumber && n.items.length === 1) {
      const display = document.createElement("span");
      display.style.display = "block";
      display.dataset.inkDisplay = "";
      renderEquationNumber(display, draw, n.equationNumber, n.equationRows, n.items[0]!);
      return display;
    }
    const m = formulaElement(style === "display");
    if (style === "display") {
      m.setAttribute("display", "block");
      m.style.marginBlock = "var(--ink-display-skip,.32em .4em)";
      m.style.minWidth = "max-content";
    }
    for (const item of n.items) m.append(draw(item, true));
    if (style === "display") {
      const display = document.createElement("span");
      display.dataset.inkDisplay = "";
      display.dataset.inkScrollable = "";
      display.style.cssText = "display:block;overflow-x:auto;scrollbar-width:none";
      display.append(m);
      return display;
    }
    return m;
  }
  if (style === "heading") {
    const h = document.createElement("div");
    const lvl = n.level ?? 2;
    h.setAttribute("role", "heading");
    h.setAttribute("aria-level", String(Math.max(1, lvl)));
    h.style.fontWeight = "bold";
    h.style.fontSize = (lvl === 0 ? 1.7 : lvl === 1 ? 1.35 : lvl === 2 ? 1.15 : 1.05) + "em";
    h.style.marginBlock = ".4em .54em";
    for (const item of n.items) h.append(draw(item));
    return h;
  }
  if (style === "paragraph") {
    const p = document.createElement("div");
    p.style.marginBlock = "0.25em";
    for (const item of n.items) p.append(draw(item));
    return p;
  }
  if (style === "list" || style === "orderedList") {
    const listEl = document.createElement(style === "orderedList" ? "ol" : "ul");
    const prefix =
      "--scient-latex-" + (style === "orderedList" ? "enumerate" : "itemize") + "-nested";
    listEl.style.cssText =
      "margin:var(" +
      prefix +
      "-topsep,.6em) 0;padding-inline-start:var(" +
      prefix +
      "-leftmargin,2.2em);list-style-type:" +
      (style === "orderedList" ? "decimal" : '"– "');
    for (const item of n.items) {
      const li = document.createElement("li");
      if (listEl.childElementCount) li.style.marginBlockStart = "var(" + prefix + "-itemsep,.4em)";
      li.append(draw(item));
      listEl.append(li);
    }
    return listEl;
  }
  if (style === "footnote") {
    const wrap = document.createElement("span");
    wrap.dataset.inkFootnote = "";
    for (const item of n.items) wrap.append(draw(item));
    return wrap;
  }
  const tagMap = {
    bold: "strong",
    italic: "em",
    underline: "u",
    code: "code",
    strike: "s",
    superscript: "sup",
    note: "span",
    proofTitle: "em",
    sans: "span",
    serif: "span",
    link: "span",
  } as const;
  const part = document.createElement(
    style && style in tagMap ? tagMap[style as keyof typeof tagMap] : "span",
  );
  if (style === "code") {
    part.style.fontFamily = "var(--scient-latex-mono-font,monospace)";
    part.style.fontSize = ".9em";
  }
  if (style === "superscript") part.style.lineHeight = "0";
  if (style === "sans")
    part.style.fontFamily = "var(--scient-latex-sans-font,system-ui,sans-serif)";
  if (style === "link") {
    part.style.color = "var(--ink-slide-link,#185fb0)";
    part.style.textDecoration = "underline";
  }
  if (n.color) part.style.color = n.color;
  if (n.scale !== undefined) part.style.fontSize = n.scale + "em";
  if (style === "procedureName") part.style.fontVariantCaps = "small-caps";
  if (style === "note") {
    part.style.fontStyle = "normal";
    part.append("(");
  }
  for (const item of n.items) part.append(draw(item));
  // Generated punctuation stays outside the editable title fields.
  if (style === "note") part.append("). ");
  if (style === "proofTitle") part.append(/[.!?]$/u.test(part.textContent.trim()) ? " " : ". ");
  return part;
}

/** Notation that only a formula can hold. */
const mathNotation: ReadonlySet<InkRowPresentation | undefined> = new Set([
  "vector",
  "alphabet",
  "blackboard",
  "calligraphic",
  "fraktur",
  "script",
  "cancel",
  "accent",
  "overset",
  "underset",
  "overline",
  "underbrace",
  "overbrace",
]);

function mathContent(item: InkNode): boolean {
  if (item.kind === "run") return item.math;
  if (item.kind === "symbol") return !item.prose && !item.reference && !item.chip;
  if (item.kind === "row") {
    const { presentation: style } = item;
    // Only a formula can place a box, whatever styles its contents have.
    if (item.raise || item.lap || item.mathClass || mathNotation.has(style)) return true;
    // Text can also be underlined or framed.
    return (
      (!style || style === "underline" || style === "boxed") &&
      !item.color &&
      item.items.length > 0 &&
      item.items.every(mathContent)
    );
  }
  return item.kind !== "block";
}

export function createNodeRenderer(
  b: InkBlock,
  protectedContent: string,
  renderEmbedded: (target: HTMLElement, block: InkEmbeddedBlock) => void,
  renderMath?: MathRenderer,
): DrawNode {
  const indices = new Map(b.fields.map((f, i) => [f.from, i]));
  // A change of alphabet is local to a group, including its fractions
  // and scripts. Reuse the same renderer until another group changes it.
  function drawIn(outer?: Alphabet): DrawNode {
    return function render(n, inMath = false, prior) {
      const face = n.kind === "row" ? alphabetWithin(n, outer) : outer;
      return drawNode(n, inMath, prior, face, face === outer ? render : drawIn(face));
    };
  }
  function drawNode(
    n: InkNode,
    inMath: boolean,
    prior: InkNode | undefined,
    alphabet: Alphabet | undefined,
    draw: DrawNode,
  ): Element {
    const letter =
      inMath && alphabet && (n.kind === "symbol" || (n.kind === "run" && !n.upright))
        ? letterClass(n.text)
        : undefined;
    const face = letter && alphabet?.[letter];
    if (n.kind === "block") {
      const box = document.createElement("div");
      box.dir = "auto";
      box.style.marginBlock = "4px";
      renderEmbedded(box, n.block);
      return box;
    }
    if (!inMath && n.kind === "symbol" && n.prose && n.text === " ") {
      // A soft source break separates words but contributes no indentation
      // next to a block display. Retain the separator for text extraction.
      // Literal editable fields keep pre-wrap and every source offset.
      const space = document.createElement("span");
      space.style.whiteSpace = "normal";
      space.textContent = n.text;
      return space;
    }
    if (!inMath && n.kind === "symbol" && n.text === "\n\n" && (b.statement || b.list)) {
      const gap = document.createElement("span");
      gap.dataset.inkParagraphGap = "";
      // Continuation padding must add to the paragraph skip, including when copying the separator.
      gap.style.cssText =
        "display:block;box-sizing:content-box;height:var(--scient-latex-par-gap,.5em);white-space:normal";
      if (b.list) {
        const kind = b.list === "ordered" ? "enumerate" : "itemize";
        gap.style.height = "var(--scient-latex-" + kind + "-parsep,.41em)";
      }
      gap.textContent = n.text;
      return gap;
    }
    // Untagged math in a cell still forms one equation. Splitting it into
    // separate inline formulas loses spacing at every operator and script.
    if (!inMath && mathContent(n)) {
      const m = formulaElement(n === b.tree && !!b.display && !b.table);
      m.append(draw(n, true));
      return m;
    }
    if (n.kind === "symbol" && n.uprightOperator && !face) {
      const rendered = renderMath?.(n.text, true);
      if (rendered && rendered.textContent === n.text) return rendered;
      const upright = math("mi");
      upright.setAttribute("mathvariant", "normal");
      upright.textContent = n.text;
      return upright;
    }
    if (n.kind === "symbol" && n.chip) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.dataset.inkChip = "1";
      chip.title = protectedContent;
      chip.style.cssText =
        "display:inline-block;padding:0 5px;margin:0 2px;border:1px solid #cbd5e1;border-radius:3px;font:12px/1.3 system-ui,-apple-system,sans-serif;background:#f8fafc;color:#475569;vertical-align:baseline;cursor:pointer";
      chip.style.maxWidth = "100%";
      chip.style.overflowWrap = "anywhere";
      chip.dir = "ltr";
      chip.textContent = n.text;
      if (inMath) {
        const wrap = math("mtext");
        wrap.append(chip);
        return wrap;
      }
      return chip;
    }
    if (n.kind === "symbol" && n.prose && !n.reference) {
      const part = document.createElement("span");
      part.textContent = n.text;
      return part;
    }
    if (inMath && n.kind === "row" && (n.presentation === "math" || n.presentation === "display")) {
      const row = math("mrow");
      for (const item of n.items) row.append(draw(item, true));
      return row;
    }
    if (n.kind === "row" && (n.presentation || n.color || n.scale !== undefined)) {
      return drawPresentation(n, draw, inMath);
    }
    if (n.kind === "symbol" && n.reference) {
      if (n.citation) return renderCitation(n.citation);
      const link = document.createElement("span");
      link.style.color = "#185fb0";
      link.textContent = n.text;
      if (n.destination !== undefined) {
        link.dataset.inkDestination = String(n.destination);
        if (n.equationTarget) link.dataset.inkEquationTarget = n.equationTarget;
        if (n.pageReference) link.dataset.inkPageReference = "true";
        link.tabIndex = 0;
        link.setAttribute("role", "link");
        link.style.cursor = "pointer";
        link.style.color = "var(--scient-latex-link-color,inherit)";
      }
      return link;
    }
    if (inMath && n.kind === "run" && (n.cellBoundary || n.exit)) {
      // A zero-width inline box still has a line height. Inside an
      // accented group that invisible strut raises the mark. A MathML
      // space anchors the caret on the baseline without adding height.
      const anchor = math("mspace");
      anchor.setAttribute("width", "0");
      anchor.setAttribute("data-ink-boundary", "");
      const index = indices.get(n.from);
      if (index !== undefined) anchor.setAttribute("data-ink-field", String(index));
      anchor.append(document.createTextNode(""));
      return anchor;
    }
    if (inMath && n.kind === "symbol" && n.space) {
      const space = math("mspace");
      if (n.space.text) setMathStyle(space, "text");
      if (n.space.width < 0) space.style.marginInlineStart = cssLength(n.space);
      else space.setAttribute("width", cssLength(n.space));
      return space;
    }
    if (inMath && n.kind === "symbol" && !n.text.trim()) {
      // Explicit thin spaces and quads have no operator side bearings.
      const space = math("mtext");
      space.textContent = n.text;
      return space;
    }
    if (n.kind === "symbol" || n.kind === "run") {
      if (
        inMath &&
        n.kind === "run" &&
        !n.upright &&
        n.text.length > 1 &&
        /[a-zA-Zα-ω\s=+\-<>(),;:/|]/u.test(n.text)
      ) {
        const index = indices.get(n.from);
        if (
          !alphabet &&
          index !== undefined &&
          // Drawn alone, a leading sign would be unary.
          !(b.display && prior && n.text.startsWith("+")) &&
          n.text.length <= 128 &&
          /^[a-zA-Z0-9+=.(),]+$/u.test(n.text)
        ) {
          const rendered = renderMath?.(n.text);
          if (rendered && rendered.textContent === n.text) {
            rendered.setAttribute("data-ink-field", String(index));
            return rendered;
          }
        }
        // One source field, several typographic atoms. Let MathML space
        // operators and punctuation, without adding characters to the field.
        const group = math("mrow");
        if (index !== undefined) group.setAttribute("data-ink-field", String(index));
        let previous = "";
        for (const [token] of n.text.matchAll(/\d+(?:\.\d+)?|\s+|:=|=:|./gu)) {
          // A definition sign is one relation. Keep both literal characters
          // for DOM caret offsets, with relation glue only on the outside.
          const definition = token === ":=" || token === "=:";
          const atom = math(
            /^\d/u.test(token)
              ? "mn"
              : definition || /^[=+\-<>(),;:/|]$/u.test(token)
                ? "mo"
                : "mi",
          );
          atom.textContent = token === "-" ? "\u2212" : token;
          typesetAtom(atom, atom.textContent);
          const kind = alphabet && letterClass(token);
          const own = kind && alphabet?.[kind];
          if (own) applyFace(atom, own);
          if (token === "+" || token === "-") spaceSign(atom, !!b.display, prior, previous);
          if (definition) {
            atom.style.fontFamily = "KaTeX_Main,math";
            atom.setAttribute("lspace", "0.27778em");
            atom.setAttribute("rspace", "0.27778em");
          }
          if (/^\s+$/u.test(token)) atom.style.fontSize = "0";
          else previous = token;
          if (/^[()[\]]$/u.test(token)) {
            atom.style.fontFamily = "KaTeX_Main,math";
          }
          group.append(atom);
        }
        if (alphabet && index !== undefined) mapAlphabetField(group, n.text);
        return group;
      }
      const r = inMath
        ? math(
            n.kind === "run" && n.upright
              ? "mtext"
              : (n.kind === "symbol" && !/^\p{Letter}$/u.test(n.text) && letter !== "digit") ||
                  /^[()[\]|/=+\-<>\u2264\u2265\u2212\u00d7\u2248\u2208,;]$/u.test(n.text)
                ? "mo"
                : /^\d+$/u.test(n.text)
                  ? "mn"
                  : "mi",
          )
        : document.createElement(
            n.kind === "run" && n.style
              ? (
                  {
                    bold: "strong",
                    italic: "em",
                    underline: "u",
                    code: "code",
                    strike: "s",
                  } as const
                )[n.style]
              : "span",
          );
      if (!inMath && n.kind === "run" && n.style === "code") {
        r.style.fontFamily = "var(--scient-latex-mono-font,monospace)";
        r.style.fontSize = ".9em";
      }
      const index = indices.get(n.from);
      r.textContent =
        inMath && n.kind === "run" && !n.upright && n.text === "-" ? "\u2212" : n.text || "\u200b";
      if (inMath && r instanceof MathMLElement) typesetAtom(r, r.textContent);
      if (face && r instanceof MathMLElement) {
        applyFace(r, face);
        if (index !== undefined) mapAlphabetField(r, n.text);
      }
      // Each text atom is a separate MathML box. Keep its word spaces at the edges.
      if (inMath && n.kind === "run" && n.upright && /^ | $/u.test(n.text))
        r.style.whiteSpace = "pre";
      if (
        inMath &&
        r instanceof MathMLElement &&
        r.localName === "mo" &&
        (n.text === "+" || n.text === "-")
      )
        spaceSign(r, !!b.display, prior);
      if (inMath && n.kind === "symbol" && n.operatorPrefix) {
        r.setAttribute("data-ink-operator-prefix", "");
        r.style.textTransform = "none";
      }
      if (inMath && n.delimiterSize !== undefined) {
        const height = String(n.delimiterSize) + "em";
        r.setAttribute("stretchy", "true");
        r.setAttribute("symmetric", "true");
        r.setAttribute("minsize", height);
        r.setAttribute("maxsize", height);
      }
      if (inMath && n.kind === "symbol" && n.text.endsWith("(")) r.setAttribute("rspace", "0");

      if (index !== undefined) r.setAttribute("data-ink-field", String(index));
      if (!n.text && b.placeholder && index === b.fields.length - 1) {
        r.setAttribute("style", "display:inline-block;min-width:1px");
        const wrap = document.createElement("span");
        const hint = document.createElement("span");
        hint.dataset.inkGuide = "1";
        hint.setAttribute("aria-hidden", "true");
        hint.style.cssText = "color:#94a3b8;font-style:italic;pointer-events:none;user-select:none";
        hint.textContent = b.placeholder;
        wrap.append(r, hint);
        return wrap;
      }
      if (n.kind === "run" && (n.exit || (inMath && !n.upright && /^\s+$/u.test(n.text)))) {
        r.setAttribute("style", "display:inline-block;width:0;white-space:normal");
        return r;
      }
      if (!n.text) {
        r.setAttribute("style", "display:inline-block;min-width:.55em;min-height:1em");
        if (n.kind === "run" && n.math) {
          // Reserve the KaTeX Math H advance and cap box. The same .15em
          // guide margin as a filled cell sits outside its layout width.
          r.setAttribute(
            "style",
            "display:inline-block;box-sizing:content-box;width:.83em;height:.75em;padding:.15em;margin:-.15em;line-height:1;overflow:hidden",
          );
          r.classList.add("scient-latex-scope-outline", "ink-empty-slot");
          r.setAttribute("data-guide", "vacant");
        }
      }
      return r;
    }
    if (n.kind === "row") {
      if (inMath && (n.raise || n.lap)) {
        const { raise: _raise, lap: _lap, ...content } = n;
        return placeBox(draw(content, true), n);
      }
      const r = inMath ? math("mrow") : document.createElement("span");
      if (n.mathStyle && r instanceof MathMLElement) setMathStyle(r, n.mathStyle);
      if (n.mathClass && r instanceof MathMLElement) {
        r.setAttribute("data-ink-operator", "");
        r.style.marginInline = n.mathClass === "relation" ? "0.27778em" : "0.22222em";
      }
      if (n.mathGroup) {
        r.setAttribute("data-ink-argument", "");
        const face =
          n.mathGroup === "sans" ? "SansSerif" : n.mathGroup === "mono" ? "Typewriter" : "Main";
        r.style.setProperty("--ink-alphabet", "KaTeX_" + face + ",serif");
        r.style.setProperty("--ink-slant", n.mathGroup === "italic" ? "italic" : "normal");
      }
      let previous: InkNode | undefined;
      for (const [index, v] of n.items.entries()) {
        const child = draw(v, inMath, previous);
        if (
          inMath &&
          v.kind === "symbol" &&
          child.localName === "mo" &&
          operatorName.test(v.text)
        ) {
          let after = index + 1;
          // Ignore editable source blanks, preserving explicit spacing atoms.
          let next = n.items[after];
          while (next?.kind === "run" && !next.text.trim()) next = n.items[++after];
          spaceOperator(child, previous, next);
        }
        r.append(child);
        if (inMath && ((v.kind !== "run" && v.kind !== "symbol") || v.text.trim())) previous = v;
      }
      if (inMath && (n.formula || n.mathClass)) trimEdges(r);
      if (n.stretchFences) {
        // Chromium reserves the width of the largest slash it could use. Beside one line of
        // text the delimiter has its natural size, so leave that one alone.
        const oneLine = n.items.slice(1, -1).every((v) => v.kind === "run" || v.kind === "symbol");
        for (const fence of [r.firstElementChild, r.lastElementChild]) {
          if (fence?.localName !== "mo") continue;
          if (!oneLine || !/^[/\\]$/u.test(fence.textContent))
            fence.setAttribute("stretchy", "true");
        }
      }
      // Use the bundled display-size parentheses only for simple
      // fractions. Nested tall material still needs native stretching.
      if (
        inMath &&
        n.stretchFences &&
        n.items.some(
          (v) => v.kind === "frac" && (v.displayStyle || (b.display && !b.table && !v.compact)),
        ) &&
        r.firstElementChild?.textContent === "(" &&
        r.lastElementChild?.textContent === ")" &&
        document.fonts.check("1em KaTeX_Size3") &&
        Array.from(document.fonts).some(
          (face) => face.family === "KaTeX_Size3" && face.status === "loaded",
        ) &&
        !r.querySelector("mtable,mfrac mfrac,msqrt,mroot,munder,mover,munderover")
      ) {
        r.style.paddingRight = ".16em";
        for (const fence of [r.firstElementChild, r.lastElementChild]) {
          if (fence instanceof MathMLElement && fence.localName === "mo") {
            fence.style.fontFamily = "KaTeX_Size3,math";
            fence.style.transform = "scale(.92)";
            fence.setAttribute("stretchy", "false");
          }
        }
      }
      return r;
    }
    if (n.kind === "grid") {
      const grid = math("mtable");
      grid.setAttribute("style", "border-collapse:separate;border-spacing:0;vertical-align:middle");
      if (n.env === "aligned") grid.dataset.inkAligned = "";
      if (["round", "square", "brace", "bar", "doubleBar", "plain"].includes(n.env)) {
        grid.style.fontFamily = "math";
      }
      for (const [index, row] of n.rows.entries()) {
        const tr = math("mtr");
        for (const [column, cell] of row.entries()) {
          const td = math("mtd");
          const aligned = n.env === "aligned";
          const align = aligned
            ? column % 2
              ? "left"
              : "right"
            : n.env === "cases" || n.env === "array"
              ? "left"
              : "center";
          const pad = aligned
            ? column % 2 || column === 0
              ? "var(--ink-align-padding,.12em) 0"
              : "var(--ink-align-padding,.12em) 0 var(--ink-align-padding,.12em) clamp(1em, 16cqi, 7em)"
            : n.env === "cases"
              ? column
                ? ".02em 0 .02em 1em"
                : ".02em 0"
              : ".045em .43em";
          const gap = n.gaps?.[index] ?? 0;
          td.setAttribute(
            "style",
            "text-align:" +
              align +
              ";padding:" +
              pad +
              ";" +
              (gap ? "padding-bottom:" + gap + "pt;" : "") +
              "vertical-align:baseline",
          );
          // MathML lays out the cell's inferred row as a block. Align the
          // block as well as its text so short operands finish at the same
          // relation and mixed-width matrix entries share a column centre.
          td.style.justifyItems = align === "right" ? "end" : align === "left" ? "start" : "center";
          // A matrix suppresses the outer half of each end column's gap.
          // Retain the same narrow gutter as the caret guide at each fence.
          if (!aligned && n.env !== "cases" && n.env !== "array") {
            if (column === 0) td.style.paddingInlineStart = ".15em";
            if (column === row.length - 1) td.style.paddingInlineEnd = ".15em";
          }
          if (aligned) td.style.mathStyle = "normal";
          td.append(draw(cell, true));
          tr.append(td);
        }
        grid.append(tr);
      }
      if (n.env === "cases") {
        const group = math("mrow"),
          brace = math("mo");
        brace.textContent = "{";
        brace.setAttribute("stretchy", "true");
        brace.setAttribute("symmetric", "true");
        brace.setAttribute("minsize", "1.2em");
        group.setAttribute("data-ink-fenced", "");
        group.style.position = "relative";
        // Align the rows to the math axis without shifting the brace.
        grid.style.transform = "translateY(.24em)";
        grid.style.marginInlineStart = ".18em";
        brace.style.opacity = "0";
        group.append(brace, grid, braceOutline(true));
        return group;
      }
      const fences: Readonly<Record<string, [string, string]>> = {
        round: ["(", ")"],
        square: ["[", "]"],
        brace: ["{", "}"],
        bar: ["|", "|"],
        doubleBar: ["\u2016", "\u2016"],
      };
      const pair = fences[n.env];
      if (!pair) return grid;
      const row = math("mrow"),
        left = math("mo"),
        right = math("mo");
      left.textContent = pair[0];
      right.textContent = pair[1];
      for (const fence of [left, right]) {
        fence.setAttribute("stretchy", "true");
        fence.setAttribute("symmetric", "true");
        fence.setAttribute("minsize", "1.2em");
      }
      row.setAttribute("data-ink-fenced", "");
      row.append(left, grid, right);
      return row;
    }
    if (n.kind === "frac") {
      const r = math("mfrac");
      // TeX leaves a small side bearing around a display fraction, even
      // when neither side has an explicit delimiter.
      if (n.displayStyle || (b.display && !b.table && !n.compact)) r.style.marginInline = ".03em";
      if (n.compact) r.style.mathStyle = "compact";
      if (n.displayStyle) r.style.mathStyle = "normal";
      if (n.binom) r.setAttribute("linethickness", "0");
      const bottom = draw(n.bottom, true);
      // In compact fonts the denominator can touch the fraction rule.
      if (n.compact && !n.binom && bottom instanceof MathMLElement)
        bottom.style.paddingTop = ".1em";
      r.append(draw(n.top, true), bottom);
      if (n.binom) {
        const group = math("mrow");
        const open = math("mo");
        open.textContent = "(";
        const close = math("mo");
        close.textContent = ")";
        group.append(open, r, close);
        return group;
      }
      return r;
    }
    if (n.kind === "root") {
      if (n.index) {
        const r = math("mroot");
        r.append(draw(n.body, true), draw(n.index, true));
        return r;
      }
      const r = math("msqrt");
      r.append(draw(n.body, true));
      return r;
    }
    // Movable limits stack in display equations and sit beside inline operators.
    const limits =
      n.placement !== undefined
        ? n.placement !== "side"
        : n.base.kind === "symbol" &&
          /^(?:[\u2211\u220f\u2210\u22c2\u22c3\u22c0\u22c1\u2a01\u2a02\u2a00]|lim(?: inf| sup)?|inf|sup|min|max|det|gcd|Pr)$/u.test(
            n.base.text,
          );
    const script = n.sub ? (n.sup ? "msubsup" : "msub") : "msup";
    const stacked = { msub: "munder", msup: "mover", msubsup: "munderover" };
    const r = math(limits ? stacked[script] : script);
    let base = draw(n.base, true);
    if ((n.base.kind === "symbol" || n.base.kind === "run") && n.base.delimiterSize !== undefined) {
      // A script base has no sibling to stretch against. Give an explicitly
      // sized fence its own row and a non-editable strut about the math axis.
      const group = math("mrow");
      const strut = math("mspace");
      const half = n.base.delimiterSize / 2;
      strut.setAttribute("height", half + 0.25 + "em");
      strut.setAttribute("depth", half - 0.25 + "em");
      group.append(strut, base);
      base = group;
    }
    // Preserve the editable base without detaching a leading superscript
    // from the preceding name or affiliation.
    if (n.base.kind === "run" && !n.base.text && n.sup && !n.sub && base instanceof MathMLElement) {
      base.style.minWidth = "1px";
    }
    if (n.placement === "stretch" && base instanceof MathMLElement) {
      base.setAttribute("stretchy", "true");
      base.setAttribute("minsize", "1.4em");
      base.style.fontFamily = "'Latin Modern Math',math";
    }
    if (limits) {
      base.setAttribute(
        "movablelimits",
        String(n.placement !== "stacked" && n.placement !== "stretch"),
      );
      r.setAttribute("data-ink-limits", script);
    }
    if (
      base instanceof MathMLElement &&
      n.sup &&
      n.base.kind === "run" &&
      /^[A-Z]$/u.test(n.base.text)
    )
      base.style.paddingInlineEnd = ".1em";
    r.append(base);
    for (const part of [n.sub, n.sup]) {
      if (!part) continue;
      const child = draw(part, true);
      if (child instanceof MathMLElement && !limits) {
        child.style.fontSize = "var(--ink-script-size,.75em)";
        if (part === n.sup && !n.sub && n.base.kind === "run" && /^[A-Za-z0-9]$/u.test(n.base.text))
          child.style.transform = "translateY(.12em)";
      }
      tightenScript(child);
      if (n.placement === "stretch" && child instanceof MathMLElement)
        child.style.paddingInline = ".35em";
      r.append(child);
    }
    return r;
  }

  return drawIn();
}
