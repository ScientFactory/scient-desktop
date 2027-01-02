import type { BrowserWindow, WebContents } from "electron";

/** A desktop browser tab as Scient holds it: its page, the app window showing it, and its choice. */
export interface PreviewTab {
  readonly tabId: string;
  readonly guest: WebContents;
  readonly window: BrowserWindow;
}

interface Entry extends PreviewTab {
  /** When the person last chose this tab; 0 while another tab of its window is chosen. */
  chosen: number;
}

const entries = new Map<string, Entry>();
const focused = new WeakMap<BrowserWindow, number>();
const listeners = new Set<() => void>();
let turn = 0;

const changed = () => {
  for (const listener of listeners) listener();
};
const live = () =>
  [...entries.values()].filter(
    ({ guest, window }) => !guest.isDestroyed() && !window.isDestroyed(),
  );

/** The tab's page attached, or moved to another app window. */
export function showPreviewTab(tab: PreviewTab) {
  const before = entries.get(tab.tabId);
  if (before?.guest === tab.guest && before.window === tab.window) return;
  entries.set(tab.tabId, { ...tab, chosen: before?.guest === tab.guest ? before.chosen : 0 });
  changed();
}

/** Selection is the renderer's word: a page hidden under a menu is still the chosen tab. */
export function choosePreviewTab(tabId: string, selected: boolean) {
  const entry = entries.get(tabId);
  if (!entry || selected === entry.chosen > 0) return;
  entry.chosen = selected ? ++turn : 0;
  changed();
}

/** The person pressed something of this tab's in the app: it is the current one, in its window. */
export function pressPreviewTab(tabId: string) {
  const entry = entries.get(tabId);
  if (!entry) return;
  entry.chosen = ++turn;
  focused.set(entry.window, ++turn);
  changed();
}

/**
 * Input reached this tab's page: of several shown together, it is the current one. An agent's
 * input in the background changes nothing.
 */
export function usePreviewTab(tabId: string) {
  const entry = entries.get(tabId);
  if (!entry?.chosen || !entry.window.isFocused()) return;
  if (activePreviewTab(entry.window) === entry) return;
  entry.chosen = ++turn;
  changed();
}

export function focusPreviewWindow(window: BrowserWindow) {
  focused.set(window, ++turn);
  changed();
}

export function forgetPreviewTab(tabId: string) {
  if (entries.delete(tabId)) changed();
}

export const previewTabs = (): ReadonlyArray<PreviewTab> => live();

export const previewTab = (tabId: string): PreviewTab | undefined =>
  live().find((entry) => entry.tabId === tabId);

/** The app window used last, of those with a browser tab. */
export function lastPreviewWindow(): BrowserWindow | undefined {
  return live()
    .map(({ window }) => window)
    .reduce<BrowserWindow | undefined>(
      (last, window) =>
        last && (focused.get(last) ?? 0) >= (focused.get(window) ?? 0) ? last : window,
      undefined,
    );
}

export function activePreviewTab(window: BrowserWindow | undefined): PreviewTab | undefined {
  return live()
    .filter((entry) => entry.window === window && entry.chosen > 0)
    .reduce<Entry | undefined>(
      (last, entry) => (last && last.chosen >= entry.chosen ? last : entry),
      undefined,
    );
}

export function watchPreviewTabs(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
