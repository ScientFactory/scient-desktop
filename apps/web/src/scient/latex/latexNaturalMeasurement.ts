import type { EditorView } from "@tiptap/pm/view";

const typographyProperties = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-align",
  "white-space",
  "direction",
  "unicode-bidi",
  "vertical-align",
] as const;

const hosts = new WeakMap<EditorView, HTMLElement>();
const previewStyles = new Map<string, string>();
export function resetNaturalMeasurement(view: EditorView) {
  hosts.get(view)?.remove();
  hosts.delete(view);
}

const breakHints = new Map<number, number[]>();
export interface OpeningLines {
  previous: Map<number, number[]>;
  measured: Map<number, number[]>;
  reused: number;
}
const sessions = new WeakMap<EditorView, OpeningLines>();
export function trackOpeningLines(view: EditorView, lines: OpeningLines) {
  sessions.set(view, lines);
  return () => {
    if (sessions.get(view) === lines) sessions.delete(view);
  };
}

function runKey(text: string) {
  let key = text.length;
  for (let index = 0; index < text.length; index++)
    key = Math.imul(key ^ text.charCodeAt(index), 16777619);
  return key;
}

/** Find line starts with logarithmic searches, including wrapped runs inside formatting marks. */
export function naturalTextLines(
  text: globalThis.Node,
  range: Range,
  view?: EditorView,
): { offset: number; top: number; bottom: number; right: number; hyphenated: boolean }[] {
  const value = text.textContent ?? "";
  const length = value.length;
  if (!length) return [];
  range.selectNodeContents(text);
  const rectangles = [...range.getClientRects()].filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  const key =
    length >= 48 && rectangles.length > 1 && rectangles.length <= 128 ? runKey(value) : undefined;
  const session = view && key !== undefined ? sessions.get(view) : undefined;
  const memory = key === undefined ? undefined : breakHints.get(key);
  const restored = memory || key === undefined ? undefined : session?.previous.get(key);
  let candidate = 1;
  const glyphs = (offset: number) => {
    range.setStart(text, offset);
    range.setEnd(text, offset + 1);
    return [...range.getClientRects()].filter((box) => box.width > 0);
  };
  let start = 0;
  const lines = rectangles.flatMap((rect, index) => {
    // Most inline runs fit on a single line. Confirm that the first glyph
    // belongs to this box before paying for a binary search through the run.
    if (index === 0 && rectangles.length === 1 && /^\S/.test(value) && !/[\r\n]/.test(value))
      return [
        { offset: 0, top: rect.top, bottom: rect.bottom, right: rect.right, hyphenated: false },
      ];
    if (index === 0 && length > 2) {
      range.setStart(text, 0);
      range.setEnd(text, 1);
      const first = [...range.getClientRects()].findLast((box) => box.width > 0);
      if (first && Math.abs(first.top - rect.top) < 0.5)
        return [
          { offset: 0, top: rect.top, bottom: rect.bottom, right: rect.right, hyphenated: false },
        ];
    }
    // Recheck the first glyph and its predecessor against current layout.
    // Multiple rectangles can share a line, so advance by text position.
    while (restored && candidate < restored.length && restored[candidate]! <= start) candidate++;
    const hint = memory?.[index] ?? restored?.[candidate];
    if (hint !== undefined && hint > start && hint < length && index > 0) {
      const current = glyphs(hint);
      const top = current.at(-1)?.top;
      // A collapsed trailing space can have no positive-width glyph. Use
      // the same range boundary as the binary search in that case.
      if (
        top !== undefined &&
        Math.abs(top - rect.top) < 0.5 &&
        (glyphs(hint - 1).at(-1)?.top ?? range.getBoundingClientRect().top) < rect.top - 0.5
      ) {
        if (!memory && session) session.reused++;
        start = hint;
        return [
          {
            offset: start,
            top: rect.top,
            bottom: rect.bottom,
            right: rect.right,
            hyphenated: current.length > 1,
          },
        ];
      }
    }
    let low = start,
      high = length;
    // Each new upper bound is itself a measured glyph. When the bounds
    // meet, the last such probe already describes the winning offset.
    let hyphenated = false;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      range.setStart(text, middle);
      range.setEnd(text, Math.min(length, middle + 1));
      // The first letter after a hyphenation break also reports the hyphen
      // left on the previous line; its own glyph box is the last with width.
      const boxes = range.getClientRects();
      let glyph: DOMRect | undefined;
      let multiple = false;
      for (let i = boxes.length - 1; i >= 0; i--) {
        const box = boxes[i]!;
        if (box.width <= 0) continue;
        if (glyph) {
          multiple = true;
          break;
        }
        glyph = box;
      }
      if ((glyph ?? range.getBoundingClientRect()).top < rect.top - 0.5) low = middle + 1;
      else {
        high = middle;
        hyphenated = middle > 0 && multiple;
      }
    }
    start = low;
    if (start >= length) return [];
    return [{ offset: start, top: rect.top, bottom: rect.bottom, right: rect.right, hyphenated }];
  });
  if (key !== undefined && lines.length === rectangles.length) {
    if (breakHints.size >= 2048 && !memory) breakHints.delete(breakHints.keys().next().value!);
    const offsets = lines.map((line) => line.offset);
    breakHints.set(key, offsets);
    if (session && session.measured.size < 2048 && offsets[0] === 0) {
      const starts = offsets.filter((offset, i) => !i || offset !== offsets[i - 1]);
      if (starts.length > 1 && starts.every((offset, i) => !i || offset > starts[i - 1]!))
        session.measured.set(key, starts);
    }
  }
  return lines;
}

