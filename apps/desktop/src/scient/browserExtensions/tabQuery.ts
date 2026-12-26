/** `chrome.tabs.query`'s questions about windows, which the library leaves out. */
export interface WindowQuery {
  readonly windowId?: number;
  readonly currentWindow?: boolean;
  readonly lastFocusedWindow?: boolean;
  readonly windowType?: string;
}
const WINDOW_ID_CURRENT = -2;

export function splitWindowQuery<T extends WindowQuery>(query: T) {
  const { windowId, currentWindow, lastFocusedWindow, windowType, ...rest } = query;
  return { windows: { windowId, currentWindow, lastFocusedWindow, windowType }, rest };
}

/** `last` is the app window used last; an extension's own window is a "popup" beside those. */
export const matchesWindowQuery = (
  query: { readonly [K in keyof WindowQuery]: WindowQuery[K] | undefined },
  windowId: number,
  last: number | undefined,
  type: "normal" | "popup",
) =>
  (query.windowId === undefined ||
    windowId === (query.windowId === WINDOW_ID_CURRENT ? last : query.windowId)) &&
  (query.currentWindow === undefined || (windowId === last) === query.currentWindow) &&
  (query.lastFocusedWindow === undefined || (windowId === last) === query.lastFocusedWindow) &&
  (query.windowType === undefined || query.windowType === type);
