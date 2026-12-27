// oxlint-disable effecttsgo/node-builtin-import -- Tests damage and hide the files Scient saves.
/**
 * What an installed plugin owns, and what the person chose for it, over every way a plugin changes.
 * `PluginInstallation.sequences.test.ts` looks for ways nobody thought of; each one found gets its
 * own test here.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ConnectorSummary, ExtensionsError } from "@t3tools/contracts/scient/extensions";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as ServerConfig from "../../../config.ts";
import { CONNECTOR_STATE_FILE } from "../connectors/ConnectorStateStore.ts";
import { withFailingWrites } from "../FailingWrites.testkit.ts";
import {
  asEarlierReleaseSavedIt,
  base,
  CODEX,
  deleteTemporaryFolders,
  delivered,
  diagnostics,
  editState,
  install,
  lab,
  live,
  makeServer,
  named,
  PLUGINS_FILE,
  PROJECT,
  readState,
  registry,
  removeByHand,
  replaceWith,
  runtime,
  type Servers,
  setSkill,
  SKILLS_FILE,
  skillChoices,
  startService,
  stopService,
  storedKeys,
  turn,
  uninstall,
  update,
  whileSaving,
  writePackage,
} from "./PluginInstallation.testkit.ts";

beforeAll(startService);
afterAll(stopService);
afterEach(deleteTemporaryFolders);

const KEY = { name: "x-key", value: "synthetic-key", secret: true };
const MODE = { name: "x-mode", value: "read", secret: false };

/** Every connector of a plugin is noted by exactly one installed plugin, once. */
const expectOneOwnerEach = Effect.gen(function* () {
  const { plugins } = yield* readState(PLUGINS_FILE);
  const owned = plugins.flatMap((plugin: any) =>
    plugin.connectors.map((entry: any) => entry.connectorId),
  );
  expect(new Set(owned).size).toBe(owned.length);
  for (const { connectorId } of yield* live) expect(owned).toContain(connectorId);
});

/** Installs, and says whether it asked first because of the plugin that has the name. */
const asksToReplace = (path: string) =>
  install(path).pipe(
    Effect.as(false),
    Effect.catchIf(
      (error) => error.sameNamePlugin !== undefined,
      () => Effect.succeed(true),
    ),
  );
const installedVersion = Effect.map(
  registry((service) => service.list()),
  ({ plugins }) => plugins.find(({ pluginId }) => pluginId === "lab")?.version,
);

/** Hides a state file behind something unreadable for one start of the server. */
const whileUnreadable = <A, E, R>(baseDir: string, file: string, use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const path = NodePath.join(baseDir, "userdata", file);
    const text = yield* Effect.promise(() => NodeFSP.readFile(path, "utf8"));
    yield* Effect.promise(() => NodeFSP.writeFile(path, "{ unreadable"));
    const result = yield* use;
    expect(yield* Effect.promise(() => NodeFSP.readFile(path, "utf8"))).toBe("{ unreadable");
    yield* Effect.promise(() => NodeFSP.writeFile(path, text));
    return result;
  });

