import { observeResize } from "~/lib/observeResize";
import { planPages } from "./pages";
import { displayEnd, parseLine } from "./parse";
import { closestStop, createLayout, drawParagraph, type Paragraph } from "./layout";

type Point = { line: number; offset: number };
type Selection = { anchor: Point; head: Point };
type Block = {
  height: number;
  cached: Paragraph | undefined;
  text: string;
  plan: Paragraph;
  canvas: HTMLCanvasElement | undefined;
};
type Revision = { lines: string[]; selection: Selection };
type Edit = { line: number; before: Revision; after: Revision };

const compare = (a: Point, b: Point) => a.line - b.line || a.offset - b.offset;
function ordered({ anchor, head }: Selection) {
  return compare(anchor, head) <= 0 ? ([anchor, head] as const) : ([head, anchor] as const);
}
function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("A 2D canvas is required");
  return ctx;
}

// Keep display cells in the same coordinate system, including on a local edit.
function paragraphs(source: string) {
  const lines = source.split("\n"),
    result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const end = displayEnd(line);
    if (end) {
      let j = i;
      while (j < lines.length && j < i + 256 && !lines[j]!.trimEnd().endsWith(end)) j++;
      if (j < lines.length && j < i + 256) {
        const block = lines.slice(i, j + 1).join("\n");
        // A literal fallback needs its physical line breaks for reading.
        if (j > i && end.startsWith("\\end{equation")) {
          const tree = parseLine(block);
          const body = tree.kind === "row" ? tree.items[0] : undefined;
          if (body?.kind === "run" && !body.math) {
            result.push(...lines.slice(i, j + 1));
            i = j;
            continue;
          }
        }
        result.push(block);
        i = j;
        continue;
      }
    }
    result.push(line);
  }
  return result;
}

