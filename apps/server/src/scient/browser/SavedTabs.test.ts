import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewNavStatus, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import * as SavedTabs from "./SavedTabs.ts";

const threadId = ThreadId.make("saved-tabs-thread");

/** One home folder and the servers that run on it, one after another. */
const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-saved-tabs-" });
  const config = ServerConfig.layerTest(process.cwd(), baseDir);
  const layer = PreviewManager.layer.pipe(
    Layer.provideMerge(SavedTabs.layer),
    Layer.provide(config),
    Layer.provide(NodeCrypto.layer),
  );
  const { stateDir } = yield* ServerConfig.ServerConfig.pipe(Effect.provide(config));
  return {
    file: path.join(stateDir, "server-browser", "open-tabs.json"),
    server: <A, E>(run: Effect.Effect<A, E, PreviewManager.PreviewManager>) =>
      Effect.gen(function* () {
        const saver = yield* SavedTabs.saveTabsOf(
          yield* PreviewManager.PreviewManager,
          () => false,
        );
        const result = yield* run;
        yield* saver.finish;
        return result;
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(layer))),
  };
});

const open = Effect.fn(function* (
  url: string,
  input: Partial<Parameters<PreviewManager.PreviewManager["Service"]["open"]>[0]> = {},
) {
  const manager = yield* PreviewManager.PreviewManager;
  return (yield* manager.open({ threadId, url, runtime: "server", ...input })).tabId;
});

const report = Effect.fn(function* (tabId: string, navStatus: PreviewNavStatus) {
  const manager = yield* PreviewManager.PreviewManager;
  yield* manager.reportStatus({
    threadId,
    tabId,
    navStatus,
    canGoBack: true,
    canGoForward: false,
    serverControlled: true,
  });
});

const listed = Effect.gen(function* () {
  const { sessions } = yield* (yield* PreviewManager.PreviewManager).list({ threadId });
  return sessions.map(({ tabId, navStatus, asleep }) => ({
    tabId,
    url: navStatus._tag === "Idle" ? null : navStatus.url,
    status: navStatus._tag,
    asleep: asleep ?? false,
  }));
});

