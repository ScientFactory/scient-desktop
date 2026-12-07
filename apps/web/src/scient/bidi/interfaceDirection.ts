/**
 * Direction of the application interface: right to left for a language written in a
 * right-to-left script, or for every language when the development pseudo-locale is on.
 * Conversation and document content keep their own direction (see `contentDirection.ts`).
 */

import { localeDirection } from "@t3tools/shared/localeDirection";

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