/** Reveal a bounded run for one synchronous layout. Restore it before the next paint. */
export function withVisibleBlocks<T>(view: EditorView, blocks: HTMLElement[], read: () => T): T {
  const observer = (view as EditorView & { domObserver: { stop(): void; start(): void } })
    .domObserver;
  const previous = blocks.map((block) => block.style.contentVisibility);
  observer.stop();
  try {
    for (const block of blocks) block.style.contentVisibility = "visible";
    return read();
  } finally {
    blocks.forEach((block, index) => {
      block.style.contentVisibility = previous[index]!;
    });
    observer.start();
  }
}

// Chromium lays boxes out on a 1/64 px grid and truncates a written length onto it. A zoomed
// rect divided by the zoom lands a float error below the live width, and truncation then makes
// the copy one unit narrower, enough to move a word that just fit to the next line.
const layoutUnits = 64;
const toLayoutGrid = (pixels: number) => Math.round(pixels * layoutUnits) / layoutUnits;

/** Untransformed border-box width from layout, or undefined where CSS resolves no length. */
function layoutWidth(style: CSSStyleDeclaration) {
  let width = parseFloat(style.width);
  if (style.boxSizing === "content-box")
    for (const side of [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ])
      width += parseFloat(side) || 0;
  return Number.isFinite(width) ? width : undefined;
}

/** The paper's transform scale. Paper widths such as A4 are fractional; offsetWidth rounds them. */
export function paperZoom(view: EditorView, paper = view.dom.getBoundingClientRect()) {
  return paper.width / (layoutWidth(getComputedStyle(view.dom)) || view.dom.offsetWidth || 1);
}

const pageClasses = new Set(["scient-paged-hyphen", "scient-paged-line"]);
/**
 * ProseMirror wraps decorated text in a span holding only the decorations' attributes, but
 * patches them onto an inline node's own element. Only the text wrapper can be unwrapped;
 * a formula or command keeps its element and the styles that size it.
 */
function pageWrapper(node: globalThis.Node) {
  return (
    node instanceof HTMLSpanElement &&
    node.childNodes.length === 1 &&
    node.firstChild instanceof Text &&
    node.classList.length > 0 &&
    [...node.classList].every((name) => pageClasses.has(name)) &&
    [...node.attributes].every(({ name }) => name === "class" || name === "style")
  );
}