describe("an installed plugin's connectors", () => {
  it.live("belong to their own installation, whatever clean-up could not remove", () =>
    Effect.gen(function* () {
      const { run } = yield* makeServer;
      const first = yield* writePackage({ author: "One", version: "1.0.0", servers: { a: "/a" } });
      const second = yield* writePackage({ author: "Two", version: "1.0.0" });
      const later = yield* writePackage({ author: "Two", version: "2.0.0", servers: { a: "/a" } });
      const old = yield* run(
        Effect.gen(function* () {
          yield* install(first);
          const { connectorId } = (yield* named("a"))!;
          yield* update({ connectorId, headers: [KEY] });
          yield* withFailingWrites(CONNECTOR_STATE_FILE, replaceWith(second));
          // The new plugin's server waits for the address the old one still has.
          yield* withFailingWrites(CONNECTOR_STATE_FILE, install(later));
          expect(yield* delivered()).toEqual([]);
          return connectorId;
        }),
      );
      // What was left goes once it can.
      yield* run(
        Effect.gen(function* () {
          expect(yield* live).toMatchObject([{ displayName: "a", url: `${base}/a` }]);
          const [own] = yield* live;
          expect(own!.connectorId).not.toBe(old);
          expect(own!.headers).toBeUndefined();
          expect(yield* storedKeys).toEqual([]);
          expect(yield* delivered()).toEqual(["a"]);
          expect(yield* diagnostics).toEqual([]);
          yield* expectOneOwnerEach;
        }),
      );
    }),
  );

  it.live("are matched one to one, live ones first, when addresses were exchanged", () =>
    Effect.gen(function* () {
      const { run } = yield* makeServer;
      const both = yield* lab("1.0.0", { a: "/a", b: "/b" });
      const onlyB = yield* lab("2.0.0", { b: "/b" });
      const again = yield* lab("3.0.0", { a: "/a", b: "/b" });
      yield* run(
        Effect.gen(function* () {
          yield* install(both);
          const [a, b] = [(yield* named("a"))!, (yield* named("b"))!];
          yield* removeByHand(b.connectorId);
          yield* update({ connectorId: a.connectorId, url: `${base}/b` });
          // One that could not be saved leaves it all as it was.
          const before = yield* live;
          for (const path of [both, onlyB])
            yield* Effect.flip(withFailingWrites(PLUGINS_FILE, install(path)));
          expect(yield* live).toEqual(before);
          yield* install(both);
          yield* expectOneOwnerEach;
          yield* install(onlyB);
          yield* expectOneOwnerEach;
          expect(yield* live).toMatchObject([{ url: `${base}/b`, enabled: true }]);
          yield* install(again);
          yield* expectOneOwnerEach;
          expect((yield* live).map(({ url }) => url).toSorted()).toEqual([
            `${base}/a`,
            `${base}/b`,
          ]);
          const { plugins } = yield* registry((service) => service.list());
          expect(plugins.find(({ pluginId }) => pluginId === "lab")?.agentPlugin?.notes).toEqual(
            [],
          );
        }),
      );
    }),
  );

  // Found in review: the second connector was deleted at start, with its key and limits.
  it.live("are all kept when an earlier version noted one for two servers", () =>
    Effect.gen(function* () {
      const { run } = yield* makeServer;
      const path = yield* lab("1.0.0", { a: "/a", b: "/b" });
      const limited = {
        availability: { type: "projects", projectIds: [PROJECT] },
        agents: [CODEX],
      } as const;
      const [a, b] = yield* run(
        Effect.gen(function* () {
          yield* install(path);
          const ids = [(yield* named("a"))!.connectorId, (yield* named("b"))!.connectorId] as const;
          yield* update({ connectorId: ids[1], ...limited });
          yield* update({ connectorId: ids[1], headers: [KEY, MODE] });
          return ids;
        }),
      );
      yield* run(
        Effect.andThen(
          asEarlierReleaseSavedIt,
          editState(PLUGINS_FILE, ({ plugins: [plugin] }) => {
            plugin.connectors[1].connectorId = a;
          }),
        ),
      );
      for (const start of ["first", "second"])
        yield* run(
          Effect.gen(function* () {
            // Whose it is isn't certain, so it is off and no agent gets it; nothing of it is gone.
            expect(yield* named("b")).toMatchObject({ connectorId: b, enabled: false, ...limited });
            expect((yield* named("b"))!.headers).toHaveLength(2);
            expect({ start, delivered: yield* delivered() }).toEqual({ start, delivered: ["a"] });
            expect(yield* diagnostics).toEqual([expect.stringContaining("is kept but not used")]);
          }),
        );
      // Removing the plugin and adding it again settles it, without the key.
      yield* run(
        Effect.gen(function* () {
          yield* uninstall;
          yield* install(path);
          expect(yield* named("b")).toMatchObject({ enabled: true, ...limited });
          expect((yield* named("b"))!.headers).toMatchObject([{ name: "x-mode" }]);
          expect(yield* storedKeys).toHaveLength(1);
          expect(yield* delivered()).toEqual(["a", "b"]);
          expect(yield* diagnostics).toEqual([]);
          yield* expectOneOwnerEach;
        }),
      );
    }),
  );

  it.live("leave no key behind after an uninstall, those the person removed included", () =>
    Effect.gen(function* () {
      const { faults, run } = yield* makeServer;
      yield* run(
        Effect.gen(function* () {
          yield* install(yield* lab("1.0.0", { a: "/a", b: "/b", tools: ["./server.mjs"] }));
          for (const { connectorId, displayName } of yield* live) {
            if (displayName !== "tools") yield* update({ connectorId, headers: [KEY] });
            if (displayName !== "b") yield* removeByHand(connectorId);
          }
          let refused = 0;
          faults.secrets = (call) => call === "delete" && (refused += 1) > 0;
          yield* uninstall;
          expect(refused).toBeGreaterThan(0);
          expect(yield* storedKeys).toHaveLength(2);
          expect(yield* diagnostics).toHaveLength(1);
        }),
      );
      faults.secrets = undefined;
      yield* run(
        Effect.gen(function* () {
          expect(yield* live).toEqual([]);
          expect(yield* storedKeys).toEqual([]);
          expect(yield* diagnostics).toEqual([]);
        }),
      );
    }),
  );

  // Found in review: the old, signed-in address was still used.
  it.live("are used only where the installed version has them, or the person put them", () =>
    Effect.gen(function* () {
      const v1 = yield* lab("1.0.0", { a: "/one", mine: "/mine" });
      const v2 = yield* lab("2.0.0", { a: "/two", mine: "/theirs" });
      const { run } = yield* makeServer;
      yield* run(
        Effect.gen(function* () {
          yield* install(v1);
          yield* update({ connectorId: (yield* named("a"))!.connectorId, headers: [KEY] });
          yield* update({
            connectorId: (yield* named("mine"))!.connectorId,
            url: `${base}/elsewhere`,
          });
          yield* withFailingWrites(CONNECTOR_STATE_FILE, install(v2));
          expect(yield* named("a")).toMatchObject({ url: `${base}/one` });
          expect(yield* delivered()).toEqual(["mine"]);
        }),
      );
      yield* run(
        Effect.gen(function* () {
          expect(yield* named("a")).toMatchObject({ url: `${base}/two` });
          expect(yield* named("mine")).toMatchObject({ url: `${base}/elsewhere` });
          expect(yield* delivered()).toEqual(["a", "mine"]);
          // The person's own connector is at the next address, so this one can't go there.
          yield* runtime((service) =>
            service.add({
              target: { type: "url", url: `${base}/three` },
              displayName: "Own",
              projectId: PROJECT,
            }),
          );
          yield* install(yield* lab("3.0.0", { a: "/three" }));
          expect(yield* delivered()).toEqual([]);
        }),
      );
      yield* run(Effect.map(delivered(), (names) => expect(names).toEqual([])));
    }),
  );
});

