// oxlint-disable effecttsgo/global-timers -- Runs in the page preload, outside Effect.
import { loginFieldsKit } from "@t3tools/shared/scientLoginFields";

/** Where the page's code box is, in the page's own pixels, beside the size of the page shown. */
export interface CodeBox {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly rtl: boolean;
  /** Its text is light, so what lies behind it is dark. */
  readonly dark: boolean;
  /** The part of the box free of the page's own words and icons, and the end it lies at. */
  readonly room: {
    readonly left: number;
    readonly right: number;
    readonly end: "left" | "right";
  } | null;
  /** The page's links and buttons near the box: a line beside it goes where it covers none. */
  readonly controls: ReadonlyArray<{
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  }>;
}

const canvas = () =>
  document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** Whether a computed color, in any notation, is a light one; undefined where it is see-through. */
function light(pen: CanvasRenderingContext2D, color: string) {
  pen.clearRect(0, 0, 1, 1);
  pen.fillStyle = color;
  pen.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 0] = pen.getImageData(0, 0, 1, 1).data;
  return alpha < 128 ? undefined : red * 0.299 + green * 0.587 + blue * 0.114 > 140;
}

function onDark(pen: CanvasRenderingContext2D, box: HTMLElement) {
  // Styled boxes hide their own text: the words around them say it then.
  for (let at: HTMLElement | null = box; at; at = at.parentElement) {
    const said = light(pen, getComputedStyle(at).color);
    if (said !== undefined) return said;
  }
  return false;
}

/** The page's words and icons around the box, or undefined where they are too many to follow. */
function wordsAround(box: HTMLInputElement) {
  const around = box.parentElement?.parentElement ?? box.parentElement;
  const all = around?.querySelectorAll<HTMLElement>("*") ?? [];
  if (all.length > 200) return undefined;
  return Array.from(all).filter(
    (other) =>
      other !== box &&
      !other.contains(box) &&
      (/^(?:svg|img|button|i|canvas|iframe|input)$/i.test(other.tagName) ||
        Array.from(other.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        )),
  );
}

/** Include the form's own Verify button, even if disabled until the code goes in. */
function controlsAround(box: HTMLInputElement): ReadonlyArray<HTMLElement> {
  let found: ReadonlyArray<HTMLElement> = [];
  let within = box.parentElement;
  for (let level = 0; within && level < 8; level++, within = within.parentElement) {
    const here = within.querySelectorAll<HTMLElement>(
      "a[href],button,select,textarea,input:not([type=hidden]),summary,[role=button],[role=link]",
    );
    if (here.length > 60) break;
    found = Array.from(here);
  }
  // The submit can be outside the nearest group, including a button with a form attribute.
  if (!box.form) return found;
  const submits = Array.from(box.form.elements).filter(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      (control instanceof HTMLButtonElement || control instanceof HTMLInputElement) &&
      control.type === "submit",
  );
  return [...new Set([...submits, ...found])];
}

/** Where a line fits inside an empty box, past its placeholder, a label lying in it and its icons. */
function roomIn(
  pen: CanvasRenderingContext2D,
  box: HTMLInputElement,
  around: ReadonlyArray<HTMLElement>,
): CodeBox["room"] {
  const style = getComputedStyle(box);
  const px = (value: string) => Number.parseFloat(value) || 0;
  // Digits drawn apart from the box, or spread over places in it, leave no free part.
  if (Math.abs(px(style.letterSpacing)) > px(style.fontSize) * 0.3) return null;
  if (px(style.opacity || "1") < 0.5 || light(pen, style.color) === undefined) return null;
  const rect = box.getBoundingClientRect();
  const inset = (border: string, padding: string) => Math.max(8, px(border) + px(padding));
  let left = rect.left + inset(style.borderLeftWidth, style.paddingLeft);
  let right = rect.right - inset(style.borderRightWidth, style.paddingRight);
  const rtl = style.direction === "rtl";
  const align = style.textAlign;
  const centered = align.includes("center");
  const startsRight = align === "right" || align === (rtl ? "start" : "end");
  const end = centered ? (rtl ? "left" : "right") : startsRight ? "left" : "right";
  pen.font = getComputedStyle(box, "::placeholder").font || style.font;
  // The caret keeps some of the box to itself, for a click to land in.
  const words = pen.measureText(box.placeholder).width + 16;
  if (centered) {
    const middle = (left + right) / 2;
    if (rtl) right = middle - words / 2;
    else left = middle + words / 2;
  } else if (startsRight) right -= words;
  else left += words;
  for (const other of around) {
    const at = other.getBoundingClientRect();
    // Anywhere in the box's height counts; the edges are its borders' and its neighbors'.
    if (at.width === 0 || at.top >= rect.bottom - 2 || at.bottom <= rect.top + 2) continue;
    if (at.right <= rect.left || at.left >= rect.right) continue;
    if ((at.left + at.right) / 2 > (rect.left + rect.right) / 2)
      right = Math.min(right, at.left - 6);
    else left = Math.max(left, at.right + 6);
  }
  return right > left ? { left, right, end } : null;
}

