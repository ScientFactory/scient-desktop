// @effect-diagnostics nodeBuiltinImport:off -- The store's own file on disk, as a restart reads it.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  PersistentBindingStore,
  type PersistentBrowserBinding,
  persistentKeyOf,
} from "./PersistentBrowserBinding.ts";

let directory: string;
let filePath: string;
beforeEach(async () => {
  directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-binding-"));
  filePath = NodePath.join(directory, "server-browser", "persistent-bindings.json");
});
afterEach(async () => {
  await NodeFSP.chmod(directory, 0o700).catch(() => undefined);
  await NodeFSP.rm(directory, { recursive: true, force: true });
});

const binding = (profileId: string, storeId = `store-${profileId}`): PersistentBrowserBinding => ({
  engine: "server",
  profileId,
  generation: 0,
  storeId,
});

const reasonOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: { detail?: { reason?: string } }) => error.detail?.reason,
  );

describe("PersistentBindingStore", () => {
  it("binds a key once, and a later server run gets that binding back without choosing again", async () => {
    const first = new PersistentBindingStore(filePath);
    const created = await first.bind("papers:env-a:work", async () => binding("work"));
    expect(created).toEqual(binding("work"));
    // regression guard: a restart (new store on the same file) must not re-run the choice.
    const restarted = new PersistentBindingStore(filePath);
    const create = vi.fn(async () => binding("work", "a-newer-store"));
    expect(await restarted.bind("papers:env-a:work", create)).toEqual(binding("work"));
    expect(create).not.toHaveBeenCalled();
    // The file names no task: keys are kept hashed.
    expect(await NodeFSP.readFile(filePath, "utf8")).not.toContain("papers:env-a:work");
    expect(NodeFS.statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it("binds a key's racing first uses to one store", async () => {
    const store = new PersistentBindingStore(filePath);
    let made = 0;
    const create = async () => binding("work", `store-${++made}`);
    const results = await Promise.all([store.bind("k", create), store.bind("k", create)]);
    expect(results[0]).toEqual(results[1]);
    expect(made).toBe(1);
  });

  it("opens nothing for a first use it could not record", async () => {
    await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
    await NodeFSP.chmod(NodePath.dirname(filePath), 0o500);
    const store = new PersistentBindingStore(filePath);
    expect(await reasonOf(store.bind("k", async () => binding("work")))).toBe("unsaved");
    // Nothing was kept in memory either: the next use chooses (and records) again.
    await NodeFSP.chmod(NodePath.dirname(filePath), 0o700);
    const create = vi.fn(async () => binding("work"));
    await store.bind("k", create);
    expect(create).toHaveBeenCalledOnce();
  });

  it("keeps a bounded number of keys and forgets those unused for its retention", async () => {
    let now = 1_000_000;
    const day = 24 * 60 * 60 * 1000;
    const store = new PersistentBindingStore(filePath, {
      maxEntries: 2,
      maxAgeMs: 10 * day,
      now: () => now,
    });
    await store.bind("a", async () => binding("a"));
    now += 1;
    await store.bind("b", async () => binding("b"));
    now += 1;
    await store.bind("c", async () => binding("c"));
    const restarted = () =>
      new PersistentBindingStore(filePath, { maxEntries: 2, maxAgeMs: 10 * day, now: () => now });
    // The least recently used key went first.
    const again = vi.fn(async () => binding("a", "fresh"));
    expect(await restarted().bind("a", again)).toEqual(binding("a", "fresh"));
    expect(again).toHaveBeenCalledOnce();
    now += 11 * day;
    const expired = vi.fn(async () => binding("c", "fresh"));
    expect(await restarted().bind("c", expired)).toEqual(binding("c", "fresh"));
    expect(expired).toHaveBeenCalledOnce();
  });

  it("only retires schedules of the profile the person cleared, including after restart", async () => {
    const origin = new PersistentBindingStore(filePath);
    await origin.bind("task:work", async () => binding("work"));
    await origin.bind("task:home", async () => binding("home"));
    await origin.bind("paper:work", async () => binding("work"));
    await origin.resetSchedules("work");
    const next = new PersistentBindingStore(filePath);
    const fresh = vi.fn(async () => binding("work", "replacement"));
    expect(await next.bind("task:work", fresh)).toEqual(binding("work", "replacement"));
    expect(await next.bind("task:home", fresh)).toEqual(binding("home"));
    expect(await next.bind("paper:work", fresh)).toEqual(binding("work"));
    expect(fresh).toHaveBeenCalledOnce();
  });

  it("keeps a schedule bound across a long gap and heavy one-off use", async () => {
    let now = 1;
    const options = { maxEntries: 1, maxAgeMs: 10, now: () => now };
    const store = new PersistentBindingStore(filePath, options);
    await store.bind("task:weekly", async () => binding("work"));
    now = 100;
    await store.bind("a", async () => binding("a"));
    await store.bind("b", async () => binding("b"));
    const restarted = new PersistentBindingStore(filePath, options);
    const create = vi.fn(async () => binding("wrong"));
    expect(await restarted.bind("task:weekly", create)).toEqual(binding("work"));
    expect(await restarted.bind("b", create)).toEqual(binding("b"));
    expect(create).not.toHaveBeenCalled();
  });

  it("leaves unreadable bindings in place and refuses to select another store", async () => {
    await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
    await NodeFSP.writeFile(filePath, "{ not json");
    const onUnreadable = vi.fn();
    const store = new PersistentBindingStore(filePath, { onUnreadable });
    const create = vi.fn(async () => binding("work"));
    await expect(store.bind("k", create)).rejects.toMatchObject({ detail: { reason: "notReady" } });
    expect(onUnreadable).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(filePath, "utf8")).toBe("{ not json");
    await expect(new PersistentBindingStore(filePath).bind("k", create)).rejects.toMatchObject({
      detail: { reason: "notReady" },
    });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("persistentKeyOf", () => {
  it("reads only a string key, and refuses a malformed one instead of ignoring it", () => {
    expect(persistentKeyOf({ url: "https://example.test" })).toBeUndefined();
    expect(persistentKeyOf({ scientPersistentKey: "task" })).toBe("task");
    expect(() => persistentKeyOf({ scientPersistentKey: 7 })).toThrow(/does not accept/);
    expect(() => persistentKeyOf({ scientPersistentKey: "" })).toThrow(/does not accept/);
  });
});