describe("what the person chose for a plugin's connectors", () => {
  const availability = { type: "projects", projectIds: [PROJECT] } as const;
  const limited = { availability, agents: [CODEX] };
  const at = (part: string): Servers => ({
    plain: `/${part}/plain`,
    off: `/${part}/off`,
    limited: `/${part}/limited`,
    removed: `/${part}/removed`,
  });
  const choose = Effect.gen(function* () {
    const id = (name: string) => Effect.map(named(name), (found) => found!.connectorId);
    yield* update({
      connectorId: yield* id("plain"),
      projectChoice: { projectId: PROJECT, chosen: true },
    });
    yield* update({ connectorId: yield* id("off"), enabled: false });
    yield* update({ connectorId: yield* id("limited"), ...limited });
    yield* update({ connectorId: yield* id("limited"), headers: [MODE] });
    yield* update({ connectorId: yield* id("removed"), enabled: false });
    yield* removeByHand(yield* id("removed"));
  });
  const settings = Effect.map(live, (connectors) =>
    Object.fromEntries(
      connectors.map(
        ({ displayName, enabled, availability, agents, chosenIn, headers }: ConnectorSummary) => [
          displayName,
          { enabled, availability, agents, chosenIn, headers: headers?.map(({ name }) => name) },
        ],
      ),
    ),
  );
  const everywhere = {
    availability: { type: "all-projects" },
    agents: undefined,
    chosenIn: undefined,
    headers: undefined,
  };
  const chosen = {
    plain: { enabled: true, ...everywhere, chosenIn: [PROJECT] },
    off: { enabled: false, ...everywhere },
    limited: { enabled: true, ...everywhere, ...limited, headers: ["x-mode"] },
  };
  type Server = Effect.Success<typeof makeServer>;

  it.live("is the same after every way the plugin changes", () =>
    Effect.gen(function* () {
      const v1 = yield* lab("1.0.0", at("one"));
      const moved = yield* lab("2.0.0", at("two"));
      const later = yield* lab("2.1.0", at("two"));
      const without = yield* lab("3.0.0", { plain: "/one/plain" });
      const programs = yield* lab("4.0.0", {
        plain: ["plain.mjs"],
        off: ["off.mjs"],
        limited: ["limited.mjs"],
        removed: ["removed.mjs"],
      });
      const failing = (path: string) => withFailingWrites(PLUGINS_FILE, Effect.exit(install(path)));
      const damage = Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const { plugins } = yield* readState(PLUGINS_FILE);
        yield* Effect.promise(() =>
          NodeFSP.appendFile(
            NodePath.join(stateDir, "scient-plugins", plugins[0].directory, "plugin.json"),
            " ",
          ),
        );
      });
      const routes: Record<string, (server: Server) => Effect.Effect<unknown, ExtensionsError>> = {
        "off and on": ({ run }) => run(Effect.andThen(turn(false), turn(true))),
        "off, a restart, on": ({ run }) => Effect.andThen(run(turn(false)), run(turn(true))),
        "another address": ({ run }) => run(install(moved)),
        "another address while off": ({ run }) =>
          run(turn(false).pipe(Effect.andThen(install(moved)), Effect.andThen(turn(true)))),
        "another address, after it could not be saved": ({ run }) =>
          run(Effect.andThen(failing(moved), install(moved))),
        "another address the connectors could not follow at first": ({ run }) =>
          Effect.andThen(
            run(withFailingWrites(CONNECTOR_STATE_FILE, install(moved))),
            run(Effect.andThen(turn(false), turn(true))),
          ),
        "programs instead of addresses, and back": ({ run }) =>
          run(Effect.andThen(install(programs), install(moved))),
        "a version without them, then one with them": ({ run }) =>
          Effect.andThen(run(install(without)), run(install(moved))),
        "a version whose connectors could not be added, then again": ({ run }) =>
          run(
            install(without).pipe(
              Effect.andThen(withFailingWrites(CONNECTOR_STATE_FILE, install(moved))),
              Effect.andThen(install(later)),
            ),
          ),
        "a damaged copy, turned off and on, then repaired": ({ run }) =>
          Effect.gen(function* () {
            yield* run(damage);
            yield* run(Effect.andThen(turn(false), turn(true)));
            yield* run(install(v1));
          }),
        "removed and added again": ({ run }) => Effect.andThen(run(uninstall), run(install(moved))),
        "removed and added again when that failed at first": ({ run }) =>
          run(
            uninstall.pipe(
              Effect.andThen(withFailingWrites(PLUGINS_FILE, Effect.exit(install(moved)))),
              Effect.andThen(install(moved)),
            ),
          ),
      };
      for (const [route, change] of Object.entries(routes)) {
        const server = yield* makeServer;
        yield* server.run(Effect.andThen(install(v1), choose));
        yield* change(server);
        yield* server.run(
          Effect.gen(function* () {
            const now = yield* settings;
            expect({ route, ...now }).toEqual({ route, ...chosen });
            yield* expectOneOwnerEach;
          }),
        );
      }
    }),
  );

  it.live("brings back a connector they removed when they install its version once more", () =>
    Effect.gen(function* () {
      const path = yield* lab("1.0.0", { a: "/a" });
      for (const expired of [false, true]) {
        const { run } = yield* makeServer;
        const old = yield* run(
          Effect.gen(function* () {
            yield* install(path);
            const { connectorId } = (yield* named("a"))!;
            yield* update({ connectorId, enabled: false, ...limited });
            yield* update({ connectorId, headers: [KEY] });
            yield* removeByHand(connectorId);
            yield* turn(false);
            return connectorId;
          }),
        );
        if (expired)
          yield* run(
            editState(CONNECTOR_STATE_FILE, ({ removed }) => {
              removed[0].removedAt = "2026-01-01T00:00:00.000Z";
            }),
          );
        yield* run(
          Effect.gen(function* () {
            yield* install(path);
            yield* turn(true);
            expect(yield* live).toMatchObject([{ connectorId: old, enabled: false, ...limited }]);
            // The key is there for Undo only.
            expect((yield* live)[0]!.headers === undefined).toBe(expired);
            expect(yield* storedKeys).toHaveLength(expired ? 0 : 1);
            yield* expectOneOwnerEach;
          }),
        );
      }
    }),
  );

  it.live("is never changed by a write that failed on the way", () =>
    Effect.gen(function* () {
      const v1 = yield* lab("1.0.0", at("one"));
      const moved = yield* lab("2.0.0", at("two"));
      const unrelated = yield* writePackage({ id: "other", author: "Lab", version: "1.0.0" });
      const steps = {
        off: { before: Effect.void, change: turn(false) },
        on: { before: turn(false), change: turn(true) },
        update: { before: Effect.void, change: install(moved) },
      };
      // `withFailingWrites` dies when the write to fail never came.
      const writes = [
        [PLUGINS_FILE, 1],
        [CONNECTOR_STATE_FILE, 1],
        [CONNECTOR_STATE_FILE, 2],
      ] as const;
      for (const [step, { before, change }] of Object.entries(steps))
        for (const [file, failed] of writes) {
          const { run } = yield* makeServer;
          yield* run(
            Effect.gen(function* () {
              yield* install(v1);
              yield* choose;
              yield* before;
              yield* Effect.exit(withFailingWrites(file, change, (nth) => nth === failed)).pipe(
                Effect.tap((exit) =>
                  Effect.sync(() => expect(JSON.stringify(exit)).not.toContain("made to fail")),
                ),
              );
              // Turned off after the failure, and then any other change.
              const plain = (yield* named("plain"))!;
              yield* update({ connectorId: plain.connectorId, enabled: false });
              yield* install(unrelated);
            }),
          );
          yield* run(
            Effect.gen(function* () {
              yield* turn(true);
              expect({ step, file, failed, ...(yield* settings) }).toEqual({
                step,
                file,
                failed,
                ...chosen,
                plain: { ...chosen.plain, enabled: false },
              });
              yield* expectOneOwnerEach;
            }),
          );
        }
    }),
  );

  // Found in review: Scient had said that it was saved, and then deleted it.
  it.live("counts when it is made while its plugin is being removed or updated", () =>
    Effect.gen(function* () {
      const path = yield* lab("1.0.0", { a: "/a" });
      const without = yield* lab("2.0.0", {});
      for (const change of [uninstall, install(without)]) {
        const { run } = yield* makeServer;
        yield* run(
          Effect.gen(function* () {
            yield* install(path);
            const { connectorId } = (yield* named("a"))!;
            const { paused } = yield* whileSaving(
              change,
              update({ connectorId, enabled: false, ...limited }),
            );
            expect(paused).toBe(true);
          }),
        );
        yield* run(
          Effect.gen(function* () {
            yield* install(path);
            expect(yield* live).toMatchObject([{ enabled: false, ...limited }]);
          }),
        );
      }
    }),
  );

  it.live("counts when it is made while its server moves, and a key stays behind", () =>
    Effect.gen(function* () {
      const { faults, run } = yield* makeServer;
      const moved = yield* lab("2.0.0", { a: "/two" });
      yield* run(
        Effect.gen(function* () {
          yield* install(yield* lab("1.0.0", { a: "/one" }));
          const { connectorId } = (yield* named("a"))!;
          yield* update({ connectorId, headers: [KEY, MODE] });
          expect(yield* storedKeys).toHaveLength(1);
          let refused = 0;
          faults.secrets = (call) => call === "delete" && (refused += 1) > 0;
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          faults.beforeChange = Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          );
          const updating = yield* Effect.forkChild(install(moved));
          yield* Deferred.await(entered);
          yield* update({ connectorId, enabled: false, ...limited });
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(updating);
          expect(yield* live).toMatchObject([{ url: `${base}/two`, enabled: false, ...limited }]);
          expect((yield* live)[0]!.headers).toMatchObject([{ name: "x-mode", secret: false }]);
          expect(refused).toBeGreaterThan(0);
        }),
      );
      // The key could not be deleted then, so it is now; the plain header has its own entry.
      faults.secrets = undefined;
      yield* run(Effect.map(storedKeys, (keys) => expect(keys).toHaveLength(1)));
    }),
  );

  // Found in review: Remove succeeded, and the choices were deleted at the next start.
  it.live("waits when they can't be read while the plugin is removed", () =>
    Effect.gen(function* () {
      const { baseDir, run } = yield* makeServer;
      const path = yield* lab("1.0.0", at("one"));
      yield* run(Effect.andThen(install(path), choose));
      yield* whileUnreadable(
        baseDir,
        CONNECTOR_STATE_FILE,
        run(
          Effect.gen(function* () {
            yield* uninstall;
            expect(yield* diagnostics).toContainEqual(
              expect.stringContaining("Connector storage could not be read."),
            );
          }),
        ),
      );
      yield* run(Effect.map(live, (left) => expect(left).toEqual([])));
      yield* run(
        Effect.gen(function* () {
          yield* install(path);
          expect(yield* settings).toEqual(chosen);
        }),
      );
    }),
  );
});

