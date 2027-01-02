import { normalizePdfZoom } from "../../pdf/pdfReaderModel";

// Keep navigation tab-local. Reloading a paper must not override another
// window's position, and a reading position must never contain draft text.
const slot = (key: string) => "scient:ink:position:v1:" + key;

type Position = { top: number; left: number; mode: "fit" | number };

export function readInkPosition(key: string): Position | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(slot(key)) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { top, left, mode } = value as Partial<Position>;
    if (
      typeof top !== "number" ||
      !Number.isFinite(top) ||
      top < 0 ||
      typeof left !== "number" ||
      !Number.isFinite(left) ||
      !(mode === "fit" || (typeof mode === "number" && normalizePdfZoom(mode) === mode))
    )
      return null;
    return { top, left, mode };
  } catch {
    return null;
  }
}

export function rememberInkPosition(
  key: string,
  scroll: HTMLElement,
  zoom: number,
  mode: Position["mode"],
) {
  if (!scroll.clientHeight || !scroll.clientWidth || !(zoom > 0)) return;
  const top = Math.max(0, scroll.scrollTop) / zoom;
  const left = scroll.scrollLeft / zoom;
  try {
    if (!top && !left && mode === "fit") sessionStorage.removeItem(slot(key));
    else sessionStorage.setItem(slot(key), JSON.stringify({ top, left, mode }));
  } catch {
    // Private windows or a full storage area must never interrupt editing.
  }
}
