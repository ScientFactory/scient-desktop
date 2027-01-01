import type { DesktopCodeOffer } from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { CodeBox } from "./codeBox.ts";

/**
 * Draws the found code as a light line inside the code box, where there is room for it, or just
 * under the box: in Scient's own frame around the page, so the site can neither read nor press it
 * and the page under it stays live. True while the box is on show. Runs inside that frame, so it
 * uses only its arguments and the frame's globals.
 */
function drawCodeOffer(offer: DesktopCodeOffer | null, box: CodeBox | null, zoom: number) {
  const page = document.querySelector("webview");
  if (!offer || offer.buttons.length === 0) {
    // Nothing left to press: the wait for one ends.
    const waiting = globalThis as { codePressed?: ((id: string | null) => void) | undefined };
    waiting.codePressed?.(null);
    waiting.codePressed = undefined;
  }
  const shown = document.getElementById("code-offer") as
    | (HTMLElement & { offered?: string })
    | null;
  if (!page || !offer || !box) {
    shown?.remove();
    return false;
  }
  const frame = page.getBoundingClientRect();
  const across = frame.width / box.width;
  const down = frame.height / box.height;
  const left = frame.left + box.x * across;
  const right = frame.left + box.right * across;
  const top = frame.top + box.y * down;
  const bottom = frame.top + box.bottom * down;
  // The page can be larger than the part of it on show.
  if (right <= 0 || left >= innerWidth || top < 0 || bottom > innerHeight) {
    shown?.remove();
    return false;
  }
  if (offer.buttons.length === 0) {
    shown?.remove();
    return true;
  }
  const offered = JSON.stringify(offer);
  let root = shown;
  if (!root || root.offered !== offered) {
    root?.remove();
    root = document.createElement("div");
    root.id = "code-offer";
    root.offered = offered;
    root.dir = offer.dir;
    root.setAttribute("role", "group");
    // The keyboard stays in the page: a press takes the click, not the focus.
    root.addEventListener("mousedown", (event) => event.preventDefault());
    const style = document.createElement("style");
    style.textContent = `
      #code-offer{position:absolute;display:flex;flex-direction:column;box-sizing:border-box;border-radius:7px;transform-origin:top left;font:12px/16px system-ui,sans-serif;color:rgb(var(--ink)/.92);user-select:none}
      #code-offer button{display:flex;align-items:center;gap:6px;min-height:24px;min-width:0;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:pointer}
      #code-offer button:hover{background:rgb(var(--ink)/.07)}
      #code-offer button:disabled{opacity:.5;cursor:default}
      #code-offer button:focus-visible{outline:1px solid currentColor;outline-offset:-1px}
      #code-offer .from,#code-offer .note{color:rgb(var(--ink)/.64)}
      #code-offer .from{overflow:hidden;text-overflow:ellipsis}
      #code-offer .code{flex:none;font-size:13px;font-weight:500;font-variant-numeric:tabular-nums}
      #code-offer .note{max-width:260px;padding:0 6px 4px}
      #code-offer svg{flex:none;margin-inline-start:auto;opacity:.64}
      #code-offer[dir=rtl] svg{transform:scaleX(-1)}`;
    root.append(style);
    const said = (kind: string, text: string) => {
      const span = document.createElement("span");
      span.className = kind;
      span.textContent = text;
      return span;
    };
    for (const { id, label, code, note } of offer.buttons) {
      const button = document.createElement("button");
      button.append(said("from", label));
      if (code !== undefined) {
        const digits = said("code", code);
        digits.dir = "ltr";
        button.append(" ", digits);
      }
      const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      for (const [name, value] of Object.entries({
        viewBox: "0 0 24 24",
        width: "13",
        height: "13",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      }))
        arrow.setAttribute(name, value);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute("d", "M5 12h14M13 6l6 6-6 6");
      arrow.append(line);
      button.append(arrow);
      button.addEventListener("click", () => {
        for (const each of root!.querySelectorAll("button")) each.disabled = true;
        (globalThis as { codePressed?: (id: string) => void }).codePressed?.(id);
      });
      root.append(button);
      if (note !== undefined) root.append(said("note", note));
    }
    document.body.append(root);
  }
  const { style } = root;
  const gap = 4 * zoom;
  const edge = 8 * zoom;
  style.setProperty("--ink", box.dark ? "255 255 255" : "0 0 0");
  style.transform = "scale(" + zoom + ")";
  style.maxWidth = Math.max(0, (innerWidth - 2 * edge) / zoom) + "px";
  style.background = "transparent";
  style.border = "0";
  style.boxShadow = "none";
  // Measured from the corner, where nothing narrows it.
  style.left = "0px";
  style.top = "0px";
  const clear = (x: number, y: number, size: DOMRect) =>
    !box.controls.some(
      (control) =>
        frame.left + control.left * across < x + size.width &&
        frame.left + control.right * across > x &&
        frame.top + control.top * down < y + size.height &&
        frame.top + control.bottom * down > y,
    );
  const [only] = offer.buttons;
  const name = root.querySelector(".from");
  if (box.room && offer.buttons.length === 1 && only && only.note === undefined && name) {
    const from = frame.left + box.room.left * across;
    const to = frame.left + box.room.right * across;
    for (const words of [only.label, only.short]) {
      name.textContent = words;
      const line = root.getBoundingClientRect();
      const start = box.room.end === "right" ? to - line.width : from;
      if (
        line.width <= to - from &&
        line.height <= bottom - top - 2 &&
        start >= 0 &&
        start + line.width <= innerWidth &&
        clear(start, (top + bottom - line.height) / 2, line)
      ) {
        style.left = start + "px";
        style.top = (top + bottom - line.height) / 2 + "px";
        return true;
      }
    }
    name.textContent = only.label;
  }
  // Beside the box it lies over the page's own words, so it has a ground of its own.
  style.background = box.dark ? "#27292d" : "#fff";
  style.border = "1px solid rgb(var(--ink)/.14)";
  style.boxShadow = "0 1px 3px rgb(0 0 0/.12)";
  const size = root.getBoundingClientRect();
  // Try either end below before going above, where the site's label often sits.
  const ends = [left, right - size.width];
  if (box.rtl) ends.reverse();
  for (const y of [bottom + gap, top - gap - size.height]) {
    if (y < 0 || y + size.height > innerHeight) continue;
    for (const end of ends) {
      const x = Math.max(edge, Math.min(end, innerWidth - size.width - edge));
      if (!clear(x, y, size)) continue;
      style.left = x + "px";
      style.top = y + "px";
      return true;
    }
  }
  root.remove();
  return false;
}

export const drawCodeOfferScript = (
  offer: DesktopCodeOffer | null,
  box: CodeBox | null,
  zoom: number,
) =>
  `(${drawCodeOffer.toString()})(${JSON.stringify(offer)}, ${JSON.stringify(box)}, ${JSON.stringify(zoom)})`;

/** Resolves with the next press: a button's id, or null once asked again. */
export const nextCodePressScript =
  "new Promise((resolve) => { globalThis.codePressed?.(null); globalThis.codePressed = resolve; })";
