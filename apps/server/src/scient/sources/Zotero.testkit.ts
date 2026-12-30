import type { ZoteroAccess } from "./ZoteroConnections.ts";
import type { ZoteroRawItem } from "./ZoteroItems.ts";
import type { ZoteroResponse, ZoteroTransport } from "./ZoteroLibraryReader.ts";

type ItemData = ZoteroRawItem["data"];

export function zoteroItem(
  key: string,
  data: Omit<Partial<ItemData>, "key"> = {},
  libraryId: string | number = 0,
): ZoteroRawItem {
  const version = data.version ?? 1;
  const whole = { itemType: "journalArticle", ...data, key, version };
  return {
    key,
    version,
    library: { type: "user", id: libraryId },
    data: whole,
    // As the decoder does for Zotero's own answer: every non-empty text field, by name.
    fields: Object.fromEntries(
      Object.entries(whole).flatMap(([name, value]) =>
        typeof value === "string" && value.trim() ? [[name, value]] : [],
      ),
    ),
  };
}

export interface FakeZoteroLibrary {
  readonly items: Map<string, { item: ZoteroRawItem; children: ReadonlyArray<ZoteroRawItem> }>;
  /** Highlights and comments, by the key of the file they are on. */
  readonly annotations?: ReadonlyMap<string, ReadonlyArray<ZoteroRawItem>>;
  readonly files?: ReadonlyMap<string, string>;
  readonly failures?: ReadonlyMap<string, Error>;
  readonly citationKeys?: ReadonlyMap<string, string>;
  readonly collections?: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly parent?: string;
  }>;
  /** The library its collections say they are in; My Library on this computer by default. */
  readonly library?: ZoteroRawItem["library"];
  /** The database Zotero 10 says its versions belong to; absent for an earlier Zotero. */
  readonly serverId?: string;
}

const json = (value: unknown, total?: number): ZoteroResponse => ({
  status: 200,
  headers: total === undefined ? {} : { "total-results": String(total) },
  body: JSON.stringify(value),
});

/** Answers the library paths Sources reads, from memory. */
export function fakeZoteroTransport(
  library: FakeZoteroLibrary,
  connection: ZoteroTransport["connection"] = "local",
): ZoteroTransport & { readonly requests: string[] } {
  const requests: string[] = [];
  const answer = async (path: string): Promise<ZoteroResponse> => {
    const [route = ""] = path.split("?");
    const match = /^\/items\/([A-Z0-9]{8})(\/children)?$/u.exec(route);
    if (match?.[1]) {
      const failure = library.failures?.get(match[1]);
      if (failure) throw failure;
      // zotero.org lists a file's highlights as its children.
      const onFile = match[2] ? library.annotations?.get(match[1]) : undefined;
      if (onFile) return json(onFile, onFile.length);
      const entry = library.items.get(match[1]);
      if (!entry) return { status: 404, headers: {}, body: "" };
      return match[2] ? json(entry.children, entry.children.length) : json(entry.item);
    }
    const query = new URLSearchParams(path.split("?")[1] ?? "");
    if (route === "/items" && query.get("itemType") === "annotation") {
      // Zotero on this computer: a search by an item's key reaches its files' highlights.
      const files = library.items.get(query.get("itemKey") ?? "")?.children ?? [];
      const found = files.flatMap((file) => library.annotations?.get(file.key) ?? []);
      return json(found, found.length);
    }
    const top = /^(?:\/collections\/([A-Z0-9]{8}))?\/items\/top$/u.exec(route);
    if (top) {
      // As Zotero filters: `itemType=note` keeps one type, `-attachment` leaves one out.
      const wanted = new URLSearchParams(path.split("?")[1] ?? "").get("itemType");
      const inCollection = top[1];
      const items = [...library.items.values()]
        .map((entry) => entry.item)
        .filter((item) => !inCollection || (item.data.collections ?? []).includes(inCollection))
        .filter((item) =>
          !wanted
            ? true
            : wanted.startsWith("-")
              ? item.data.itemType !== wanted.slice(1)
              : item.data.itemType === wanted,
        );
      // A keys-only listing is plain text, one key a line, as Zotero answers it.
      return new URLSearchParams(path.split("?")[1] ?? "").get("format") === "keys"
        ? { status: 200, headers: {}, body: items.map((item) => item.key).join("\n") }
        : json(items, items.length);
    }
    if (route === "/collections") {
      const collections = (library.collections ?? []).map((collection) => ({
        key: collection.key,
        library: library.library ?? { type: "user", id: 0 },
        data: {
          key: collection.key,
          name: collection.name,
          parentCollection: collection.parent ?? false,
        },
      }));
      return json(collections, collections.length);
    }
    return { status: 404, headers: {}, body: "" };
  };
  return {
    connection,
    requests,
    get: async (path) => {
      requests.push(path);
      const response = await answer(path);
      return library.serverId === undefined
        ? response
        : { ...response, headers: { ...response.headers, "zotero-server-id": library.serverId } };
    },
    attachmentFile: async (attachment) => {
      const path = library.files?.get(attachment.key);
      return path
        ? { path, fileName: attachment.data.filename ?? null, release: async () => undefined }
        : null;
    },
    ...(library.citationKeys
      ? { citationKeys: async () => library.citationKeys ?? new Map<string, string>() }
      : {}),
  };
}

/** Zotero on this computer, open and answering from `local`. */
export const fakeZoteroAccess = (local: ZoteroTransport): ZoteroAccess => ({
  webKey: async () => null,
  local,
  inspectLocal: async () => ({ state: "ready", apiVersion: 3, message: "Ready." }),
});

/** Zotero on this computer with My Library from `local` and one group from `group`. */
export const fakeZoteroAccessWithGroup = (
  local: ZoteroTransport,
  groupId: string,
  group: ZoteroTransport,
): ZoteroAccess => ({
  ...fakeZoteroAccess(local),
  localGroups: {
    list: async () => [{ groupId, name: "Lab", canWrite: false }],
    transport: (id) => {
      if (id !== groupId) throw new Error(`No group ${id} in this fixture.`);
      return group;
    },
  },
});

export const zoteroGroupItem = (
  key: string,
  data: Omit<Partial<ItemData>, "key">,
  groupId: string,
): ZoteroRawItem => ({ ...zoteroItem(key, data), library: { type: "group", id: Number(groupId) } });