it.layer(NodeServices.layer)("SavedTabs", (it) => {
  it.effect("brings back a conversation's open tabs, asleep, under the ids they had", () =>
    Effect.gen(function* () {
      const { server, file } = yield* makeHome;
      const url = (page: string) => `https://course.example/${page}`;
      const [read, broken] = yield* server(
        Effect.gen(function* () {
          const manager = yield* PreviewManager.PreviewManager;
          const read = yield* open(url("start"), { profileId: "profile-work" });
          yield* report(read, { _tag: "Success", url: url("lesson-1"), title: "Lesson 1" });
          const broken = yield* open(url("api/assets/images/broken.png"));
          yield* report(broken, {
            _tag: "LoadFailed",
            url: url("api/assets/images/broken.png"),
            title: "",
            code: -105,
            description: "ERR_NAME_NOT_RESOLVED",
          });
          const closed = yield* open(url("closed"));
          yield* manager.close({ threadId, tabId: closed });
          // Each of these ends with the server.
          yield* open(url("private"), { profileId: "incognito" });
          yield* open(url("agent-only"), { automationOwner: "agent-a", reveal: false });
          yield* open(url("sign-in-window"), { openerTabId: read });
          yield* open(
            `http://127.0.0.1:3773/api/assets/${"a".repeat(40)}.${"b".repeat(43)}/a.html`,
          );
          // Cut short when it was reported, it would open another page.
          yield* open(url("report?").padEnd(2048, "x"));
          yield* manager.open({ threadId, runtime: "server" });
          return [read, broken] as const;
        }),
      );
      const [kept, retried] = yield* server(listed);
      expect(kept).toEqual({
        tabId: read,
        url: url("lesson-1"),
        status: "Success",
        asleep: true,
      });
      // It is tried again rather than shown as failed.
      expect(retried).toEqual({
        tabId: broken,
        url: url("api/assets/images/broken.png"),
        status: "Success",
        asleep: true,
      });
      expect(yield* server(listed)).toHaveLength(2);
      // Addresses can hold secrets, so only their owner reads the file.
      expect((yield* (yield* FileSystem.FileSystem).stat(file)).mode & 0o777).toBe(0o600);

      // It wakes with its page, and one closed since stays closed.
      yield* server(
        Effect.gen(function* () {
          const manager = yield* PreviewManager.PreviewManager;
          yield* manager.close({ threadId, tabId: broken });
          yield* report(read, { _tag: "Success", url: url("lesson-2"), title: "Lesson 2" });
          expect(yield* listed).toEqual([
            { tabId: read, url: url("lesson-2"), status: "Success", asleep: false },
          ]);
        }),
      );
      expect(yield* server(listed)).toEqual([
        { tabId: read, url: url("lesson-2"), status: "Success", asleep: true },
      ]);
    }),
  );

  it.effect(
    "saves while the server runs, even as a page renames itself, and not once it stops",
    () =>
      Effect.gen(function* () {
        const saves = yield* Queue.unbounded<ReadonlyArray<PreviewSessionSnapshot>>();
        const recorded = Layer.succeed(SavedTabs.SavedTabs, {
          load: Effect.succeed([]),
          save: (sessions) => Queue.offer(saves, [...sessions]).pipe(Effect.asVoid),
        });
        yield* Effect.gen(function* () {
          const manager = yield* PreviewManager.PreviewManager;
          const left = new Set<string>();
          const saver = yield* SavedTabs.saveTabsOf(manager, ({ tabId }) => left.has(tabId));
          const tabId = yield* open("https://course.example/");
          left.add(yield* open("https://signin.example/"));
          for (let half = 0; half < 6; half++) {
            yield* report(tabId, {
              _tag: "Success",
              url: "https://course.example/",
              title: `(${half}) Course`,
            });
            yield* TestClock.adjust("500 millis");
          }
          // regression: a crash runs no stop, and a wait restarted by each change never ended.
          const kept = [expect.objectContaining({ tabId })];
          expect(yield* Queue.take(saves)).toEqual(kept);
          yield* TestClock.adjust("10 seconds");
          yield* Queue.takeAll(saves);
          // The stop saves first, then ends the pages, which closes their tabs.
          yield* saver.finish;
          yield* manager.close({ threadId, tabId });
          yield* TestClock.adjust("10 seconds");
          yield* saver.finish;
          expect(yield* Queue.takeAll(saves)).toEqual([kept]);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            PreviewManager.layer.pipe(
              Layer.provideMerge(recorded),
              Layer.provide(NodeCrypto.layer),
            ),
          ),
        );
      }),
  );

  it.effect("starts without tabs when their file can't be read, and saves again", () =>
    Effect.gen(function* () {
      const { server, file } = yield* makeHome;
      const fs = yield* FileSystem.FileSystem;
      yield* server(open("https://course.example/"));
      yield* fs.writeFileString(file, "not json");
      const tabId = yield* server(
        Effect.gen(function* () {
          expect(yield* listed).toEqual([]);
          return yield* open("https://course.example/again");
        }),
      );
      // One damaged entry, or one a newer Scient wrote, costs only itself.
      const contents = JSON.parse(yield* fs.readFileString(file)) as { tabs: unknown[] };
      contents.tabs.unshift({ tabId: 7 });
      yield* fs.writeFileString(file, JSON.stringify(contents));
      expect(yield* server(listed)).toMatchObject([{ tabId }]);
    }),
  );

  it.effect("gives a new desktop tab no id that a restored one has", () =>
    Effect.gen(function* () {
      const { server, file } = yield* makeHome;
      const fs = yield* FileSystem.FileSystem;
      const first = yield* server(open("https://course.example/", { runtime: "desktop" }));
      // A new process counts from one again; here the saved ids are the next ones instead.
      const next = Number.parseInt(first.slice("tab_".length), 36) + 1;
      const saved = JSON.parse(yield* fs.readFileString(file)) as { tabs: { tabId: string }[] };
      const [tab] = saved.tabs;
      saved.tabs = [0, 1].map((offset) => ({
        ...tab!,
        tabId: `tab_${(next + offset).toString(36)}`,
      }));
      yield* fs.writeFileString(file, JSON.stringify(saved));
      const opened = yield* server(open("https://other.example/", { runtime: "desktop" }));
      expect(saved.tabs.map(({ tabId }) => tabId)).not.toContain(opened);
      expect(yield* server(listed)).toHaveLength(3);
    }),
  );
});
