// oxlint-disable effecttsgo/node-builtin-import -- Real profile folders on disk, as Chromium uses them.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { chromium, type BrowserContext, type BrowserType } from "playwright-core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ServerBrowserContexts } from "./ServerBrowserContexts.ts";

// Real folders on disk, a stand-in for Chromium: the stamp and the folder are what is tested.
const launchPersistent = vi.fn<BrowserType["launchPersistentContext"]>();
vi.spyOn(chromium, "launchPersistentContext").mockImplementation(launchPersistent);

const makeContext = () => {
  const events = new NodeEvents.EventEmitter();
  let closed = false;
  return {
    on: vi.fn((event: string, listener: () => void) => events.on(event, listener)),
    addInitScript: vi.fn(async () => {}),
    pages: vi.fn(() => []),
    close: vi.fn(async () => {
      if (!closed) {
        closed = true;
        events.emit("close");
      }
    }),
  } as unknown as BrowserContext;
};

let profilesDir: string;
const pools: ServerBrowserContexts[] = [];
const pool = (generations: ReadonlyMap<string, number> | null = new Map()) => {
  const made = new ServerBrowserContexts({
    profilesDir,
    executable: async () => "/test/chromium",
    env: {},
    chrome: { version: "157.0.8103.78", platform: "linux" },
  });
  if (generations) made.setGenerations(generations);
  pools.push(made);
  return made;
};
const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: { detail?: { reason?: string } }) => error.detail?.reason ?? String(error),
  );

beforeEach(async () => {
  profilesDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-profiles-"));
  launchPersistent.mockReset();
  launchPersistent.mockImplementation(async () => makeContext());
});
afterEach(async () => {
  for (const made of pools.splice(0)) await made.close();
  await NodeFSP.rm(profilesDir, { recursive: true, force: true });
});

it("binds a profile's current folder, and a restarted server opens that same folder", async () => {
  const first = pool();
  const binding = await first.bindingFor("work");
  expect(binding).toMatchObject({ engine: "server", profileId: "work", generation: 0 });
  expect(await first.bindingFor("work")).toEqual(binding);
  await first.boundContext(binding);
  expect(launchPersistent.mock.calls[0]?.[0]).toBe(NodePath.join(profilesDir, "work"));
  await first.close();
  // A new server process: same folder, same stamp, so the same binding still holds.
  const restarted = pool();
  await restarted.boundContext(binding);
  expect(launchPersistent.mock.calls[1]?.[0]).toBe(NodePath.join(profilesDir, "work"));
  expect(await restarted.bindingFor("work")).toEqual(binding);
});

it("refuses a binding once its data is replaced, whichever way, before and after a restart", async () => {
  const contexts = pool();
  const binding = await contexts.bindingFor("work");
  // Accounts' Clear: a new generation, a new folder.
  contexts.setGenerations(new Map([["work", 1]]));
  expect(await reasonOf(contexts.boundContext(binding))).toBe("cleared");
  expect(launchPersistent).not.toHaveBeenCalled();
  const next = await contexts.bindingFor("work");
  expect(next).toMatchObject({ generation: 1 });
  expect(next.storeId).not.toBe(binding.storeId);
  // T3's Clear deletes the folder in place: the generation stays, the stamp goes with the data.
  await contexts.clearProfile("work");
  expect(await reasonOf(contexts.checkBinding(next))).toBe("cleared");
  const restarted = pool(new Map([["work", 1]]));
  // regression guard: an emptied folder must not pass as the signed-in store after a restart.
  expect(await reasonOf(restarted.boundContext(next))).toBe("cleared");
  expect(await reasonOf(restarted.boundContext(binding))).toBe("cleared");
});

it("refuses a binding whose data is cleared while its context opens", async () => {
  const contexts = pool();
  const binding = await contexts.bindingFor("work");
  const launched = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  launchPersistent.mockImplementationOnce(async () => {
    launched.resolve();
    await release.promise;
    return makeContext();
  });
  const opening = reasonOf(contexts.boundContext(binding));
  await launched.promise;
  contexts.setGenerations(new Map([["work", 1]]));
  release.resolve();
  expect(await opening).toBe("cleared");
});

it("binds nothing it can't keep: before generations load, a private profile, a fenced one", async () => {
  expect(await reasonOf(pool(null).bindingFor("work"))).toBe("notReady");
  const contexts = pool();
  expect(await reasonOf(contexts.bindingFor(INCOGNITO_BROWSER_PROFILE_ID))).toBe("unsupported");
  const binding = await contexts.bindingFor("work");
  contexts.quarantineProfile("work");
  expect(await reasonOf(contexts.boundContext(binding))).toBe("quarantined");
  // A profile id that encodes like another profile's generation still gets its own folder.
  const other = await contexts.bindingFor("work~g1");
  expect(other.storeId).not.toBe(binding.storeId);
});
