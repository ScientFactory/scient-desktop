/// <reference lib="dom" />
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { environmentId, rpcClient, runPromise, test, WEB } from "./t3.ts";

// A shell keeps an environment's 25 newest settled threads; older ones are paged in.
const NEWER_SETTLED = 25;

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

const settle = Effect.fn("scenario.settle")(
  function* (origin: string, threadIds: ReadonlyArray<string>) {
    const client = yield* rpcClient(T3_HOME, origin);
    for (const threadId of threadIds) {
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.settle",
        commandId: CommandId.make(yield* uuid),
        threadId: ThreadId.make(threadId),
      });
    }
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Favorites lists a starred thread that newer settles pushed out of a fresh shell",
  WEB,
  async ({ t3, app, browser }) => {
    const alpha = await t3.project("Alpha");
    const beta = await t3.project("Beta");
    const gamma = await t3.project("Gamma");
    const ancient = await t3.thread({ project: gamma, title: "Ancient favorite", messages: ["a"] });
    const newer = [];
    for (let index = 1; index <= NEWER_SETTLED; index++) {
      newer.push(await t3.thread({ project: beta, title: `Newer ${index}`, messages: ["b"] }));
    }
    const recent = await t3.thread({ project: alpha, title: "Alpha recent", messages: ["c"] });
    const working = await t3.thread({ project: alpha, title: "Alpha working", messages: ["d"] });
    // Settled first, so the newer ones push it below the fresh shell's cut.
    await runPromise(
      settle(app.baseUrl ?? "", [
        ancient.threadId,
        ...newer.map((thread) => thread.threadId),
        recent.threadId,
      ]),
    );
    const localEnvironmentId = await runPromise(environmentId(app.baseUrl ?? ""));
    // Starred on this device; the first load takes a fresh snapshot that leaves the ancient one
    // out. The open thread is starred too, so Favorites does not widen to reveal it.
    const favorites = [working, ancient].map((thread) => ({
      environmentId: localEnvironmentId,
      threadId: thread.threadId,
    }));
    // Scient keeps client settings under its own key; `t3.open`'s settings use T3's.
    await browser.addInitScript(
      ([key, value]) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      },
      [
        SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey,
        JSON.stringify({ sidebarFavoriteThreads: favorites }),
      ] as const,
    );
    await t3.open(working);

    const row = (thread: { threadId: string }) =>
      browser.locator(`[data-sidebar-row$=":${thread.threadId}"]`);
    const settledToggle = browser.locator('[data-testid="sidebar-settled-shelf-toggle"]');
    const settledCount = async () => (await settledToggle.textContent())?.replace(/\D/g, "");
    const openPicker = async () => {
      await browser.locator('[role="combobox"][aria-label^="Projects"]').first().click();
      await browser.locator('input[placeholder="Search projects..."]').waitFor();
    };
    await row(working).waitFor();
    // Not loaded under All projects: the thread sits below the cut, past the Settled shelf's rows.
    await expect.poll(() => row(ancient).count()).toBe(0);

    // From All projects, the picker counts both starred threads before Favorites is chosen.
    await openPicker();
    const favoritesRow = browser.locator('[data-testid="project-scope-favorites"]');
    await expect
      .poll(async () => (await favoritesRow.textContent())?.replace(/\s+/g, ""))
      .toBe("Favorites2");
    await app.screenshot("picker-counts-older-settled-favorite");

    // Favorites alone: the starred thread lists in Settled, counted once.
    await browser
      .locator('[data-testid="project-scope-favorites"] span:has-text("Favorites")')
      .first()
      .click();
    await settledToggle.waitFor();
    if ((await settledToggle.getAttribute("aria-expanded")) !== "true") await settledToggle.click();
    await expect.poll(settledCount).toBe("1");
    await row(ancient).waitFor();
    await app.screenshot("favorites-only-older-settled");

    // Alpha and Favorites: Alpha's rows and the starred thread, not Beta's.
    await openPicker();
    await browser
      .locator('[role="option"]:has-text("Alpha") [data-testid="project-scope-toggle"]')
      .first()
      .click();
    await browser.locator('button:has-text("Done")').click();
    await expect.poll(settledCount).toBe("2");
    await row(ancient).waitFor();
    await row(recent).waitFor();
    expect(await row(newer[0]!).count()).toBe(0);
    await app.screenshot("alpha-and-favorites-older-settled");

    // Search finds it within the scope, and not the unrelated threads.
    const search = browser.locator('input[aria-label="Search threads"]');
    const results = (text: string) =>
      browser.locator(`#sidebar-thread-search-results li:has-text("${text}")`);
    await search.fill("Ancient");
    await results("Ancient favorite").first().waitFor();
    await app.screenshot("search-older-settled-favorite");
    await search.fill("Newer");
    // Settled once the server search answers: no Beta thread, loaded or read, joins the scope.
    await browser.locator('p[role="status"]:has-text("No threads found")').waitFor();
    expect(await results("Newer").count()).toBe(0);
    await search.fill("");

    // A fresh snapshot after reload leaves it out again; Favorites still reads it.
    await browser.evaluate(
      () =>
        new Promise<null>((resolve, reject) => {
          const open = indexedDB.open("t3code:connection-runtime");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("shell", "readwrite");
            tx.objectStore("shell").clear();
            tx.oncomplete = () => {
              open.result.close();
              resolve(null);
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    await browser.reload();
    await row(working).waitFor();
    await expect.poll(settledCount).toBe("2");
    await row(ancient).waitFor();
    await app.screenshot("after-reload-older-settled");
  },
);