// One surface handles input for the whole document. No equation activation step.
// Source ranges and undo records are paragraph-local so suffix offsets never need repair.
export function createInkEditor(
  host: HTMLElement,
  source: string,
  width: number,
  onChange?: () => void,
  paging?: { viewport: HTMLElement; pageHeight: number },
  accept?: (start: number, expected: string, replacement: string) => boolean,
) {
  const doc = host.ownerDocument;
  const ratio = doc.defaultView?.devicePixelRatio ?? 1;
  const { layout, measureHeight } = createLayout(context(doc.createElement("canvas")));
  const events = new AbortController();
  const options = { signal: events.signal };
  const undo: Edit[] = [],
    redo: Edit[] = [];
  const blocks: Block[] = [];
  const byCanvas = new WeakMap<HTMLCanvasElement, Block>();
  const caret = doc.createElement("span");
  caret.style.cssText = "position:absolute;background:#1264d1;width:2px;pointer-events:none";
  host.style.position = "relative";
  host.style.userSelect = "none";
  host.tabIndex = 0;
  host.replaceChildren(caret);
  let focus = doc.activeElement === host;
  const start = { line: 0, offset: 0 };
  let selection: Selection = { anchor: start, head: start };

  let pages: ReturnType<typeof planPages> | undefined;
  const painted = new Set<Block>();
  function paint(block: Block, lo = 0, hi = 0, fresh = false) {
    if (paging && !painted.has(block)) return;
    const { canvas } = block;
    if (!canvas) return;
    const { plan } = block;
    if (canvas.width !== Math.ceil(plan.width * ratio))
      canvas.width = Math.ceil(plan.width * ratio);
    if (canvas.height !== Math.ceil(plan.height * ratio))
      canvas.height = Math.ceil(plan.height * ratio);
    const ctx = context(canvas);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!fresh || paging) ctx.clearRect(0, 0, plan.width, plan.height);
    if (lo < hi) {
      ctx.fillStyle = "#bcdcff";
      for (const g of plan.glyphs) {
        if (g.offset >= lo && g.offset < hi) {
          const em = parseFloat(g.font.replace("italic ", ""));
          ctx.fillRect(g.x, g.y - em * 0.8, g.width, em * 1.05);
        }
      }
    }
    drawParagraph(ctx, plan);
  }
  function make(text: string, reuse?: Block) {
    const plan = paging && !reuse ? undefined : layout(text, width);
    const canvas = reuse?.canvas ?? (paging ? undefined : doc.createElement("canvas"));
    const block: Block = {
      text,
      height: plan?.height ?? measureHeight(text, width),
      canvas,
      cached: plan,
      get plan() {
        return this.cached ?? layout(text, width);
      },
    };
    if (reuse) painted.delete(reuse);
    if (canvas && plan) {
      byCanvas.set(canvas, block);
      if (canvas.style.width !== plan.width + "px") canvas.style.width = plan.width + "px";
      if (canvas.style.height !== plan.height + "px") canvas.style.height = plan.height + "px";
      if (!paging) {
        canvas.style.display = "block";
        paint(block, 0, 0, !reuse);
      }
    }
    return block;
  }
  function refresh() {
    if (!paging || !pages) return;
    const viewport = paging.viewport;
    const top = viewport.getBoundingClientRect().top - host.getBoundingClientRect().top;
    const bottom = top + viewport.clientHeight + 320;
    const { tops } = pages;
    let lo = 0,
      hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tops[mid]! + blocks[mid]!.height < top - 320) lo = mid + 1;
      else hi = mid;
    }
    const live = new Set<Block>();
    const [a, b] = ordered(selection);
    let previous: HTMLElement = caret;
    for (let i = lo; i < blocks.length && tops[i]! < bottom; i++) {
      const block = blocks[i]!;
      live.add(block);
      // Keep all measured positions, but allocate DOM and bitmaps only near the viewport.
      const canvas = (block.canvas ??= doc.createElement("canvas"));
      if (canvas.previousSibling !== previous) previous.after(canvas);
      previous = canvas;
      const y = tops[i] + "px";
      if (canvas.style.top !== y) canvas.style.top = y;
      const page = String(pages.pages[i]);
      if (canvas.dataset.page !== page) canvas.dataset.page = page;
      if (painted.has(block)) continue;
      byCanvas.set(canvas, block);
      canvas.style.position = "absolute";
      canvas.style.display = "block";
      painted.add(block);
      block.cached ??= layout(block.text, width);
      canvas.style.width = block.cached.width + "px";
      canvas.style.height = block.height + "px";
      if (i >= a.line && i <= b.line)
        paint(
          block,
          i === a.line ? a.offset : 0,
          i === b.line ? b.offset : block.text.length,
          true,
        );
      else paint(block, 0, 0, true);
    }
    for (const block of painted)
      if (!live.has(block)) {
        if (block.canvas) {
          block.canvas.width = 0;
          block.canvas.remove();
          block.canvas = undefined;
        }
        block.cached = undefined;
        painted.delete(block);
      }
  }
  function paginate() {
    if (!paging) return;
    pages = planPages(blocks, paging.pageHeight);
    host.style.height = pages.height + "px";
    host.style.width = width + "px";
    host.dataset.inkRows = String(blocks.length);
  }
  const initial = doc.createDocumentFragment();
  for (const line of paragraphs(source)) {
    const block = make(line);
    blocks.push(block);
    if (block.canvas) initial.append(block.canvas);
  }
  host.append(initial);
  paginate();
  refresh();
  paging?.viewport.addEventListener("scroll", refresh, { ...options, passive: true });
  const stopResize = paging ? observeResize(paging.viewport, refresh) : null;
  function stopAt(p: Point) {
    const { stops } = blocks[p.line]!.plan;
    return stops.reduce((a, b) =>
      Math.abs(a.offset - p.offset) <= Math.abs(b.offset - p.offset) ? a : b,
    );
  }
  function show() {
    caret.hidden = !focus;
    if (!focus) return;
    const { head } = selection;
    const s = stopAt(head);
    caret.style.left = s.x + "px";
    caret.style.top =
      (pages?.tops[head.line] ?? blocks[head.line]!.canvas!.offsetTop) + s.y - s.size * 0.8 + "px";
    caret.style.height = s.size * 1.05 + "px";
  }
  function highlight(clear = false) {
    const [a, b] = ordered(selection);
    if (!compare(a, b)) return;
    for (let i = a.line; i <= b.line; i++) {
      const block = blocks[i]!;
      if (clear) paint(block);
      else paint(block, i === a.line ? a.offset : 0, i === b.line ? b.offset : block.text.length);
    }
  }
  // Preserve the requested column across fractions with unequal slot widths.
  let column: number | undefined;
  function move(p: Point, extend = false, vertical = false) {
    if (!vertical) column = undefined;
    highlight(true);
    selection = { anchor: extend ? selection.anchor : p, head: p };
    highlight();
    show();
  }
  function apply(change: Edit, back = false) {
    column = undefined;
    const { line } = change;
    const [old, next] = back ? [change.after, change.before] : [change.before, change.after];
    // A rejected physical edit must leave pixels, history and selection untouched.
    if (accept) {
      let start = 0;
      for (let i = 0; i < line; i++) start += blocks[i]!.text.length + 1;
      if (!accept(start, old.lines.join("\n"), next.lines.join("\n"))) return false;
    }
    highlight(true);
    const previous = blocks[line]!;
    const replacement = next.lines.map((text, i) =>
      make(text, i < old.lines.length ? blocks[line + i] : undefined),
    );
    for (let i = next.lines.length; i < old.lines.length; i++) blocks[line + i]!.canvas?.remove();
    const following = blocks[line + old.lines.length]?.canvas ?? null;
    for (let i = old.lines.length; !paging && i < replacement.length; i++)
      host.insertBefore(replacement[i]!.canvas!, following);
    blocks.splice(line, old.lines.length, ...replacement);
    selection = next.selection;
    if (paging) {
      const reflow =
        old.lines.length !== 1 ||
        next.lines.length !== 1 ||
        previous.height !== replacement[0]!.height ||
        /\\(?:newpage|clearpage)/.test(previous.text + replacement[0]!.text);
      const changed = replacement[0]!;
      if (!reflow && changed.canvas) {
        // A fixed-height edit on a mounted row cannot move another page.
        // Repaint that row without forcing a viewport geometry read.
        painted.add(changed);
        paint(changed);
      } else {
        if (reflow) paginate();
        refresh();
      }
      for (const block of replacement) {
        if (painted.has(block)) continue;
        block.cached = undefined;
        block.canvas?.remove();
        block.canvas = undefined;
      }
    }
    highlight();
    show();
    onChange?.();
    return true;
  }
  function replace(value: string, backtrack = 0) {
    const [a, b] = ordered(selection);
    const lines = blocks.slice(a.line, b.line + 1).map((block) => block.text);
    let prefix = lines[0]!.slice(0, a.offset);
    let suffix = lines.at(-1)!.slice(b.offset);
    // Growing a one-token exponent must extend the exponent, not the baseline.
    const slot = stopAt(a).argument;
    if (slot && !compare(a, b) && value && !value.includes("\n")) {
      prefix = lines[0]!.slice(0, slot.from) + "{" + lines[0]!.slice(slot.from, a.offset);
      suffix = lines[0]!.slice(b.offset, slot.to) + "}" + lines[0]!.slice(slot.to);
    }
    if (/^[A-Za-z]/.test(value) && /\\[a-zA-Z]+$/.test(prefix) && stopAt(a).math) prefix += " ";
    const next = paragraphs(prefix + value + suffix);
    let index = 0,
      offset = prefix.length + value.length - backtrack;
    while (index + 1 < next.length && offset > next[index]!.length)
      offset -= next[index++]!.length + 1;
    const p = { line: a.line + index, offset };
    const change = {
      line: a.line,
      before: { lines, selection },
      after: { lines: next, selection: { anchor: p, head: p } },
    };
    if (!apply(change)) return false;
    undo.push(change);
    if (undo.length > 200) undo.shift();
    redo.length = 0;
    return true;
  }
  function history(back: boolean) {
    const stack = back ? undo : redo;
    const item = stack.at(-1);
    if (!item || !apply(item, back)) return;
    stack.pop();
    (back ? redo : undo).push(item);
  }
  function selectedText() {
    const [a, b] = ordered(selection);
    return blocks
      .slice(a.line, b.line + 1)
      .map(({ text }, i) =>
        text.slice(i === 0 ? a.offset : 0, i + a.line === b.line ? b.offset : undefined),
      )
      .join("\n");
  }
  function step(dir: number, vertical: boolean): Point | undefined {
    const { head } = selection;
    const s = stopAt(head),
      plan = blocks[head.line]!.plan;
    const center = s.y - s.size * 0.29;
    const x = vertical ? (column ??= s.x) : s.x;
    const siblings = dir < 0 ? s.above : s.below;
    if (vertical && siblings?.length) {
      const target = siblings.reduce((a, b) => (Math.abs(a.x - x) <= Math.abs(b.x - x) ? a : b));
      return { line: head.line, offset: target.offset };
    }
    const to = vertical
      ? closestStop(plan, x, center + dir * s.size, dir, center)
      : plan.stops[plan.stops.indexOf(s) + dir];
    if (to) return { line: head.line, offset: to.offset };
    const line = head.line + dir,
      p = blocks[line]?.plan;
    if (!p) return;
    const target = vertical
      ? closestStop(p, x, dir < 0 ? p.height : 0)
      : dir < 0
        ? p.stops.at(-1)
        : p.stops[0];
    if (target) return { line, offset: target.offset };
  }
  function erase(dir: number) {
    if (compare(selection.anchor, selection.head)) return replace("");
    const { head } = selection,
      next = step(dir, false);
    if (!next) return;
    const adjacentLine = head.line !== next.line;
    // Never eat a hidden brace or delimiter just because it separates two stops.
    const a = dir < 0 ? next : head,
      b = dir < 0 ? head : next;
    if (
      adjacentLine
        ? a.offset !== blocks[a.line]!.text.length || b.offset !== 0
        : !blocks[a.line]!.plan.glyphs.some((g) => g.offset === a.offset && g.end === b.offset)
    ) {
      move(next);
      return;
    }
    const arg = stopAt(a).argument;
    const previous = selection;
    selection = { anchor: head, head: next };
    const ok = arg && arg.from === a.offset && arg.to === b.offset ? replace("{}", 1) : replace("");
    if (ok) undo.at(-1)!.before.selection = previous;
    else selection = previous;
  }
  function insert(kind: "frac" | "root" | "sup" | "sub" | "math") {
    const body = selectedText();
    if (body.includes("\n") || body.includes("$")) return;
    const math = stopAt(selection.head).math;
    if (kind === "math" && math) return;
    const content =
      kind === "frac"
        ? "\\frac{" + body + "}{}"
        : kind === "root"
          ? "\\sqrt{" + body + "}"
          : kind === "math"
            ? body
            : (body || (math ? "" : "x")) + (kind === "sup" ? "^" : "_") + "{}";
    const suffix = math ? 0 : 1;
    replace(
      math ? content : "$" + content + "$",
      suffix + (kind === "frac" && !body ? 3 : kind === "math" ? 0 : 1),
    );
    host.focus({ preventScroll: true });
  }
  function point(e: PointerEvent) {
    const canvas = doc.elementFromPoint(e.clientX, e.clientY) as HTMLCanvasElement | null;
    const block = canvas && byCanvas.get(canvas);
    if (!block) return;
    const r = canvas.getBoundingClientRect();
    const s = closestStop(block.plan, e.clientX - r.left, e.clientY - r.top);
    if (s)
      move(
        { line: blocks.indexOf(block), offset: s.offset },
        e.shiftKey || e.type === "pointermove",
      );
  }
  host.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      host.focus({ preventScroll: true });
      host.setPointerCapture(e.pointerId);
      point(e);
    },
    options,
  );
  host.addEventListener(
    "pointermove",
    (e) => {
      if (host.hasPointerCapture(e.pointerId) && e.buttons === 1) point(e);
    },
    options,
  );
  host.addEventListener(
    "focus",
    () => {
      focus = true;
      show();
    },
    options,
  );
  host.addEventListener(
    "blur",
    () => {
      focus = false;
      show();
    },
    options,
  );
  host.addEventListener(
    "copy",
    (e) => {
      if (!compare(selection.anchor, selection.head)) return;
      e.clipboardData?.setData("text/plain", selectedText());
      e.preventDefault();
    },
    options,
  );
  host.addEventListener(
    "paste",
    (e) => {
      const text = e.clipboardData?.getData("text/plain");
      if (text) {
        e.preventDefault();
        replace(text.replace(/\r\n?/g, "\n"));
      }
    },
    options,
  );
  host.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.altKey) return;
      const key = e.key;
      if (e.metaKey || e.ctrlKey) {
        if (key.toLowerCase() === "z") history(!e.shiftKey);
        else if (key.toLowerCase() === "y") history(false);
        else if (key.toLowerCase() === "a") {
          move(start);
          move({ line: blocks.length - 1, offset: blocks.at(-1)!.text.length }, true);
        } else return;
      } else if (key.startsWith("Arrow")) {
        const dir = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
        const vertical = key === "ArrowUp" || key === "ArrowDown";
        const to = step(dir, vertical);
        if (to) move(to, e.shiftKey, vertical);
      } else if (key === "Backspace" || key === "Delete") erase(key === "Backspace" ? -1 : 1);
      else if (key === "Enter") replace("\n");
      else if (Array.from(key).length === 1) replace(key);
      else return;
      e.preventDefault();
      caret.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    options,
  );
  show();
  return {
    pageCount: () => pages?.count ?? 1,
    source: () => blocks.map((b) => b.text).join("\n"),
    current: () => selection.head,
    paragraph: (line: number) => blocks[line]!.plan,
    selectedText,
    insert,
    undo: () => history(true),
    redo: () => history(false),
    destroy() {
      events.abort();
      stopResize?.();
      painted.clear();
      if (paging) {
        host.style.height = "";
        host.style.width = "";
      }
      for (const block of blocks) if (block.canvas) block.canvas.width = 0;
      delete host.dataset.inkRows;
      blocks.length = undo.length = redo.length = 0;
      host.replaceChildren();
    },
  };
}
