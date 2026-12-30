import {
  normalizeImportedCitationKey,
  type ScientSourceCandidate,
  type ZoteroCollectionsResult,
  type ZoteroImportScope,
  type ZoteroLibraryPage,
} from "@scientfactory/scient-sources";

import {
  collectionFromRaw,
  decodeZoteroRawCollections,
  decodeZoteroRawItem,
  decodeZoteroRawItems,
  importableZoteroItems,
  zoteroDescendantCollectionKeys,
  zoteroItemMaterial,
  ZOTERO_ITEM_KEY_PATTERN,
  ZOTERO_PDFS_PER_ITEM,
  type ZoteroItemMaterial,
  type ZoteroLibraryCollection,
  type ZoteroRawItem,
} from "./ZoteroItems.ts";

const MAX_PAGE_SIZE = 100;
/** Zotero takes at most 50 keys in one `itemKey` filter. */
const ZOTERO_KEYS_PER_REQUEST = 50;
const MAX_ZOTERO_COLLECTIONS = 10_000;
const MAX_ZOTERO_SCOPED_BROWSE_ITEMS = 10_000;

export type ZoteroConnectionKind = "local" | "web";

export interface ZoteroResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

/** A PDF copied out of Zotero for import; `release` removes any temporary copy. */
export interface ZoteroAttachmentFile {
  readonly path: string;
  readonly fileName: string | null;
  readonly release: () => Promise<void>;
}

/**
 * One way to reach a Zotero library: the local API on this computer, or zotero.org.
 * Paths are relative to the library, such as `/items/top`.
 */
export interface ZoteroTransport {
  readonly connection: ZoteroConnectionKind;
  readonly get: (path: string) => Promise<ZoteroResponse>;
  readonly attachmentFile: (attachment: ZoteroRawItem) => Promise<ZoteroAttachmentFile | null>;
  /** Better BibTeX's keys for items that do not carry one themselves. */
  readonly citationKeys?: (itemKeys: ReadonlyArray<string>) => Promise<ReadonlyMap<string, string>>;
}

function assertZoteroResponse(response: ZoteroResponse): void {
  if (response.status === 403) throw new Error("ZOTERO_ACCESS_DISABLED");
  if (response.status === 501) throw new Error("ZOTERO_INCOMPATIBLE");
  if (response.status === 429 || response.status === 503) {
    throw new Error("Zotero is busy. Try again in a minute.");
  }
  if (response.status === 404) throw new Error("The Zotero item or collection was not found.");
  if (response.status !== 200) throw new Error(`Zotero returned HTTP ${response.status}.`);
}

async function getJson(transport: ZoteroTransport, path: string) {
  const response = await transport.get(path);
  assertZoteroResponse(response);
  return { response, value: JSON.parse(response.body) as unknown };
}

function totalResults(response: ZoteroResponse, fallback: number): number {
  const reported = Number.parseInt(response.headers["total-results"] ?? String(fallback), 10);
  return Number.isFinite(reported) && reported >= 0 ? reported : fallback;
}

