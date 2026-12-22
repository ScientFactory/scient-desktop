import { pdfTextLayerHasOcr } from "./ocr/pdfOcrText";

const hebrew = /^[\p{Script=Hebrew} ]+[.]?$/u;
const token = /^(?:[0-9]+|[A-Za-z]+)$/;
const original = new WeakMap<Element, HTMLElement>();
const repaired = new WeakSet<HTMLElement>();

export function hasReorderedText(layer: HTMLElement) {
  return repaired.has(layer);
}

/** The original span at this position, for targets captured in PDF.js extraction order. */
export function sourceSpan(span: Element) {
  return original.get(span);
}

// Compare boxes in the unrotated page's coordinates even after a viewer rotation.
// A common translation of all three boxes cancels in the gap and baseline checks.
function bounds(span: HTMLElement, rotation: string | undefined) {
  const r = span.getBoundingClientRect();
  switch (rotation) {
    case "90":
      return { left: r.top, right: r.bottom, height: r.width, bottom: -r.left };
    case "180":
      return { left: -r.right, right: -r.left, height: r.height, bottom: -r.top };
    case "270":
      return { left: -r.bottom, right: -r.top, height: r.width, bottom: r.right };
    default:
      return r;
  }
}

// Between Hebrew runs, digits stay inside the RTL run. A Latin word can
// instead be the centre of a correctly ordered LTR line. Require a nearby
// Hebrew line ending at the same right margin. Justified lines share both
// margins, so also require a sentence ending at the left in that case.
function rtlNeighbour(
  wrapper: Element | null,
  rotation: string | undefined,
  line: { left: number; right: number; bottom: number; height: number; endsAtLeft: boolean },
) {
  const span = wrapper?.lastElementChild;
  if (!(span instanceof HTMLElement) || span.dir !== "rtl" || !/[א-ת]/.test(span.textContent))
    return false;
  const box = bounds(span, rotation);
  const distance = Math.abs(box.bottom - line.bottom) / line.height;
  return (
    distance >= 0.7 &&
    distance <= 2.5 &&
    Math.abs(box.right - line.right) < 0.3 * line.height &&
    (Math.abs(box.left - line.left) > 0.5 * line.height || line.endsAtLeft)
  );
}

function candidate(middle: HTMLElement, layer: HTMLElement) {
  const rotation = layer.dataset.mainRotation;
  const left = middle.previousElementSibling;
  const right = middle.nextElementSibling;
  if (!left || !right || !left.matches(".markedContent") || !right.matches(".markedContent"))
    return;
  // Match one complete line: [break, Hebrew] [space, token] [space, Hebrew].
  // Empty marked-content wrappers sometimes precede the next line break.
  const br = left.firstElementChild instanceof HTMLBRElement ? left.firstElementChild : null;
  // PDF.js omits the leading break on the first line of a page.
  if (!br && layer.querySelector("br, span[dir]") !== left.firstElementChild) return;
  const space = right.firstElementChild;
  if (
    left.childElementCount !== (br ? 2 : 1) ||
    right.childElementCount !== 2 ||
    space?.textContent !== " "
  )
    return;
  let next = right.nextElementSibling;
  while (next?.matches(".markedContent:empty")) next = next.nextElementSibling;
  if (
    next?.firstElementChild?.localName !== "br" &&
    next?.localName !== "br" &&
    !next?.matches(".endOfContent")
  )
    return;
  const a = left.lastElementChild;
  const b = middle.lastElementChild;
  const c = right.lastElementChild;
  if (
    !(a instanceof HTMLElement && b instanceof HTMLElement && c instanceof HTMLElement) ||
    original.has(a) ||
    a.dir !== "rtl" ||
    b.dir !== "ltr" ||
    c.dir !== "rtl" ||
    !hebrew.test(a.textContent) ||
    !hebrew.test(c.textContent) ||
    !token.test(b.textContent) ||
    [a, b, c].some((span) => span.style.getPropertyValue("--rotate"))
  )
    return;
  const l = bounds(a, rotation);
  const m = bounds(b, rotation);
  const r = bounds(c, rotation);
  const em = m.height;
  if (
    !em ||
    ![l, r].every(
      (rect) =>
        Math.abs(rect.bottom - m.bottom) < em * 0.15 && Math.abs(rect.height - em) < em * 0.25,
    ) ||
    ![m.left - l.right, r.left - m.right].every((gap) => gap >= -0.25 && gap < em * 0.8)
  )
    return;
  if (/^[A-Za-z]/.test(b.textContent)) {
    let previous = left.previousElementSibling;
    while (previous?.matches(".markedContent:empty")) previous = previous.previousElementSibling;
    const line = {
      left: l.left,
      right: r.right,
      bottom: m.bottom,
      height: em,
      endsAtLeft: a.textContent.endsWith("."),
    };
    if (!rtlNeighbour(previous, rotation, line) && !rtlNeighbour(next, rotation, line)) return;
  }
  return () => {
    // Keep PDF.js's positioned spans, marked-content identities and Find mapping intact.
    // The break stays first and the intervening spaces stay between words.
    original.set(a, c);
    original.set(c, a);
    if (br) right.prepend(br);
    left.prepend(space);
    left.before(right, middle);
  };
}

/** A few tagged PDFs emit each Hebrew run correctly but the runs in physical left-to-right order. */
export function repairPdfReadingOrder(layer: HTMLElement) {
  if (!/[א-ת]/.test(layer.textContent) || pdfTextLayerHasOcr(layer)) return;
  const pending = [];
  for (const middle of layer.querySelectorAll<HTMLElement>(".markedContent")) {
    if (
      middle.childElementCount !== 2 ||
      middle.firstElementChild?.textContent !== " " ||
      middle.lastElementChild?.getAttribute("dir") !== "ltr"
    )
      continue;
    const apply = candidate(middle, layer);
    if (apply) pending.push(apply);
  }
  // Read all geometry before changing the tree, including on pages with many lines.
  if (pending.length) repaired.add(layer);
  for (const apply of pending) apply();
}