describe("another package of an installed plugin's name", () => {
  const long = (end: string) => `${"x".repeat(400)}${end}`;
  // The name is blank, so the address says who it is.
  const byEmail = (email: string) => ({ author: { name: " ", email } });
  const one = { author: "One" };
  const repository = "https://git.example/lab/kit";
  const anonymous = {};
  type Maker = { readonly author?: string | object; readonly repository?: string };

  it.live("is an update only when something shows it", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<{
        /** Versions installed before, each an update of the one before it. */
        readonly was: ReadonlyArray<Maker>;
        readonly is: Maker;
        /** Read again from the folder it was installed from. */
        readonly sameFolder?: boolean;
        readonly updates: boolean;
      }> = [
        { was: [one], is: one, updates: true },
        { was: [one], is: anonymous, updates: false },
        { was: [anonymous], is: anonymous, updates: false },
        { was: [anonymous], is: anonymous, sameFolder: true, updates: true },
        // A place never speaks against a maker, whether one appears or disappears.
        { was: [anonymous], is: one, sameFolder: true, updates: false },
        { was: [one], is: anonymous, sameFolder: true, updates: false },
        { was: [one], is: { author: "Two" }, sameFolder: true, updates: false },
        { was: [one], is: { repository }, sameFolder: true, updates: false },
        // What one version said still counts when a later one says less.
        { was: [{ ...one, repository }, one], is: { repository }, updates: true },
        {
          was: [{ ...one, repository }, one],
          is: { ...one, repository: `${repository}s` },
          updates: false,
        },
        { was: [{ author: "Acme.git" }], is: { author: "Acme" }, updates: false },
        { was: [byEmail("one@example.test")], is: byEmail("two@example.test"), updates: false },
        { was: [byEmail("one@example.test")], is: byEmail("ONE@example.test"), updates: true },
        { was: [byEmail(" ")], is: byEmail(" "), updates: false },
        { was: [{ author: long("1") }], is: { author: long("2") }, updates: false },
        { was: [{ author: long("1") }], is: { author: long("1") }, updates: true },
        // An ordinary name may look like a shortened one.
        {
          was: [{ author: `One sha256:${"a".repeat(64)}` }],
          is: { author: `Two sha256:${"a".repeat(64)}` },
          updates: false,
        },
        {
          was: [{ repository: `https://git.example/${long("1")}` }],
          is: { repository: `https://git.example/${long("2")}` },
          updates: false,
        },
        { was: [{ repository }], is: { repository: `${repository}.git` }, updates: true },
      ];
      for (const { was, is, sameFolder, updates } of cases) {
        const { run } = yield* makeServer;
        const into = yield* writePackage({});
        yield* run(
          Effect.forEach(was, (maker, n) =>
            Effect.flatMap(writePackage({ ...maker, version: `1.0.${n}`, into }), install),
          ),
        );
        const next = yield* writePackage({
          ...is,
          version: "2.0.0",
          ...(sameFolder ? { into } : {}),
        });
        const result = yield* run(
          Effect.gen(function* () {
            const asked = yield* asksToReplace(next);
            return { updates: !asked, version: yield* installedVersion };
          }),
        );
        expect({ was, is, sameFolder, ...result }).toEqual({
          was,
          is,
          sameFolder,
          updates,
          version: updates ? "2.0.0" : `1.0.${was.length - 1}`,
        });
      }
    }),
  );

  // Found in review: a version that named nobody handed the first author's key to the last.
  it.live("gets no connector or skill choice through a version that names nobody", () =>
    Effect.gen(function* () {
      for (const [was, is] of [
        [one, { author: "Last" }],
        [anonymous, one],
      ]) {
        const { run } = yield* makeServer;
        const into = yield* writePackage({ ...was, version: "1.0.0", servers: { a: "/a" } });
        const next = (maker: Maker, version: string) =>
          writePackage({ ...maker, version, servers: { a: "/a" }, into });
        const old = yield* run(
          Effect.gen(function* () {
            yield* install(into);
            const { connectorId } = (yield* named("a"))!;
            yield* update({ connectorId, enabled: false });
            yield* update({ connectorId, headers: [KEY] });
            yield* setSkill(false);
            return connectorId;
          }),
        );
        yield* next(anonymous, "2.0.0");
        expect(yield* run(asksToReplace(into))).toBe(was === one);
        yield* next(is!, "3.0.0");
        yield* run(
          Effect.gen(function* () {
            yield* replaceWith(into);
            expect(yield* live).toMatchObject([{ enabled: true }]);
            expect((yield* live)[0]!.connectorId).not.toBe(old);
            expect((yield* live)[0]!.headers).toBeUndefined();
            expect(yield* storedKeys).toEqual([]);
            expect(yield* skillChoices).toEqual([]);
          }),
        );
      }
    }),
  );

  // Found in review, with choices that an earlier version saved.
  it.live("never gets skill choices, even if they could not be cleared for long", () =>
    Effect.gen(function* () {
      const servers = { a: "/a" };
      const first = yield* writePackage({ author: "First", version: "1.0.0", servers });
      const last = yield* writePackage({ author: "Last", version: "1.0.0", servers });
      for (const change of [
        replaceWith(last),
        Effect.andThen(replaceWith(last), uninstall),
        Effect.andThen(uninstall, install(last)),
      ]) {
        const { run } = yield* makeServer;
        yield* run(Effect.andThen(install(first), setSkill(false)));
        yield* run(asEarlierReleaseSavedIt);
        yield* withFailingWrites(
          SKILLS_FILE,
          run(
            Effect.gen(function* () {
              expect(yield* skillChoices).toHaveLength(1);
              yield* change;
              expect(yield* skillChoices).toEqual([]);
            }),
          ),
        );
        yield* run(
          Effect.gen(function* () {
            yield* install(last);
            expect(yield* skillChoices).toEqual([]);
          }),
        );
      }
    }),
  );

  // Found in review: one such plugin made every install fail.
  it.live("may be any valid name, also of what earlier versions installed", () =>
    Effect.gen(function* () {
      const { run } = yield* makeServer;
      // A server may have any name; a plugin's is in lower case.
      const servers = JSON.parse(
        '{"__proto__":"/a","toString":"/b","hasOwnProperty":"/c","constructor":["./d.mjs"]}',
      ) as Servers;
      const id = "constructor";
      const v1 = yield* writePackage({ id, author: "Lab", version: "1.0.0", servers });
      const v2 = yield* writePackage({ id, author: "Lab", version: "2.0.0", servers });
      const names = ["__proto__", "constructor", "hasOwnProperty", "toString"];
      yield* run(
        Effect.gen(function* () {
          yield* install(v1);
          yield* update({ connectorId: (yield* named("toString"))!.connectorId, enabled: false });
        }),
      );
      yield* run(asEarlierReleaseSavedIt);
      const on = names.filter((name) => name !== "toString");
      yield* run(
        Effect.gen(function* () {
          expect(yield* delivered()).toEqual(on);
          yield* install(v2);
          yield* install(yield* lab("1.0.0", {}));
        }),
      );
      yield* run(
        Effect.gen(function* () {
          const { plugins } = yield* registry((service) => service.list());
          expect(
            plugins.flatMap(({ origin, pluginId }) => (origin === "bundle" ? [pluginId] : [])),
          ).toEqual([id, "lab"]);
          expect(yield* delivered()).toEqual(on);
          expect(yield* diagnostics).toEqual([]);
          yield* registry((service) => service.remove({ pluginId: id }));
          expect(yield* live).toEqual([]);
        }),
      );
    }),
  );
});