function libraryVersionOf(response: ZoteroResponse): number | null {
  const version = Number(response.headers["last-modified-version"] ?? Number.NaN);
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

/** An item as Zotero answered it, with the database its version counts in (Zotero 10 names it). */
export function zoteroItemFrom(response: ZoteroResponse, item: ZoteroRawItem): ZoteroRawItem {
  const serverId = response.headers["zotero-server-id"]?.trim();
  return serverId ? { ...item, serverId } : item;
}

/** The library's version now, from a listing; null when Zotero does not say. */
export async function readZoteroLibraryVersion(transport: ZoteroTransport): Promise<number | null> {
  const { response } = await getJson(transport, "/items?format=json&limit=1");
  return libraryVersionOf(response);
}

/**
 * The keys of the items changed, trashed or deleted after a library version, and the library's
 * version as Zotero answered; null when the answer is not the one zotero.org documents.
 */
export async function readZoteroChangesSince(
  transport: ZoteroTransport,
  since: number,
): Promise<{ readonly libraryVersion: number; readonly keys: ReadonlySet<string> } | null> {
  const parameters = new URLSearchParams({
    format: "versions",
    since: String(since),
    includeTrashed: "1",
  });
  const changed = await getJson(transport, `/items?${parameters.toString()}`);
  const deleted = await getJson(transport, `/deleted?since=${since}`);
  const libraryVersion = libraryVersionOf(changed.response);
  const versions = changed.value;
  const gone = (deleted.value as { readonly items?: unknown } | null)?.items;
  if (
    libraryVersion === null ||
    typeof versions !== "object" ||
    versions === null ||
    Array.isArray(versions) ||
    !Array.isArray(gone)
  ) {
    return null;
  }
  const keys = [...Object.keys(versions), ...gone];
  return keys.every((key) => typeof key === "string" && ZOTERO_ITEM_KEY_PATTERN.test(key))
    ? { libraryVersion, keys: new Set(keys as ReadonlyArray<string>) }
    : null;
}

/** Each item's parent key, null for a top-level item; an item Zotero no longer has is absent. */
export async function readZoteroParents(
  transport: ZoteroTransport,
  keys: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, string | null>> {
  const parents = new Map<string, string | null>();
  for (let index = 0; index < keys.length; index += ZOTERO_KEYS_PER_REQUEST) {
    const parameters = new URLSearchParams({
      format: "json",
      itemKey: keys.slice(index, index + ZOTERO_KEYS_PER_REQUEST).join(","),
      includeTrashed: "1",
      limit: String(ZOTERO_KEYS_PER_REQUEST),
    });
    const { value } = await getJson(transport, `/items?${parameters.toString()}`);
    for (const item of decodeZoteroRawItems(value)) {
      const parent = item.data.parentItem;
      parents.set(item.key, typeof parent === "string" ? parent : null);
    }
  }
  return parents;
}

/** Every collection of the library, with the library it is in. */
export async function listZoteroLibraryCollections(
  transport: ZoteroTransport,
): Promise<ReadonlyArray<ZoteroLibraryCollection>> {
  const collections: ZoteroLibraryCollection[] = [];
  let start = 0;
  while (true) {
    const parameters = new URLSearchParams({
      format: "json",
      limit: String(MAX_PAGE_SIZE),
      start: String(start),
      sort: "title",
      direction: "asc",
    });
    const { response, value } = await getJson(transport, `/collections?${parameters.toString()}`);
    const page = decodeZoteroRawCollections(value).map(collectionFromRaw);
    collections.push(...page);
    if (collections.length > MAX_ZOTERO_COLLECTIONS) {
      throw new Error("Zotero contains too many collections for one import session.");
    }
    start += page.length;
    if (page.length === 0 || start >= totalResults(response, collections.length)) break;
  }
  return collections;
}

export async function listZoteroCollectionsWith(
  transport: ZoteroTransport,
): Promise<ZoteroCollectionsResult> {
  const collections = await listZoteroLibraryCollections(transport);
  return { collections: collections.map(({ libraryId: _libraryId, ...collection }) => collection) };
}

function scopePath(scope: ZoteroImportScope): string {
  if (scope.kind === "library") return "/items/top";
  if (!ZOTERO_ITEM_KEY_PATTERN.test(scope.collectionKey)) {
    throw new Error("The Zotero collection key is invalid.");
  }
  return `/collections/${scope.collectionKey}/items/top`;
}

async function readItemPage(
  transport: ZoteroTransport,
  input: {
    readonly path: string;
    readonly query: string;
    readonly start: number;
    readonly limit: number;
  },
): Promise<{ readonly rawItems: ReadonlyArray<ZoteroRawItem>; readonly total: number }> {
  const parameters = new URLSearchParams({
    format: "json",
    itemType: "-attachment",
    limit: String(input.limit),
    start: String(input.start),
    sort: "dateModified",
    direction: "desc",
  });
  const query = input.query.trim();
  if (query) parameters.set("q", query);
  const { response, value } = await getJson(transport, `${input.path}?${parameters.toString()}`);
  const rawItems = decodeZoteroRawItems(value).map((item) => zoteroItemFrom(response, item));
  return { rawItems, total: totalResults(response, rawItems.length) };
}

async function readAllItemsAtPath(
  transport: ZoteroTransport,
  path: string,
  query: string,
  maximumItems: number,
): Promise<ReadonlyArray<ZoteroRawItem>> {
  const items: ZoteroRawItem[] = [];
  let start = 0;
  while (true) {
    const page = await readItemPage(transport, { path, query, start, limit: MAX_PAGE_SIZE });
    items.push(...importableZoteroItems(page.rawItems));
    start += page.rawItems.length;
    if (items.length > maximumItems) {
      throw new Error(
        `This Zotero scope contains more than ${maximumItems} references. Choose a smaller collection or search result.`,
      );
    }
    if (page.rawItems.length === 0 || start >= page.total) break;
  }
  return items;
}

async function readAllScopedItems(
  transport: ZoteroTransport,
  scope: ZoteroImportScope,
  query: string,
  maximumItems: number = MAX_ZOTERO_SCOPED_BROWSE_ITEMS,
): Promise<ReadonlyArray<ZoteroRawItem>> {
  if (scope.kind === "library" || !scope.includeSubcollections) {
    return readAllItemsAtPath(transport, scopePath(scope), query, maximumItems);
  }
  const collections = await listZoteroLibraryCollections(transport);
  if (!collections.some((collection) => collection.key === scope.collectionKey)) {
    throw new Error("The Zotero collection no longer exists.");
  }
  const keys = zoteroDescendantCollectionKeys(scope.collectionKey, collections);
  const unique = new Map<string, ZoteroRawItem>();
  for (let index = 0; index < keys.length; index += 4) {
    const batch = await Promise.all(
      keys
        .slice(index, index + 4)
        .map((key) =>
          readAllItemsAtPath(transport, `/collections/${key}/items/top`, query, maximumItems),
        ),
    );
    for (const items of batch) {
      for (const item of items) unique.set(item.key, item);
    }
    if (unique.size > maximumItems) {
      throw new Error(
        `This Zotero collection contains more than ${maximumItems} references. Choose a smaller collection or search result.`,
      );
    }
  }
  return [...unique.values()].sort((left, right) => {
    const byDate = (right.data.dateModified ?? "").localeCompare(left.data.dateModified ?? "");
    return byDate || left.key.localeCompare(right.key);
  });
}

export async function listZoteroLibraryWith(
  transport: ZoteroTransport,
  input: {
    readonly scope: ZoteroImportScope;
    readonly query: string;
    readonly start: number;
    readonly limit: number;
  },
): Promise<ZoteroLibraryPage> {
  const start = Math.max(0, Math.trunc(input.start));
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(input.limit)));
  const toCandidate = (item: ZoteroRawItem) => zoteroItemMaterial(item, []).candidate;
  if (input.scope.kind === "collection" && input.scope.includeSubcollections) {
    const allItems = await readAllScopedItems(transport, input.scope, input.query);
    const items = allItems.slice(start, start + limit).map(toCandidate);
    return {
      scope: input.scope,
      items,
      start,
      nextStart: start + items.length,
      total: allItems.length,
      hasMore: start + items.length < allItems.length,
    };
  }
  const path = scopePath(input.scope);
  const page = await readItemPage(transport, { path, query: input.query, start, limit });
  const items = importableZoteroItems(page.rawItems).map(toCandidate);
  return {
    scope: input.scope,
    items,
    start,
    nextStart: start + page.rawItems.length,
    total:
      start === 0 && !input.query.trim()
        ? Math.max(0, page.total - (await countStandaloneNotes(transport, path)))
        : page.total,
    hasMore: start + page.rawItems.length < page.total,
  };
}