/** Read natural content without page gaps, admitting fields or changing selection. */
export function measureNatural<T>(
  view: EditorView,
  original: HTMLElement,
  measure: (
    copy: HTMLElement,
    sourceAt: (node: globalThis.Node, offset: number) => number,
    copied: (element: Element) => HTMLElement | undefined,
  ) => T,
  live = false,
): T {
  if (live) {
    const read = () =>
      measure(
        original,
        (node, offset) => view.posAtDOM(node, offset),
        (element) => (element instanceof HTMLElement ? element : undefined),
      );
    if (original.style.contentVisibility === "visible") return read();
    const selection = original.ownerDocument.getSelection();
    if (
      selection?.isCollapsed &&
      original.contains(selection.anchorNode) &&
      original.checkVisibility?.({ contentVisibilityAuto: true }) === true
    )
      return read();
    return withVisibleBlocks(view, [original], read);
  }
  const document = original.ownerDocument;
  const positions = new WeakMap<globalThis.Node, number>();
  const copies = new WeakMap<Element, HTMLElement>();
  const scale = paperZoom(view);
  const typography = new Array<string>(typographyProperties.length);
  // Chromium hyphenates a word only within one text node. Where a page break splits a word,
  // the drawn hyphen, the gap and a shifted line split its text; natural lines must break as
  // if no page did, otherwise each pass moves the break back and forth. Unwrap those
  // decorations and rejoin text that is contiguous in the document, so offsets stay exact.
  const append = (parent: globalThis.Node, node: globalThis.Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      let position: number | undefined;
      try {
        position = view.posAtDOM(node, 0);
      } catch {
        /* Atom captions have no document text offsets. */
      }
      const before = parent.lastChild;
      if (
        position !== undefined &&
        before instanceof Text &&
        positions.get(before) === position - before.length
      ) {
        before.appendData(node.textContent ?? "");
        return;
      }
      const text = document.createTextNode(node.textContent ?? "");
      if (position !== undefined) positions.set(text, position);
      parent.appendChild(text);
    } else if (pageWrapper(node)) for (const child of node.childNodes) append(parent, child);
    else {
      const copy = clone(node);
      if (copy) parent.appendChild(copy);
    }
  };
  const clone = (node: globalThis.Node): HTMLElement | null => {
    if (
      !(node instanceof HTMLElement || node instanceof SVGElement) ||
      node.matches(".scient-latex-pagination-gap,.scient-latex-table-page-gap,[data-paged-repeat]")
    )
      return null;
    const atom = node.matches("math-field,.scient-latex-math-preview,img,canvas,svg");
    const copy = document.createElement(
      atom ? "span" : node.tagName.includes("-") ? "div" : node.tagName,
    );
    copies.set(node, copy);
    if (node.matches(".node-latexInlineMath,[data-paged-passive-root=macro]")) {
      try {
        positions.set(copy, view.posAtDOM(node, 0));
      } catch {
        /* A detached view cannot contribute a document line boundary. */
      }
    }
    for (const attr of node.attributes)
      if (
        attr.name !== "contenteditable" &&
        attr.name !== "id" &&
        // A lone copy has no paragraph after it to run into.
        !(node === original && attr.name === "data-latex-run-in") &&
        (!attr.name.startsWith("data-paged") ||
          attr.name === "data-paged-measurement" ||
          attr.name === "data-paged-passive-root")
      )
        copy.setAttribute(attr.name, attr.value);
    // A detached statement loses its preceding sibling and the combined
    // environment skip. Carry over the resolved margin from the live pair.
    if (node.matches(".scient-latex-scientific-structure") && node.parentElement === original)
      copy.style.marginBlockStart = getComputedStyle(node).marginBlockStart;
    // Tags, classes and authored inline styles preserve descendant formatting.
    // Only the detached root and atoms need their inherited browser typography captured.
    if (
      node === original ||
      node instanceof HTMLInputElement ||
      node instanceof HTMLTextAreaElement
    ) {
      const style = getComputedStyle(node);
      // Detached style writes can invalidate Chromium's computed-style cache.
      for (let index = 0; index < typographyProperties.length; index++)
        typography[index] = style.getPropertyValue(typographyProperties[index]!);
      for (let index = 0; index < typographyProperties.length; index++)
        copy.style.setProperty(typographyProperties[index]!, typography[index]!);
    }
    if (node.matches(".scient-paged-line,.scient-paged-part")) {
      copy.style.removeProperty("top");
      copy.style.removeProperty("left");
      copy.style.removeProperty("transform");
    }
    copy.style.removeProperty("--scient-paged-top");
    copy.style.removeProperty("--scient-paged-left");
    copy.style.removeProperty("--scient-paged-flow-offset");
    copy.classList.remove("scient-paged-line", "scient-paged-part", "scient-paged-hyphen");
    if (node instanceof HTMLTextAreaElement && node.closest("figcaption")) {
      // A detached flex caption must retain the field's actual intrinsic size;
      // otherwise field-sizing can reserve an extra line above a longtable.
      const bounds = node.getBoundingClientRect();
      copy.style.width = `${toLayoutGrid(bounds.width / scale)}px`;
      copy.style.height = `${toLayoutGrid(bounds.height / scale)}px`;
      copy.style.setProperty("field-sizing", "fixed");
    }
    if (atom) {
      if (node.matches(".scient-latex-math-preview") && node.shadowRoot) {
        // Static MathLive markup retains its baseline without constructing an editable field.
        const shadow = copy.attachShadow({ mode: "open" });
        shadow.adoptedStyleSheets = node.shadowRoot.adoptedStyleSheets;
        for (const child of node.shadowRoot.childNodes) {
          if (child instanceof HTMLStyleElement) {
            const original = child.textContent ?? "";
            let css = previewStyles.get(original);
            if (css === undefined) {
              css = original.replace(/@font-face\s*\{[^}]*\}/gu, "");
              if (previewStyles.size >= 4) previewStyles.clear();
              previewStyles.set(original, css);
            }
            // Match passive reading views: shared adopted sheets couple later
            // style invalidation to every formula that adopted the sheet.
            const style = document.createElement("style");
            style.textContent = css;
            shadow.append(style);
          } else shadow.append(child.cloneNode(true));
        }
        return copy;
      }
      const bounds = node.getBoundingClientRect();
      Object.assign(copy.style, {
        display: getComputedStyle(node).display === "block" ? "block" : "inline-block",
        width: `${toLayoutGrid(bounds.width / scale)}px`,
        height: `${toLayoutGrid(bounds.height / scale)}px`,
      });
      // An empty box stands on the line. An open formula hangs below it by its depth, or its
      // line measures taller than it is drawn and the text below moves when a formula opens.
      const baseline = node.shadowRoot?.querySelector(".ML__strut")?.getBoundingClientRect().bottom;
      if (baseline !== undefined)
        copy.style.verticalAlign = `${toLayoutGrid((baseline - bounds.bottom) / scale)}px`;
      return copy;
    }
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
      copy.textContent = node.value;
    else for (const child of node.childNodes) append(copy, child);
    return copy;
  };
  const copy = clone(original)!;
  for (const root of copy.querySelectorAll("[data-paged-passive-root]")) root.normalize();
  let host = hosts.get(view);
  if (!host) {
    host = document.createElement("div");
    host.className = "scient-latex-visual-document scient-latex-visual-paper";
    host.dataset.paged = "true";
    host.inert = true;
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;contain:strict;height:0;margin:0;padding:0;min-height:0;";
    const documentStyle = getComputedStyle(view.dom);
    for (let index = 0; index < documentStyle.length; index++) {
      const name = documentStyle[index]!;
      if (name.startsWith("--")) host.style.setProperty(name, documentStyle.getPropertyValue(name));
    }
    hosts.set(view, host);
    document.body.append(host);
  }
  host.lang = original.closest<HTMLElement>("[lang]")?.lang ?? "";
  const sourceStyle = getComputedStyle(original);
  copy.style.display = sourceStyle.display;
  // Scoped declarations live on ancestors outside the cloned block. Preserve
  // their inherited values so measuring a table/group uses its actual skips.
  for (let index = 0; index < sourceStyle.length; index++) {
    const name = sourceStyle[index]!;
    if (
      name.startsWith("--scient-latex-") &&
      sourceStyle.getPropertyValue(name) !== host.style.getPropertyValue(name)
    )
      copy.style.setProperty(name, sourceStyle.getPropertyValue(name));
  }
  copy.style.position = "static";
  // Lines break exactly where the live block's own width breaks them.
  copy.style.width = `${toLayoutGrid(
    layoutWidth(sourceStyle) ?? original.getBoundingClientRect().width / scale,
  )}px`;
  copy.style.height = "auto";
  copy.style.margin = "0";
  copy.style.contentVisibility = "visible";
  // Skipping ink and revealing a block must keep its child margins inside the same box.
  copy.style.contain =
    sourceStyle.contentVisibility === "auto" ||
    /(?:layout|strict|content)/u.test(sourceStyle.contain) ||
    sourceStyle.position === "absolute"
      ? "layout style"
      : "none";
  copy.style.fontFamily = sourceStyle.fontFamily;
  copy.style.fontSize = sourceStyle.fontSize;
  copy.style.lineHeight = sourceStyle.lineHeight;
  host.style.width = copy.style.width;
  host.append(copy);
  try {
    return measure(
      copy,
      (node, offset) => {
        const position = positions.get(node);
        if (position === undefined) throw new Error("Unmapped natural measurement text");
        return position + offset;
      },
      (element) => copies.get(element),
    );
  } finally {
    copy.remove();
  }
}
