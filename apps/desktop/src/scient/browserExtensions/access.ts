/**
 * What an extension gets of the APIs the library answers. The library itself checks nothing: any
 * page of any extension can call any of its handlers by name and hear any of its events. These are
 * Chrome's rules for them, by what the extension's manifest names.
 */
import { permissionsOf, reaches } from "./permissions.ts";

export interface Asker {
  readonly manifest: Record<string, unknown>;
  /** The tabs the person used it on, each with the site it showed then: Chrome's `activeTab`. */
  readonly usedOn: ReadonlyMap<number, string>;
}

/** The permission every call and event of an API needs. */
const NAMED: Readonly<Record<string, string>> = {
  cookies: "cookies",
  contextMenus: "contextMenus",
  identity: "identity",
  notifications: "notifications",
  webNavigation: "webNavigation",
};
/** What a tab says of the page in it. */
const PAGE_FIELDS = ["url", "pendingUrl", "title", "favIconUrl"];

/** The site an address is of, for one that has one: `data:` and the like share the origin "null". */
export function siteOf(url: string | undefined): string | undefined {
  const origin = URL.parse(url ?? "")?.origin;
  return origin && origin !== "null" ? origin : undefined;
}

const has = ({ manifest }: Asker, permission: string) =>
  permissionsOf(manifest).includes(permission);
const needed = (name: string) => NAMED[name.slice(0, name.indexOf("."))];

/** Whether it may know which page a tab shows. */
export function seesTab(asker: Asker, tabId: number, url: string) {
  if (has(asker, "tabs") || reaches(asker.manifest, url)) return true;
  const site = asker.usedOn.get(tabId);
  return has(asker, "activeTab") && site !== undefined && site === siteOf(url);
}

interface Cookie {
  readonly domain?: string;
  readonly path?: string;
  readonly secure?: boolean;
}
const reachesCookie = ({ manifest }: Asker, cookie: Cookie | undefined) =>
  reaches(
    manifest,
    `${cookie?.secure ? "https" : "http"}://${(cookie?.domain ?? "").replace(/^\./, "")}${cookie?.path ?? "/"}`,
  );

export const withoutPage = (tab: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(tab).filter(([key]) => !PAGE_FIELDS.includes(key)));
/** Tabs, alone, listed or inside their windows, without the pages it may not know. */
function withoutPages(asker: Asker, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((each) => withoutPages(asker, each));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.tabs)) return { ...record, tabs: withoutPages(asker, record.tabs) };
  const { id, url } = record;
  const hidden =
    typeof id === "number" && "windowId" in record && !seesTab(asker, id, String(url ?? ""));
  return hidden ? withoutPage(record) : value;
}

/** Why a call is refused, or undefined for one that goes ahead. */
export function refusal(
  asker: Asker,
  name: string,
  args: ReadonlyArray<unknown>,
): string | undefined {
  const permission = needed(name);
  if (permission && !has(asker, permission)) return `it needs the ${permission} permission`;
  if (/^cookies\.(?:get|set|remove)$/.test(name)) {
    const url = (args[0] as { url?: unknown } | undefined)?.url;
    if (typeof url !== "string" || !reaches(asker.manifest, url))
      return "the extension doesn't have that site";
  }
  return undefined;
}

/** A call's answer as this extension gets it. */
export function answerFor(asker: Asker, name: string, answer: unknown): unknown {
  if (name === "cookies.getAll" && Array.isArray(answer))
    return answer.filter((cookie: Cookie) => reachesCookie(asker, cookie));
  return withoutPages(asker, answer);
}

/** An event as this extension hears it, or undefined when it doesn't. */
export function eventFor(
  asker: Asker,
  name: string,
  args: ReadonlyArray<unknown>,
): ReadonlyArray<unknown> | undefined {
  const permission = needed(name);
  if (permission && !has(asker, permission)) return undefined;
  if (name === "cookies.onChanged") {
    const [change] = args as [{ cookie?: Cookie } | undefined];
    return reachesCookie(asker, change?.cookie) ? args : undefined;
  }
  if (name === "tabs.onUpdated") {
    const [id, change, tab] = args as [number, Record<string, unknown>, Record<string, unknown>];
    if (seesTab(asker, id, String(tab?.url ?? ""))) return args;
    const rest = withoutPage(change ?? {});
    return Object.keys(rest).length > 0 ? [id, rest, withoutPage(tab ?? {})] : undefined;
  }
  return args.map((each) => withoutPages(asker, each));
}
