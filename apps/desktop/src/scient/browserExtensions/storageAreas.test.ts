import * as NodeVM from "node:vm";

import { expect, it } from "vite-plus/test";

import { separateStorageAreas, SYNC_PREFIX } from "./storageAreas.ts";

type Items = Record<string, unknown>;

/** Electron's `chrome.storage`, with `sync` and `managed` the local area as the library leaves them. */
function electronStorage() {
  const kept = new Map<string, unknown>();
  const event = () => {
    const all = new Set<(...args: unknown[]) => void>();
    return {
      addListener: (each: (...args: unknown[]) => void) => void all.add(each),
      removeListener: (each: (...args: unknown[]) => void) => void all.delete(each),
      hasListener: (each: (...args: unknown[]) => void) => all.has(each),
      send: (...args: unknown[]) => all.forEach((each) => each(...args)),
    };
  };
  const [onChanged, onLocalChanged] = [event(), event()];
  const changed = (items: Items) => {
    onChanged.send(items, "local");
    onLocalChanged.send(items);
  };
  const byEither =
    (work: (given: unknown) => unknown) => (given: unknown, done?: (answer: unknown) => void) => {
      const answer = work(given);
      return done ? done(answer) : Promise.resolve(answer);
    };
  const local = {
    get: byEither((keys) => {
      if (keys === null) return Object.fromEntries(kept);
      const defaults: Items = typeof keys === "object" && !Array.isArray(keys) ? { ...keys } : {};
      for (const key of typeof keys === "string" ? [keys] : Object.values(keys as string[]))
        if (Array.isArray(keys) || typeof keys === "string")
          if (kept.has(key)) defaults[key] = kept.get(key);
      for (const key of Object.keys(defaults)) if (kept.has(key)) defaults[key] = kept.get(key);
      return defaults;
    }),
    set: byEither((items) => {
      for (const [key, value] of Object.entries(items as Items)) kept.set(key, value);
      changed(
        Object.fromEntries(
          Object.entries(items as Items).map(([key, newValue]) => [key, { newValue }]),
        ),
      );
    }),
    remove: byEither((keys) => {
      for (const key of [keys].flat() as string[]) kept.delete(key);
    }),
    clear: byEither(() => kept.clear()),
    onChanged: onLocalChanged,
  };
  return { local, sync: local, managed: local, onChanged };
}

/** Runs from its source, as pages and workers do. */
function separated() {
  const chrome = { storage: electronStorage() };
  const page = NodeVM.createContext({ chrome, browser: chrome });
  const source = `(${separateStorageAreas.toString()})(${JSON.stringify(SYNC_PREFIX)})`;
  // Twice: an extension's page gets it from the preload and from its page script.
  NodeVM.runInContext(source, page);
  NodeVM.runInContext(source, page);
  return chrome.storage;
}

it("keeps what an extension moves from its synced settings to its local ones", async () => {
  const { local, sync } = separated();
  await sync.set({ library: "old", theme: "dark" });
  // LibKey Nomad's own order: written to one, then deleted from the other.
  await local.set({ library: "Harvard" });
  await sync.remove("library");
  expect(await local.get(null)).toEqual({ library: "Harvard" });
  expect(await sync.get(null)).toEqual({ theme: "dark" });
  expect(await sync.get({ theme: "light", size: 2 })).toEqual({ theme: "dark", size: 2 });
  expect(await sync.get(["theme", "library"])).toEqual({ theme: "dark" });
  const byCallback = await new Promise((resolve) => void sync.get("theme", resolve));
  expect(byCallback).toEqual({ theme: "dark" });

  await local.clear(undefined);
  expect(await local.get(null)).toEqual({});
  expect(await sync.get(null)).toEqual({ theme: "dark" });
  // Not waited for: a write after a clear stays whole.
  await local.set({ a: 1 });
  await Promise.all([local.clear(undefined), local.set({ a: 2, b: 2 })]);
  expect(await local.get(null)).toEqual({ a: 2, b: 2 });
  await local.clear(undefined);
  await local.set({ kept: 1 });
  await sync.clear(undefined);
  expect(await sync.get(null)).toEqual({});
  expect(await local.get(null)).toEqual({ kept: 1 });
});

it("tells of a change in the area it was made in, and has nothing managed", async () => {
  const { local, sync, managed, onChanged } = separated();
  const heard: unknown[] = [];
  const all = (changes: unknown, area: unknown) => heard.push([area, changes]);
  const synced = (changes: unknown) => heard.push(["only sync", changes]);
  onChanged.addListener(all as never);
  sync.onChanged.addListener(synced as never);
  await local.set({ a: 1 });
  await sync.set({ b: 2 });
  expect(heard).toEqual([
    ["local", { a: { newValue: 1 } }],
    ["sync", { b: { newValue: 2 } }],
    ["only sync", { b: { newValue: 2 } }],
  ]);
  onChanged.removeListener(all as never);
  sync.onChanged.removeListener(synced as never);
  await sync.set({ b: 3 });
  expect(heard).toHaveLength(3);

  expect(await managed.get(null)).toEqual({});
  expect(await managed.get({ a: "default" })).toEqual({ a: "default" });
  await expect(managed.set({ a: 1 })).rejects.toThrow("read-only");
});