/** Zotero's count of a scope's items holds its standalone notes, which an import passes by. */
async function countStandaloneNotes(transport: ZoteroTransport, path: string): Promise<number> {
  const parameters = new URLSearchParams({ format: "json", itemType: "note", limit: "1" });
  const { response } = await getJson(transport, `${path}?${parameters.toString()}`);
  return totalResults(response, 0);
}

/** How many references one import of a scope may reach, over all its parts. */
const ZOTERO_RUN_ITEM_LIMIT = 100_000;

/** The item paths a scope covers: one, or one for each collection under the chosen one. */
async function scopeItemPaths(
  transport: ZoteroTransport,
  scope: ZoteroImportScope,
): Promise<ReadonlyArray<string>> {
  if (scope.kind === "library" || !scope.includeSubcollections) return [scopePath(scope)];
  const collections = await listZoteroLibraryCollections(transport);
  if (!collections.some((collection) => collection.key === scope.collectionKey)) {
    throw new Error("The Zotero collection no longer exists.");
  }
  return zoteroDescendantCollectionKeys(scope.collectionKey, collections).map(
    (key) => `/collections/${key}/items/top`,
  );
}

/**
 * The keys of the items at a path that an item-type filter keeps. Zotero answers a keys-only
 * listing whole, in one request, so a library of any size is listed without paging.
 */
