import type { InkDocument } from "@scientfactory/scientex/display";
import { continuationEntries, type measureDocument } from "./measure";

export function createPagination() {
  const tops: number[] = [];
  const pages: number[] = [];
  const pageStarts: number[] = [0];
  const pageHeights: number[] = [];
  const firstOnPage: number[] = [0];
  const noteTops: number[] = [];
  const pageFirstNote: number[] = [];
  const paintedHeights: number[] = [];
  const pageGaps: (number[] | undefined)[] = [];

  const appliedPageGaps = new WeakMap<HTMLElement, number[]>();
  function applyPageGaps(index: number, el: HTMLElement) {
    const list = el.hasAttribute("data-ink-list");
    const bibliography = el.hasAttribute("data-ink-bibliography");
    if (!bibliography && !list && !el.hasAttribute("data-ink-proof")) return;
    const split = pageGaps[index];
    if (split === appliedPageGaps.get(el)) return;
    if (split) appliedPageGaps.set(el, split);
    else appliedPageGaps.delete(el);
    let at = 0;
    if (bibliography || list) {
      // The space belongs outside the link target so scrolling and the
      // highlight land on the entry, never in the preceding page gap.
      for (const entry of el.querySelectorAll<HTMLElement>(continuationEntries)) {
        const gap = split?.[at++];
        if (list) entry.style.setProperty("--ink-item-break", gap ? gap + "px" : "");
        else entry.style.marginBlockStart = gap ? gap + "px" : "";
      }
      return;
    }
    for (const display of el.querySelectorAll<HTMLElement>(
      "[data-ink-display],[data-ink-paragraph-gap]",
    )) {
      display.style.paddingBlockStart = (split?.[at++] ?? 0) + "px";
      const end = split?.[at++] ?? 0;
      display.style.paddingBlockEnd = Math.max(0, end) + "px";
      display.style.marginBlockEnd = end < 0 ? end + "px" : "";
    }
  }

  return {
    tops,
    pages,
    pageStarts,
    pageHeights,
    firstOnPage,
    noteTops,
    pageFirstNote,
    paintedHeights,
    pageGaps,
    applyPageGaps,
  };
}

interface PageGeometry {
  paper: InkDocument;
  measurement: ReturnType<typeof measureDocument>;
  embedded: boolean;
  marginTop: number;
  marginBottom: number;
  pageHeight: number;
  pageGap: number;
  size: number;
}

