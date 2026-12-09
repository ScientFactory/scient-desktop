/**
 * Direction of the application interface: right to left for a language written in a
 * right-to-left script, or for every language when the development pseudo-locale is on.
 * Conversation and document content keep their own direction (see `contentDirection.ts`).
 */

import { localeDirection } from "@t3tools/shared/localeDirection";
import { hasRightToLeftLetter } from "@t3tools/shared/textDirection";

/** Development only: "1" lays the English interface out right to left, to find mirror defects. */
export const PSEUDO_RTL_STORAGE_KEY = "scient:pseudo-rtl";

function pseudoRtlEnabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return localStorage.getItem(PSEUDO_RTL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function interfaceDirection(locale: string): "ltr" | "rtl" {
  return pseudoRtlEnabled() ? "rtl" : localeDirection(locale);
}

/** The interface's current direction: where text with no letters yet (an empty draft) starts. */
export function currentInterfaceDirection(): "ltr" | "rtl" {
  return typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr";
}

/**
 * Marks text that may come from outside the interface catalog (a device name, a server tagline,
 * a desktop message) when it holds no right-to-left letter: it then keeps its own reading
 * direction, so its punctuation and truncation stay in place, while lining up with the interface
 * (scient-interface-direction.css). Text with a Hebrew letter keeps the interface's direction.
 */
export function ownDirectionProps(text: string | null | undefined): { "data-own-direction"?: "" } {
  return text && !hasRightToLeftLetter(text) ? { "data-own-direction": "" } : {};
}

/**
 * Direction of a work entry's one-line label. A command reads left to right like in a terminal,
 * whatever its first letter; other text follows `ownDirectionProps`, so an English server warning
 * truncates at its end.
 */
export function workEntryLabelDirectionProps(
  label: string,
  isCommand: boolean,
): { "data-own-direction"?: "" | "ltr" } {
  return isCommand ? { "data-own-direction": "ltr" } : ownDirectionProps(label);
}

/**
 * Values joined by an arrow ("1.2.0 → 1.3.0", a renamed file, a key chord) as one left-to-right
 * unit in a right-to-left interface, so the arrow still points from each value to the next: the
 * bidi algorithm would otherwise reorder values without letters, or with Hebrew ones. An arrow
 * placed between two laid-out items instead carries `data-layout-arrow`.
 */
export function arrowSequence(values: ReadonlyArray<string>, arrow: "→" | "←" = "→"): string {
  const sequence = values.join(` ${arrow} `);
  return currentInterfaceDirection() === "rtl" ? `\u2066${sequence}\u2069` : sequence;
}
