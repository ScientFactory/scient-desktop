import { fnv1a32 } from "@docx-editor.dev/core/store";

/**
 * The engine gives new notes, comments, lists, links, pictures and suggestions their numbers from
 * one of this many series. It takes the series from the window's name, in this way.
 */
const SERIES = 65_536;
export const seriesOf = (window: string) => fnv1a32(window) % SERIES;

/** Whose window it is. */
export const personOf = (window: string) => window.slice(0, window.lastIndexOf("."));

/**
 * A name for one opened window. It starts every change's and new node's name, so no two windows
 * may share it, not even the same person's. With `taken` it also gets a series of its own, so two
 * windows never give two things one number.
 */
export function windowId(
  person: string,
  taken: { has(series: number): boolean; readonly size: number } = new Set<number>(),
): string {
  if (taken.size >= SERIES) throw new Error("This document has no more numbers for a new window.");
  for (;;) {
    const bytes = [...crypto.getRandomValues(new Uint8Array(8))];
    const id = `${person}.${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    if (!taken.has(seriesOf(id))) return id;
  }
}