export function paginateRows(
  state: ReturnType<typeof createPagination>,
  geometry: PageGeometry,
  first?: number,
  last = first,
) {
  const {
    tops,
    pages,
    pageStarts,
    pageHeights,
    firstOnPage,
    noteTops,
    pageFirstNote,
    paintedHeights,
    pageGaps,
  } = state;
  const { paper, measurement, embedded, marginTop, marginBottom, pageHeight, pageGap, size } =
    geometry;
  const { heights, measured } = measurement;
  // A shorter first row might fit on the previous page. Only resume for
  // height corrections, never across geometry changes or block splices.
  const partial = embedded && first !== undefined && last !== undefined;
  let resume = partial ? Math.max(0, (pages[first] ?? 1) - 2) : 0;
  // A continuation page starts inside a block. Recompute from the
  // sheet containing its first line, including any earlier blocks.
  while (resume > 0 && pages[firstOnPage[resume]!]! < resume + 1) resume--;
  let top = marginTop + pageStarts[resume]!,
    page = resume + 1,
    used = 0,
    breakBefore = false;
  let reserved = 0;
  const notes: number[] = [];
  // Heading skips have a finite shrink component in TeX. Spend it only
  // when it avoids a break, never on a line box or a formula. As with
  // the first heading on a sheet, shift its empty leading inset up.
  const flexible: { index: number; available: number }[] = [];
  let capacity = 0;
  function shrinkBefore(end: number, need: number) {
    let shift = 0;
    let budget = capacity;
    for (let k = 0; k < flexible.length; k++) {
      const skip = flexible[k]!;
      if (!skip.available) continue;
      const amount = Math.round(((need - shift) * skip.available) / budget);
      budget -= skip.available;
      skip.available -= amount;
      shift += amount;
      for (let j = skip.index; j < (flexible[k + 1]?.index ?? end); j++) tops[j]! -= shift;
    }
    capacity -= shift;
    used -= shift;
  }

  // Once a sheet breaks, distribute its remaining room across displays.
  // Natural heights stay untouched. Never move a break, split a formula
  // or stretch a forced break or the last sheet of the document.
  function stretchDisplays(end: number) {
    const room = Math.floor(pageHeight - used - reserved);
    if (!embedded || room < 2 || breakBefore) return;
    let first = firstOnPage[page - 1]!;
    if (pages[first] !== page) first++; // tail of a continued proof or list
    let slots = 0;
    const displays: { index: number; cuts?: number[] }[] = [];
    for (let j = first; j < end; j++) {
      if (!measured[j]) continue;
      const proof = measurement.proofSkips[j];
      if (proof) {
        const cuts = [...proof.displays];
        if (cuts.length) {
          displays.push({ index: j, cuts });
          slots += cuts.length * 2;
        }
      } else if (measurement.displaySkips[j] || paper.block(j).statement) {
        displays.push({ index: j });
        slots += 2;
      }
    }
    if (!slots) return;
    const step = Math.min(size / 2, room / slots);
    let spent = 0;
    const take = () => Math.round(++spent * step) - Math.round((spent - 1) * step);
    let shift = 0;
    let at = first;
    for (const { index, cuts } of displays) {
      while (at < index) tops[at++]! += shift;
      if (cuts) {
        tops[at++]! += shift;
        const gaps = new Array<number>(measurement.proofSkips[index]!.shrink.length).fill(0);
        pageGaps[index] = gaps;
        for (const k of cuts) {
          const before = take(),
            after = take();
          gaps[k - 1] = before;
          gaps[k] = after;
          paintedHeights[index]! += before + after;
          shift += before + after;
        }
      } else {
        shift += take();
        tops[at++]! += shift;
        shift += take();
      }
    }
    while (at < end) tops[at++]! += shift;
  }
  function finishNotes() {
    let y = top + Math.max(pageHeight, used + reserved) - reserved;
    pageFirstNote[page - 1] = notes[0] ?? -1;
    for (const index of notes) {
      noteTops[index] = y;
      y += measurement.noteHeights[index]!;
    }
    notes.length = 0;
    reserved = 0;
  }
  const separators = embedded ? null : document.createDocumentFragment();
  for (let i = firstOnPage[resume]!; i < paper.length; i++) {
    const h = heights[i]!;
    const foot = measurement.noteHeights[i] ?? 0;
    const cuts = embedded ? measurement.pageCuts[i] : undefined;
    const split = cuts && h > pageHeight - used - reserved ? cuts : undefined;
    const gapsForBlock = split ? new Array<number>(split.length).fill(0) : undefined;
    let from = 0;
    let firstCut = 0;
    const proof = measurement.proofSkips[i];
    const skips = proof?.shrink;
    const displayEnds: number[] = [];
    for (let part = 0; part <= (split?.length ?? 0); part++) {
      const to = split?.[part] ?? h;
      const required = to - from + foot;
      let remaining = pageHeight - used - reserved;
      // TeX discards inter-paragraph and display skips at a page break. If
      // only that space crosses the boundary, keep the complete row,
      // reserve the rest of the sheet and leave the natural DOM height.
      const trailing =
        required > remaining && (!split || part === split.length) && !foot
          ? measurement.displaySkips[i] ||
            Math.floor((measurement.paragraphLayout(i)?.gap ?? 0) * size)
          : 0;
      // When more prose follows a display, compare the two possible
      // page breaks at natural spacing before squeezing in the text.
      // Keep the last fragment with its proof whenever it fits.
      const followsDisplay = part > firstCut && proof?.displays.has(part - 1);
      if (followsDisplay) displayEnds.push(part - 1);
      const displayRoom = Math.ceil(displayEnds.length * size * 0.85);
      const deferText =
        followsDisplay &&
        split &&
        part < split.length &&
        required > 0 &&
        used > pageHeight / 2 &&
        required + displayRoom > remaining;
      const need = required - remaining - trailing;
      if (
        !deferText &&
        capacity >= need &&
        need > 0 &&
        remaining > 0 &&
        !breakBefore &&
        !foot &&
        measurement.headingInsets[i] === undefined
      ) {
        // A split block already has its top recorded after its first
        // part. Include it while it shares the page with these headings.
        shrinkBefore(i + (part ? 1 : 0), need);
        remaining = pageHeight - used - reserved;
      }
      if (
        !deferText &&
        skips &&
        gapsForBlock &&
        required - remaining > trailing &&
        remaining > 0 &&
        !breakBefore
      ) {
        let room = 0;
        for (let j = firstCut; j < part; j++) if (!gapsForBlock[j]) room += skips[j] ?? 0;
        if (room + capacity >= need) {
          let delta = Math.min(need, room);
          if (delta < need) shrinkBefore(i + 1, need - delta);
          paintedHeights[i]! -= delta;
          used -= delta;
          remaining = pageHeight - used - reserved;
          for (let j = firstCut; j < part && delta > 0; j++) {
            if (gapsForBlock[j]) continue;
            const available = skips[j] ?? 0;
            const take = Math.round((available * delta) / room);
            gapsForBlock[j] = -take;
            room -= available;
            delta -= take;
          }
        }
      }
      const overflow = required - remaining;
      const dropSkip = overflow > 0 && remaining > 0 && !breakBefore && overflow <= trailing;
      let stranded = false;
      const inset = measurement.headingInsets[i];
      if (inset !== undefined && used && required <= remaining) {
        // Keep a section with a following subsection and its opening
        // paragraph when they fit together on a fresh page.
        let keep = required;
        for (let j = i + 1; j < paper.length && keep <= pageHeight; j++) {
          // A long proof can follow its heading on this sheet even if
          // later paragraphs and displays continue onto the next one.
          const opening = embedded ? measurement.pageCuts[j]?.[0] : undefined;
          keep += (opening || heights[j] || 0) + (measurement.noteHeights[j] ?? 0);

          // Keep a short lead-in with the statement it introduces. Respect
          // explicit breaks and let long statements flow independently.
          if (
            embedded &&
            j === i + 1 &&
            j + 1 < paper.length &&
            keep <= remaining &&
            !measurement.runIns[i] &&
            !opening &&
            heights[j]! > 0 &&
            heights[j]! <= 3.25 * size &&
            !paper.block(j).display &&
            paper.block(j + 1).statement?.italic
          ) {
            const next = heights[j + 1]! + (measurement.noteHeights[j + 1] ?? 0);
            if (next <= pageHeight / 4) keep += next;
          }
          if (measurement.headingInsets[j] === undefined || keep > remaining) break;
        }
        if (
          measurement.headingInsets[i + 1] !== undefined &&
          !breakBefore &&
          keep > remaining &&
          keep - remaining <= capacity
        ) {
          shrinkBefore(i, keep - remaining);
          remaining = pageHeight - used - reserved;
        }
        stranded = keep > remaining && (keep <= pageHeight || measurement.runIns[i] === true);
      }
      if (
        required &&
        used &&
        (breakBefore || deferText || (overflow > 0 && !dropSkip) || stranded)
      ) {
        if (part === 0) stretchDisplays(i);
        if (gapsForBlock && displayEnds.length && remaining > 0 && !breakBefore) {
          // Allocate only free space on the current sheet. The last cut
          // itself holds the inter-page gap and must stay untouched.
          const slots = displayEnds
            .flatMap((end) => [end - 1, end])
            .filter((k) => k >= firstCut && k < part - 1 && !gapsForBlock[k]);
          let room = Math.min(remaining, displayRoom);
          for (const [n, k] of slots.entries()) {
            const add = Math.floor(room / (slots.length - n));
            gapsForBlock[k] = add;
            paintedHeights[i]! += add;
            room -= add;
          }
        }
        displayEnds.length = 0;
        const sheetOuterHeight = Math.max(used + reserved, pageHeight) + marginTop + marginBottom;
        pageHeights[page - 1] = sheetOuterHeight;
        finishNotes();
        top += sheetOuterHeight + pageGap;
        // Once both the next row and its page position match, the entire
        // remaining suffix is unchanged, including the total height.
        if (
          part === 0 &&
          partial &&
          i > last &&
          pages[i] === page + 1 &&
          firstOnPage[page] === i &&
          pageStarts[page] === top - marginTop
        )
          return;
        firstOnPage[page] = i;
        pageStarts[page] = top - marginTop;
        if (separators) {
          const gap = document.createElement("div");
          gap.style.cssText =
            "position:absolute;left:0;right:0;background:#d9dee5;height:" +
            pageGap +
            "px;top:" +
            (top - marginTop - pageGap) +
            "px";
          separators.append(gap);
        }
        page++;
        firstCut = part;
        flexible.length = capacity = 0;
        used = 0;
        breakBefore = false;

        if (part > 0 && gapsForBlock)
          gapsForBlock[part - 1] = top - tops[i]! - from - (paintedHeights[i]! - h);
      }
      if (part === 0) {
        if (embedded && used && inset && inset >= 4) {
          const available = Math.floor(Math.min(inset / 4, size * 0.43));
          if (available) {
            flexible.push({ index: i, available });
            capacity += available;
          }
        }
        if (!used && inset) used -= inset;
        pages[i] = page;
        tops[i] = top + used;
        paintedHeights[i] = h;
        if (!h) breakBefore = true;
      } else paintedHeights[i]! += gapsForBlock![part - 1]!;
      used += dropSkip ? remaining : to - from;
      from = to;
    }
    pageGaps[i] = gapsForBlock;
    if (foot) {
      notes.push(i);
      reserved += foot;
    }
  }
  const lastOuterHeight = Math.max(used + reserved, pageHeight) + marginTop + marginBottom;
  finishNotes();
  pageFirstNote.length = page;
  noteTops.length = paper.length;
  pageHeights[page - 1] = lastOuterHeight;
  firstOnPage.length = pageStarts.length = pageHeights.length = page;
  tops.length = pages.length = paper.length;

  return { page, separators, totalHeight: top - marginTop + lastOuterHeight };
}
