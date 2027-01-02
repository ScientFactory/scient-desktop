/** What this puts before a key of `chrome.storage.sync`, which is kept in the local area. */
export const SYNC_PREFIX = "scient.sync:";

/**
 * Gives `chrome.storage.sync` and `.managed` contents of their own: Electron has neither, and as other
 * names for the local area an extension that moves a setting between them deletes it. Synced keys stay
 * on this computer, in the local area under `prefix`. Runs from its source: uses nothing from outside.
 */
export function separateStorageAreas(prefix: string): void {
  type Items = Record<string, unknown>;
  type Done = (answer?: unknown) => void;
  type Listener = (...args: ReadonlyArray<unknown>) => void;
  type Event = {
    addListener: (listener: Listener) => void;
    removeListener: (listener: Listener) => void;
    hasListener: (listener: Listener) => boolean;
    hasListeners?: () => boolean;
  };
  type Method = (...args: ReadonlyArray<unknown>) => Promise<unknown> | undefined;
  type Area = Record<"get" | "set" | "remove" | "clear", Method> &
    Partial<Record<"getKeys" | "getBytesInUse", Method>> & { onChanged?: Event };
  type Storage = { local?: Area; sync?: object; managed?: object; onChanged?: Event };
  const page = globalThis as unknown as Record<string, { storage?: Storage } | undefined>;
  const done = Symbol.for("scient.storage");

  const synced = (key: string) => key.startsWith(prefix);
  const picked = (items: unknown, sync: boolean): Items =>
    Object.fromEntries(
      Object.entries((items ?? {}) as Items).flatMap(([key, value]) =>
        synced(key) === sync ? [[sync ? key.slice(prefix.length) : key, value]] : [],
      ),
    );
  const prefixed = (keys: unknown): unknown =>
    typeof keys === "string"
      ? prefix + keys
      : Array.isArray(keys)
        ? keys.map((key) => prefix + String(key))
        : keys && typeof keys === "object"
          ? Object.fromEntries(Object.entries(keys).map(([key, value]) => [prefix + key, value]))
          : keys;
  /** By callback, `chrome.runtime.lastError` is still there for the caller to read. */
  const ask = (
    call: Method,
    given: ReadonlyArray<unknown>,
    back: unknown,
    shape: (answer: unknown) => unknown = (answer) => answer,
  ) =>
    typeof back === "function"
      ? void call(...given, (answer: unknown) => (back as Done)(shape(answer)))
      : call(...given)?.then(shape);
  const answered = (work: Promise<unknown>, back: unknown) => {
    if (typeof back !== "function") return work;
    void work.then(
      (answer) => (back as Done)(answer),
      () => (back as Done)(),
    );
    return undefined;
  };
  /** `event`, with each listener told what `told` makes of it, which may be nothing. */
  const heard = (
    event: Event,
    told: (args: ReadonlyArray<unknown>) => ReadonlyArray<ReadonlyArray<unknown>>,
  ): Event => {
    const given = new Map<Listener, Listener>();
    return {
      addListener(listener) {
        if (typeof listener !== "function" || given.has(listener)) return;
        const mine: Listener = (...args) => {
          for (const each of told(args)) listener(...each);
        };
        given.set(listener, mine);
        event.addListener(mine);
      },
      removeListener(listener) {
        const mine = given.get(listener);
        if (!mine) return;
        given.delete(listener);
        event.removeListener(mine);
      },
      hasListener: (listener) => given.has(listener),
      hasListeners: () => given.size > 0,
    };
  };

  for (const api of [page.chrome, page.browser]) {
    const storage = api?.storage;
    const local = storage?.local;
    if (!storage || !local || done in local) continue;
    const own = <Name extends "get" | "set" | "remove" | "getBytesInUse">(name: Name): Method =>
      (local[name] as Method).bind(local);
    const [takeAll, drop] = [own("get"), own("remove")];
    /** A clear reads the keys, then removes them: what is asked meanwhile comes after, as in Chrome. */
    let clearing: Promise<unknown> | undefined;
    const inOrder =
      (call: Method): Method =>
      (...given) =>
        clearing ? clearing.then(() => call(...given)) : call(...given);
    const [get, set, remove] = [inOrder(takeAll), inOrder(own("set")), inOrder(drop)];
    const measure = local.getBytesInUse && inOrder(own("getBytesInUse"));
    const clear = (sync: boolean) => {
      const work = (clearing ?? Promise.resolve())
        .then(() => takeAll(null))
        .then((items) => drop(Object.keys(items as Items).filter((key) => synced(key) === sync)))
        .then(() => undefined);
      const mine = work
        .catch(() => undefined)
        .then(() => {
          if (clearing === mine) clearing = undefined;
        });
      clearing = mine;
      return work;
    };
    const all = async (sync: boolean) => picked(await get(null), sync);
    const real = async (sync: boolean) =>
      Object.keys(await all(sync)).map((key) => (sync ? prefix + key : key));
    /** What both areas do alike; `sync` says whose keys they are. */
    const area = (sync: boolean) => {
      const name = (keys: unknown) => (sync ? prefixed(keys) : keys);
      return {
        get: (keys?: unknown, back?: unknown) =>
          typeof keys === "function"
            ? ask(get, [null], keys, (items) => picked(items, sync))
            : ask(get, [name(keys ?? null)], back, (items) => picked(items, sync)),
        set: (items: unknown, back?: unknown) => ask(set, [name(items)], back),
        remove: (keys: unknown, back?: unknown) => ask(remove, [name(keys)], back),
        clear: (back?: unknown) => answered(clear(sync), back),
        getKeys: (back?: unknown) => answered(all(sync).then(Object.keys), back),
        ...(measure && {
          getBytesInUse: (keys?: unknown, back?: unknown) => {
            const answer = typeof keys === "function" ? keys : back;
            return keys === undefined || keys === null || typeof keys === "function"
              ? answered(
                  real(sync).then((each) => measure(each)),
                  answer,
                )
              : ask(measure, [name(keys)], answer);
          },
        }),
      };
    };
    const changes = (sync: boolean) => {
      const event = local.onChanged;
      return (
        event &&
        heard(event, ([changed]) => {
          const mine = picked(changed, sync);
          return Object.keys(mine).length > 0 ? [[mine]] : [];
        })
      );
    };
    const readOnly = (...args: ReadonlyArray<unknown>) =>
      answered(Promise.reject(new Error("This is a read-only store.")), args.at(-1));
    const never: Event = {
      addListener() {},
      removeListener() {},
      hasListener: () => false,
      hasListeners: () => false,
    };
    const give = (owner: object, name: PropertyKey, value: unknown) => {
      try {
        Object.defineProperty(owner, name, { value, configurable: true, enumerable: true });
      } catch {
        // Chromium's own stays.
      }
    };
    give(storage, "sync", {
      QUOTA_BYTES: 102_400,
      QUOTA_BYTES_PER_ITEM: 8192,
      MAX_ITEMS: 512,
      MAX_WRITE_OPERATIONS_PER_HOUR: 1800,
      MAX_WRITE_OPERATIONS_PER_MINUTE: 120,
      ...area(true),
      setAccessLevel: (_: unknown, back?: unknown) => answered(Promise.resolve(), back),
      onChanged: changes(true) ?? never,
    });
    give(storage, "managed", {
      get: (keys?: unknown, back?: unknown) =>
        answered(
          Promise.resolve(
            keys && typeof keys === "object" && !Array.isArray(keys) ? { ...keys } : {},
          ),
          typeof keys === "function" ? keys : back,
        ),
      getKeys: (back?: unknown) => answered(Promise.resolve([]), back),
      getBytesInUse: (...args: ReadonlyArray<unknown>) => answered(Promise.resolve(0), args.at(-1)),
      set: readOnly,
      remove: readOnly,
      clear: readOnly,
      setAccessLevel: (_: unknown, back?: unknown) => answered(Promise.resolve(), back),
      onChanged: never,
    });
    const onChanged = storage.onChanged;
    const localChanged = changes(false);
    for (const [name, value] of Object.entries(area(false))) give(local, name, value);
    if (localChanged) give(local, "onChanged", localChanged);
    if (onChanged)
      give(
        storage,
        "onChanged",
        heard(onChanged, ([changed, from]) => {
          if (from !== "local") return [[changed, from]];
          return [false, true].flatMap((sync) => {
            const mine = picked(changed, sync);
            return Object.keys(mine).length > 0 ? [[mine, sync ? "sync" : "local"]] : [];
          });
        }),
      );
    Object.defineProperty(local, done, { value: true });
  }
}