async function readItemKeys(
  transport: ZoteroTransport,
  path: string,
  itemType: string,
): Promise<ReadonlyArray<string>> {
  const parameters = new URLSearchParams({
    format: "keys",
    itemType,
    sort: "dateModified",
    direction: "desc",
  });
  const response = await transport.get(`${path}?${parameters.toString()}`);
  assertZoteroResponse(response);
  const keys = response.body.split("\n").flatMap((line) => (line.trim() ? [line.trim()] : []));
  if (!keys.every((key) => /^[A-Z0-9]{8}$/u.test(key))) {
    throw new Error("Zotero did not return a list of item keys.");
  }
  return keys;
}

/** The distinct keys of one item type over several paths: an item may be filed in two. */
async function readDistinctItemKeys(
  transport: ZoteroTransport,
  paths: ReadonlyArray<string>,
  itemType: string,
): Promise<ReadonlySet<string>> {
  const keys = new Set<string>();
  for (const path of paths) {
    for (const key of await readItemKeys(transport, path, itemType)) keys.add(key);
  }
  return keys;
}

/** Every reference of a scope, by key, in Zotero's order; a scope past the limit is refused. */
export async function listZoteroScopeItemKeysWith(
  transport: ZoteroTransport,
  scope: ZoteroImportScope,
): Promise<ReadonlyArray<string>> {
  const paths = await scopeItemPaths(transport, scope);
  // Top-level items that are not files, less the notes that stand alone: the references.
  const notes = await readDistinctItemKeys(transport, paths, "note");
  const keys = [...(await readDistinctItemKeys(transport, paths, "-attachment"))].filter(
    (key) => !notes.has(key),
  );
  if (keys.length > ZOTERO_RUN_ITEM_LIMIT) {
    throw new Error(
      `This Zotero scope contains more than ${ZOTERO_RUN_ITEM_LIMIT.toLocaleString("en-US")} references. Choose a smaller collection.`,
    );
  }
  return keys;
}

/**
 * Notes and files in a scope that belong to no reference. An import brings references with
 * what hangs on them, so these are passed by; the import says how many. Null when Zotero
 * could not be asked: the import goes on and says they were not counted, never zero.
 */
export async function countZoteroScopeStandalone(
  transport: ZoteroTransport,
  scope: ZoteroImportScope,
): Promise<{ readonly notes: number; readonly files: number } | null> {
  try {
    const paths = await scopeItemPaths(transport, scope);
    return {
      notes: (await readDistinctItemKeys(transport, paths, "note")).size,
      files: (await readDistinctItemKeys(transport, paths, "attachment")).size,
    };
  } catch {
    return null;
  }
}

/** Every item at a path, page by page. */
async function readAllPages(
  transport: ZoteroTransport,
  path: string,
  query: Readonly<Record<string, string>> = {},
): Promise<ReadonlyArray<ZoteroRawItem>> {
  const items: ZoteroRawItem[] = [];
  let start = 0;
  while (true) {
    const parameters = new URLSearchParams({
      ...query,
      format: "json",
      limit: String(MAX_PAGE_SIZE),
      start: String(start),
    });
    const { response, value } = await getJson(transport, `${path}?${parameters.toString()}`);
    const page = decodeZoteroRawItems(value);
    items.push(...page);
    start += page.length;
    if (page.length === 0 || start >= totalResults(response, items.length)) break;
  }
  return items;
}