/** One digit a box: the boxes on the same line, as large as the first, are one code box. */
function codeRow(box: HTMLInputElement) {
  const own = box.getBoundingClientRect();
  if (own.width > 100) return [box];
  let within = box.parentElement;
  for (let level = 0; within && level < 5; level++, within = within.parentElement) {
    const row = Array.from(within.querySelectorAll("input")).filter((input) => {
      const rect = input.getBoundingClientRect();
      return (
        loginFieldsKit.visible(input) &&
        Math.abs(rect.top - own.top) < 4 &&
        Math.abs(rect.width - own.width) < 4
      );
    });
    if (row.length >= 4) return row.length <= 10 ? row : [box];
  }
  return [box];
}

/** On screen, and with nothing of the page's (a dialog, a menu) over it. */
function reachable(box: HTMLInputElement) {
  const rect = box.getBoundingClientRect();
  const over = document.elementFromPoint(
    (rect.left + rect.right) / 2,
    (rect.top + rect.bottom) / 2,
  );
  if (over === null) return false;
  if (over.contains(box)) return true;
  // Styled code boxes draw their digits over the real one: no taller than it, and in its wrapper.
  const cover = over.getBoundingClientRect();
  const spare = rect.height / 2;
  return (
    box.parentElement?.parentElement?.contains(over) === true &&
    cover.top >= rect.top - spare &&
    cover.bottom <= rect.bottom + spare
  );
}

/**
 * Reports where the page's empty code box is while watched, again when it moves, and null once it
 * is gone, out of view or has something in it. Only its place leaves the page, never its value.
 */
export function installCodeBoxWatch(send: (box: CodeBox | null) => void) {
  let watching = false;
  let row: ReadonlyArray<HTMLInputElement> = [];
  let words: ReadonlyArray<HTMLElement> | undefined;
  let controls: ReadonlyArray<HTMLElement> = [];
  let stale = true;
  let reported = "";
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pen: CanvasRenderingContext2D | null | undefined;

  const measure = (): CodeBox | null => {
    if (stale || !row.every((box) => box.isConnected)) {
      stale = false;
      // The rules the sign-in itself reads the page by, so both mean the same box.
      const fields = loginFieldsKit.collect(Array.from(document.querySelectorAll("input")), {
        refuseNewPasswordPage: true,
        skipHujiIdBoxes: true,
      });
      const box = fields.inputs[fields.otp];
      row = box ? codeRow(box) : [];
      words = row.length === 1 ? wordsAround(row[0]!) : undefined;
      controls = row[0]
        ? controlsAround(row[0]).filter((control) => !row.includes(control as HTMLInputElement))
        : [];
    }
    const [first] = row;
    if (!first || row.some((box) => box.value !== "") || !reachable(first)) return null;
    const rects = row.map((box) => box.getBoundingClientRect());
    // A pinch moves and scales what is seen of the page, which these rectangles leave out.
    const { offsetLeft = 0, offsetTop = 0, scale = 1 } = window.visualViewport ?? {};
    pen ??= canvas();
    const room = pen && words ? roomIn(pen, first, words) : null;
    const top = Math.min(...rects.map(({ top }) => top));
    const bottom = Math.max(...rects.map(({ bottom }) => bottom));
    return {
      x: Math.min(...rects.map(({ left }) => left)) - offsetLeft,
      y: top - offsetTop,
      right: Math.max(...rects.map(({ right }) => right)) - offsetLeft,
      bottom: bottom - offsetTop,
      width: innerWidth / scale,
      height: innerHeight / scale,
      // A code box is often left to right by itself on a right-to-left page.
      rtl: getComputedStyle(first.form ?? first.parentElement ?? first).direction === "rtl",
      dark: pen ? onDark(pen, first) : false,
      room: room && {
        left: room.left - offsetLeft,
        right: room.right - offsetLeft,
        end: room.end,
      },
      controls: controls
        .map((control) => control.getBoundingClientRect())
        .filter((at) => at.width > 0 && at.bottom > top - 200 && at.top < bottom + 200)
        .slice(0, 60)
        .map((at) => ({
          left: at.left - offsetLeft,
          top: at.top - offsetTop,
          right: at.right - offsetLeft,
          bottom: at.bottom - offsetTop,
        })),
    };
  };
  const report = () => {
    frame = 0;
    if (!watching) return;
    const box = measure();
    const key = JSON.stringify(box);
    if (key === reported) return;
    reported = key;
    send(box);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(report);
  };
  const changed = () => {
    stale = true;
    schedule();
  };
  const observer = new MutationObserver(changed);

  return (watch: boolean) => {
    if (watch === watching) {
      // Asked again: the page was watched for an earlier offer, so say where the box is once more.
      if (watch) {
        reported = "";
        changed();
      }
      return;
    }
    watching = watch;
    const listen = watch ? "addEventListener" : "removeEventListener";
    window[listen]("scroll", schedule, true);
    window[listen]("resize", schedule);
    window[listen]("input", schedule, true);
    window.visualViewport?.[listen]("scroll", schedule);
    window.visualViewport?.[listen]("resize", schedule);
    observer.disconnect();
    clearInterval(timer);
    if (!watch) return;
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "type", "disabled", "readonly"],
    });
    // A style sheet or a script setting the value moves or fills a box without any event, and a
    // covered window draws no frames to wait for.
    timer = setInterval(report, 250);
    reported = "";
    changed();
  };
}