/** An item's notes, files and other children; Zotero's highlights are children of a file, not here. */
export function readZoteroItemChildren(
  transport: ZoteroTransport,
  itemKey: string,
): Promise<ReadonlyArray<ZoteroRawItem>> {
  return readAllPages(transport, `/items/${itemKey}/children`);
}

/**
 * The highlights and comments on an item's files. zotero.org counts them on each file
 * (`numChildren`) and lists them as its children. Zotero on this computer counts none and lists
 * only notes and files as children, but a search by the item's key reaches its files' ones.
 */
async function readZoteroAnnotations(
  transport: ZoteroTransport,
  itemKey: string,
  children: ReadonlyArray<ZoteroRawItem>,
): Promise<ReadonlyArray<ZoteroRawItem>> {
  const files = children.filter((child) => child.data.itemType === "attachment");
  if (transport.connection === "local") {
    return files.length > 0
      ? readAllPages(transport, "/items", { itemKey, itemType: "annotation" })
      : [];
  }
  const annotations: ZoteroRawItem[] = [];
  for (const file of files) {
    if ((file.meta?.numChildren ?? 0) === 0) continue;
    const on = await readAllPages(transport, `/items/${file.key}/children`);
    annotations.push(...on.filter((child) => child.data.itemType === "annotation"));
  }
  return annotations;
}

async function readZoteroItemWithChildren(
  transport: ZoteroTransport,
  itemKey: string,
): Promise<{ readonly item: ZoteroRawItem; readonly children: ReadonlyArray<ZoteroRawItem> }> {
  if (!ZOTERO_ITEM_KEY_PATTERN.test(itemKey)) throw new Error("The Zotero item key is invalid.");
  const [{ response, value }, children] = await Promise.all([
    getJson(transport, `/items/${itemKey}?format=json`),
    readZoteroItemChildren(transport, itemKey),
  ]);
  const annotations = await readZoteroAnnotations(transport, itemKey, children);
  return {
    item: zoteroItemFrom(response, decodeZoteroRawItem(value)),
    children: [...children, ...annotations],
  };
}

/** One item with its notes, PDFs and citation key; Better BibTeX fills a key Zotero lacks. */
export async function readZoteroItemMaterial(
  transport: ZoteroTransport,
  itemKey: string,
): Promise<ZoteroItemMaterial> {
  const { item, children } = await readZoteroItemWithChildren(transport, itemKey);
  const material = zoteroItemMaterial(item, children);
  if (material.citationKey || !transport.citationKeys) return material;
  const keys = await transport.citationKeys([item.key]).catch(() => new Map<string, string>());
  const citationKey = normalizeImportedCitationKey(keys.get(item.key));
  return citationKey
    ? { ...material, citationKey, candidate: { ...material.candidate, citationKey } }
    : material;
}

export async function getZoteroItemWith(
  transport: ZoteroTransport,
  itemKey: string,
): Promise<ScientSourceCandidate> {
  return (await readZoteroItemMaterial(transport, itemKey)).candidate;
}

/**
 * Copies an item's PDFs out of Zotero for import. Every returned file must be
 * released, including on failure; a file Zotero cannot provide is skipped.
 */
export async function readZoteroAttachmentFiles(
  transport: ZoteroTransport,
  pdfs: ReadonlyArray<ZoteroRawItem>,
): Promise<ReadonlyArray<ZoteroAttachmentFile & { readonly attachmentKey: string }>> {
  const files: Array<ZoteroAttachmentFile & { readonly attachmentKey: string }> = [];
  try {
    for (const pdf of pdfs.slice(0, ZOTERO_PDFS_PER_ITEM)) {
      const file = await transport.attachmentFile(pdf);
      if (file) files.push({ ...file, attachmentKey: pdf.key });
    }
    return files;
  } catch (error) {
    await Promise.all(files.map((file) => file.release().catch(() => undefined)));
    throw error;
  }
}
