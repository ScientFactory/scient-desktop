// oxlint-disable effecttsgo/node-builtin-import -- fixtures hash their archives.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import type { ChildProcessSpawner } from "effect/process";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { makeAntigravityInstallation } from "../../provider/AntigravityInstallation.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import { ANTIGRAVITY_MARKETPLACES } from "./AntigravityPluginCatalog.ts";
import {
  antigravityPluginCommandEnvironment,
  makeAntigravityInstancePlugins,
  makeAntigravityPluginActions,
} from "./AntigravityProviderStore.ts";
import { makeZip, renameInZip } from "./AntigravityPluginArchive.testkit.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String })),
);
const [OFFICIAL, PARTNERS] = ANTIGRAVITY_MARKETPLACES;
const GMAIL_ZIP = "https://www.gstatic.com/antigravity/plugins/gmail/gmail.zip?v=1";
const CANVA_ZIP = "https://www.gstatic.com/antigravity/plugins-partners/canva/canva.zip?v=1";
const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const gmailZip = makeZip([
  { name: "plugin.json", data: encode({ name: "gmail", version: "0.0.7" }) },
  { name: "skills/gmail/SKILL.md", data: "---\nname: gmail\n---\n" },
  { name: "skills/gmail/scripts/gmail", data: "#!/bin/sh\n", mode: 0o100755 },
]);

/** A fresh response per request: a cloned body stays open until every clone is read. */
type Route = (() => Response) | "fail";

interface Fixture {
  readonly routes: Map<string, Route>;
  readonly fetched: string[];
  readonly calls: string[][];
  readonly installed: Map<
    string,
    { enabled: boolean; version?: string; path: string; source?: string | null }
  >;
  readonly stagedScriptModes: number[];
  listOutput?: string;
  /** Whether agy itself is signed in, which its own marketplace install needs. */
  nativeSignedIn?: boolean;
  /** Runs right after a directory install, as another program might. */
  afterArchiveInstall?: () => Effect.Effect<void>;
  /** The named install times out even though agy installed the plugin. */
  namedTimesOut?: boolean;
  /** Requests that answer only once their gate opens; each gate's `requested` opens on request. */
  held?: Map<
    string,
    { readonly requested: Deferred.Deferred<void>; readonly open: Deferred.Deferred<void> }
  >;
}

const GMAIL_DESCRIPTION = "Search, read, draft, and send emails in Gmail.";
const isArchiveInstall = (call: ReadonlyArray<string>) =>
  call[1] === "install" && !call[2]!.includes("@");

const officialFeed = (gmail: Buffer, overrides: Record<string, unknown> = {}) => ({
  name: OFFICIAL.name,
  plugins: [
    {
      name: "gmail",
      displayName: "Gmail",
      version: "0.0.7",
      description: GMAIL_DESCRIPTION,
      logo: "https://www.gstatic.com/images/gmail.svg",
      source: { type: "archive", url: GMAIL_ZIP, sha256: sha256(gmail) },
      ...overrides,
    },
    { name: "broken entry", source: { type: "archive" } },
    {
      name: "chemistry",
      displayName: "Chemistry",
      description: "Molecules",
      keywords: ["science"],
      source: {
        type: "archive",
        url: "https://example.com/chemistry.zip",
        sha256: "0".repeat(64),
      },
    },
  ],
});
const partnerFeed = (canva: Buffer) => ({
  name: PARTNERS.name,
  plugins: [
    {
      name: "canva",
      displayName: "Canva",
      version: "1.0.0",
      description: "Designs",
      author: { name: "Canva" },
      skills: ["./skills/edit-design"],
      mcpServers: "./mcp_config.json",
      source: { type: "archive", url: CANVA_ZIP, sha256: sha256(canva) },
    },
  ],
});

const setup = (configure?: (fixture: Fixture, zips: { gmail: Buffer; canva: Buffer }) => void) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const home = yield* fs.makeTempDirectoryScoped();
    const gmail = yield* gmailZip;
    const canva = yield* makeZip([
      { name: "plugin.json", data: encode({ name: "canva", version: "1.0.0" }) },
    ]);
    const fixture: Fixture = {
      routes: new Map<string, Route>([
        [OFFICIAL.url, () => Response.json(officialFeed(gmail))],
        [PARTNERS.url, () => Response.json(partnerFeed(canva))],
        [GMAIL_ZIP, () => new Response(gmail)],
        [CANVA_ZIP, () => new Response(canva)],
      ]),
      fetched: [],
      calls: [],
      installed: new Map(),
      stagedScriptModes: [],
    };
    configure?.(fixture, { gmail, canva });
    const http = HttpClient.make((request) => {
      fixture.fetched.push(request.url);
      const route = fixture.routes.get(request.url);
      if (route === "fail" || route === undefined)
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("missing", { status: 404 })),
        );
      const gate = fixture.held?.get(request.url);
      return (
        gate
          ? Deferred.succeed(gate.requested, undefined).pipe(
              Effect.andThen(Deferred.await(gate.open)),
            )
          : Effect.void
      ).pipe(Effect.map(() => HttpClientResponse.fromWeb(request, route())));
    });
    const pluginPath = (name: string) => path.join(home, ".gemini", "config", "plugins", name);
    const run = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        fixture.calls.push([...args]);
        const [, command, target] = args;
        if (command === "list") {
          if (fixture.listOutput !== undefined) return fixture.listOutput;
          return encode(
            [...fixture.installed].map(([name, plugin]) => ({
              name,
              enabled: plugin.enabled,
              ...(plugin.version ? { version: plugin.version } : {}),
              ...(plugin.source === null ? {} : { source: plugin.source ?? "antigravity" }),
              path: plugin.path,
            })),
          );
        }
        if (command === "install" && target!.includes("@")) {
          // agy's own marketplace install: it records the marketplace as the plugin's source.
          if (!fixture.nativeSignedIn) return yield* Effect.fail("unknown marketplace");
          const [name, marketplace] = target!.split("@") as [string, string];
          // Like agy: a folder another source holds is refused, never replaced.
          if (fixture.installed.has(name)) return yield* Effect.fail("another plugin is installed");
          yield* fs.makeDirectory(pluginPath(name), { recursive: true });
          yield* fs.writeFileString(
            path.join(pluginPath(name), "plugin.json"),
            encode({ name, version: "0.0.7", description: GMAIL_DESCRIPTION }),
          );
          fixture.installed.set(name, {
            enabled: true,
            version: "0.0.7",
            path: pluginPath(name),
            source: marketplace,
          });
          if (fixture.namedTimesOut) return yield* Effect.fail("timed out");
          return "";
        }
        if (command === "install") {
          const manifest = yield* fs.readFileString(path.join(target!, "plugin.json"));
          const script = path.join(target!, "skills", "gmail", "scripts", "gmail");
          if (yield* fs.exists(script))
            fixture.stagedScriptModes.push(Number((yield* fs.stat(script)).mode));
          const parsed = yield* decodeManifest(manifest);
          // Like agy: the staged folder is copied, replacing any same-name folder.
          yield* fs.remove(pluginPath(parsed.name), { recursive: true, force: true });
          yield* fs.makeDirectory(path.dirname(pluginPath(parsed.name)), { recursive: true });
          yield* fs.copy(target!, pluginPath(parsed.name));
          fixture.installed.set(parsed.name, {
            enabled: true,
            version: parsed.version,
            path: pluginPath(parsed.name),
          });
          if (fixture.afterArchiveInstall) yield* fixture.afterArchiveInstall();
          return "";
        }
        if (command === "uninstall") {
          fixture.installed.delete(target!);
          yield* fs.remove(pluginPath(target!), { recursive: true, force: true });
        }
        if (command === "enable" || command === "disable") {
          const plugin = fixture.installed.get(target!);
          if (plugin) plugin.enabled = command === "enable";
        }
        return "";
      }).pipe(Effect.mapError(() => ({ message: "agy failed" })));
    const plugins = yield* makeAntigravityPluginActions({
      stateDir,
      run,
      unavailable: Effect.undefined,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));
    const store = plugins.actions.store!;
    return { ...plugins, store, fixture, stateDir, pluginPath, fs, path };
  });

const provide = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
  >,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

describe("AntigravityProviderStore", () => {
  it.effect(
    "promotes Discover picks only on the shelf and pages both feeds in provider order",
    () =>
      provide(
        Effect.gen(function* () {
          const { store, fixture: inventory } = yield* setup((fixture, { gmail }) => {
            const feed = officialFeed(gmail);
            fixture.routes.set(OFFICIAL.url, () =>
              Response.json({
                ...feed,
                plugins: ["alpha", "gsheets", "scientific-literature"].map((name) => ({
                  ...feed.plugins[0],
                  name,
                  displayName: name,
                  description: "common",
                })),
              }),
            );
          });
          for (const preview of [true, false]) {
            const first = yield* store.search({ preview, limit: 1 });
            expect(first.entries[0]?.name).toBe(preview ? "gsheets" : "alpha");
            inventory.listOutput = "unreadable";
            expect(
              (yield* store.search({ preview, cursor: first.nextCursor! })).entries.map(
                (x) => x.name,
              ),
            ).toEqual(
              preview
                ? ["scientific-literature", "alpha", "canva"]
                : ["gsheets", "scientific-literature", "canva"],
            );
            inventory.listOutput = "[]";
          }
          expect((yield* store.search({ query: "common" })).entries.map((x) => x.name)).toEqual([
            "alpha",
            "gsheets",
            "scientific-literature",
          ]);
        }),
      ),
  );
  it.effect("lists both catalogs in order with their publishers, skipping malformed entries", () =>
    provide(
      Effect.gen(function* () {
        const { store } = yield* setup();
        const page = yield* store.search({});
        expect(page.entries.map((entry) => entry.id)).toEqual([
          "gmail@antigravity-plugins-official",
          "chemistry@antigravity-plugins-official",
          "canva@antigravity-plugins-partners",
        ]);
        expect(page.entries[0]).toMatchObject({
          kind: "antigravity",
          publisherType: "google",
          publisher: "Google",
          installed: false,
        });
        expect(page.entries[0]!.disabledReason).toBeUndefined();
        expect(page.entries[1]!.disabledReason).toMatch(/Google's plugin host/);
        expect(page.entries[2]).toMatchObject({
          publisherType: "third-party",
          publisher: "Canva",
          includes: ["Skills", "MCP servers"],
        });
        expect((yield* store.search({ query: "science" })).entries.map((e) => e.name)).toEqual([
          "chemistry",
        ]);
        const detail = yield* store.contents!("canva@antigravity-plugins-partners");
        expect(detail.deferred).toBe(true);
        expect(detail.skills.map((skill) => skill.name)).toEqual(["edit-design"]);
      }),
    ),
  );

  it.effect("shows a row without waiting for a slow icon, and the icon on the next read", () =>
    provide(
      Effect.gen(function* () {
        const icon = "https://www.gstatic.com/images/gmail.svg";
        const gate = {
          requested: yield* Deferred.make<void>(),
          open: yield* Deferred.make<void>(),
        };
        const { store } = yield* setup((fixture) => {
          fixture.routes.set(icon, () => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>'));
          fixture.held = new Map([[icon, gate]]);
        });
        const searching = yield* store.search({ query: "gmail" }).pipe(Effect.forkChild);
        yield* Deferred.await(gate.requested);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("1 second");
        const first = yield* Fiber.join(searching);
        expect(first.entries.map((entry) => entry.name)).toEqual(["gmail"]);
        // The bundled brand icon stands in until the catalog's own icon arrives.
        expect(first.entries[0]?.iconUrl).not.toMatch(/^data:image\/svg\+xml/);

        yield* Deferred.succeed(gate.open, undefined);
        const next = yield* store.search({ query: "gmail" });
        expect(next.entries[0]?.iconUrl).toMatch(/^data:image\/svg\+xml;base64,/);
      }),
    ),
  );

  it.effect("keeps one catalog when the other fails, is too large or malformed", () =>
    provide(
      Effect.gen(function* () {
        for (const partner of [
          "fail" as const,
          () => new Response("x".repeat(4 * 1024 * 1024 + 1)),
          () => Response.json({ name: "someone-else", plugins: [] }),
          () => new Response("{not json"),
        ]) {
          const { store } = yield* setup((fixture) => fixture.routes.set(PARTNERS.url, partner));
          const page = yield* store.search({});
          expect(page.sourceFailures).toEqual([PARTNERS.name]);
          expect(page.entries.map((entry) => entry.name)).toEqual(["gmail", "chemistry"]);
        }
      }),
    ),
  );

  it.effect("adds a checked archive through agy and records where it came from", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, stateDir, pluginPath, fs, path } = yield* setup();
        yield* store.install("gmail@antigravity-plugins-official");
        const install = fixture.calls.find(isArchiveInstall)!;
        expect(install.slice(0, 2)).toEqual(["plugin", "install"]);
        expect(path.basename(install[2]!)).toBe("gmail");
        expect(yield* fs.exists(install[2]!)).toBe(false);
        expect(fixture.stagedScriptModes[0]! & 0o111).not.toBe(0);
        expect((yield* store.entry("gmail@antigravity-plugins-official")).installed).toBe(true);
        const listing = yield* actions.listPlugins({});
        expect(listing.plugins).toEqual([
          expect.objectContaining({
            id: "gmail@antigravity-plugins-official",
            marketplace: "antigravity-plugins-official",
            displayName: "Gmail",
            canUninstall: true,
            canSetEnabled: true,
            path: pluginPath("gmail"),
          }),
        ]);
        expect(
          yield* fs.readFileString(path.join(stateDir, "antigravity-plugins", "receipts.json")),
        ).toContain('"sha256"');
        expect(
          yield* fs.readDirectory(path.join(stateDir, "antigravity-plugins", "staging")),
        ).toEqual([]);

        yield* actions.setEnabled!({
          pluginId: "gmail@antigravity-plugins-official",
          enabled: false,
        });
        expect(fixture.calls).toContainEqual(["plugin", "disable", "gmail"]);
        yield* actions.uninstall({ pluginId: "gmail@antigravity-plugins-official" });
        expect(fixture.calls).toContainEqual(["plugin", "uninstall", "gmail"]);
        expect((yield* store.entry("gmail@antigravity-plugins-official")).installed).toBe(false);
      }),
    ),
  );

  it.effect("refuses an archive whose checksum differs and never installs it", () =>
    provide(
      Effect.gen(function* () {
        const { store, fixture, stateDir, fs, path } = yield* setup((fixture) =>
          fixture.routes.set(GMAIL_ZIP, () => new Response("tampered")),
        );
        const error = yield* store.install("gmail@antigravity-plugins-official").pipe(Effect.flip);
        expect(error.message).toMatch(/checksum/);
        expect(fixture.calls.some(isArchiveInstall)).toBe(false);
        const staging = path.join(stateDir, "antigravity-plugins", "staging");
        if (yield* fs.exists(staging)) expect(yield* fs.readDirectory(staging)).toEqual([]);
      }),
    ),
  );

  it.effect("refuses an unsafe archive even when its checksum matches", () =>
    provide(
      Effect.gen(function* () {
        const unsafe = renameInZip(
          yield* makeZip([
            { name: "plugin.json", data: encode({ name: "gmail", version: "0.0.7" }) },
            { name: "zz/evil", data: "x" },
          ]),
          "zz/evil",
          "../evil",
        );
        const { store, fixture, stateDir, fs, path } = yield* setup((fixture) => {
          fixture.routes.set(OFFICIAL.url, () => Response.json(officialFeed(unsafe)));
          fixture.routes.set(GMAIL_ZIP, () => new Response(unsafe));
        });
        const error = yield* store.install("gmail@antigravity-plugins-official").pipe(Effect.flip);
        expect(error.message).toMatch(/archive/);
        expect(fixture.calls.some(isArchiveInstall)).toBe(false);
        expect(
          yield* fs.readDirectory(path.join(stateDir, "antigravity-plugins", "staging")),
        ).toEqual([]);
        expect(yield* fs.exists(path.join(stateDir, "antigravity-plugins", "evil"))).toBe(false);
      }),
    ),
  );

  it.effect("never claims or removes a same-name plugin from another source", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, pluginPath } = yield* setup();
        fixture.installed.set("gmail", {
          enabled: true,
          version: "9.9.9",
          path: pluginPath("gmail"),
        });
        const entry = yield* store.entry("gmail@antigravity-plugins-official");
        expect(entry.installed).toBe(false);
        expect(entry.disabledReason).toMatch(/different plugin named gmail/);
        expect(
          (yield* store.install("gmail@antigravity-plugins-official").pipe(Effect.flip)).message,
        ).toMatch(/different plugin named gmail/);
        expect(fixture.calls.some((call) => call[1] === "install")).toBe(false);
        expect(
          (yield* actions
            .uninstall({ pluginId: "gmail@antigravity-plugins-official" })
            .pipe(Effect.flip)).message,
        ).toMatch(/no longer installed/);
        expect(fixture.calls.some((call) => call[1] === "uninstall")).toBe(false);
        const [native] = (yield* actions.listPlugins({})).plugins;
        expect(native).toMatchObject({
          id: "antigravity:gmail",
          sourceLabel: "Antigravity's plugins",
        });
        expect(native!.marketplace).toBeUndefined();
      }),
    ),
  );

  it.effect("does not replace a same-name plugin installed while the archive downloaded", () =>
    provide(
      Effect.gen(function* () {
        const { store, fixture, stateDir, pluginPath, fs, path } = yield* setup((fixture, zips) =>
          fixture.routes.set(GMAIL_ZIP, () => {
            fixture.installed.set("gmail", {
              enabled: true,
              version: "1.0.0",
              path: "/app/plugins/gmail",
            });
            return new Response(zips.gmail);
          }),
        );
        const installedMeanwhile = fixture.installed;
        const error = yield* store.install("gmail@antigravity-plugins-official").pipe(Effect.flip);
        expect(error.message).toMatch(/while Scient was preparing/);
        expect(fixture.calls.some(isArchiveInstall)).toBe(false);
        expect(installedMeanwhile.get("gmail")?.version).toBe("1.0.0");
        expect(yield* fs.exists(pluginPath("gmail"))).toBe(false);
        expect(
          yield* fs.readDirectory(path.join(stateDir, "antigravity-plugins", "staging")),
        ).toEqual([]);
      }),
    ),
  );

  it.effect("treats a replaced copy at the same name, version and folder as a local plugin", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, pluginPath, fs, path } = yield* setup();
        const id = "gmail@antigravity-plugins-official";
        yield* store.install(id);
        expect((yield* actions.listPlugins({})).plugins[0]!.id).toBe(id);
        // Removed and installed again in the Antigravity app: same name, version and folder.
        yield* fs.remove(pluginPath("gmail"), { recursive: true });
        yield* fs.makeDirectory(pluginPath("gmail"), { recursive: true });
        yield* fs.writeFileString(
          path.join(pluginPath("gmail"), "plugin.json"),
          encode({ name: "gmail", version: "0.0.7", description: "another copy" }),
        );
        const [replaced] = (yield* actions.listPlugins({})).plugins;
        expect(replaced).toMatchObject({ id: "antigravity:gmail" });
        expect((yield* store.entry(id)).installed).toBe(false);
        expect((yield* actions.uninstall({ pluginId: id }).pipe(Effect.flip)).message).toMatch(
          /no longer installed/,
        );
        expect(fixture.calls.some((call) => call[1] === "uninstall")).toBe(false);
      }),
    ),
  );

  it.effect("adds through agy's own marketplace install when agy is signed in", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, stateDir, fs, path } = yield* setup((fixture) => {
          fixture.nativeSignedIn = true;
        });
        const id = "gmail@antigravity-plugins-official";
        yield* store.install(id);
        expect(fixture.calls).toContainEqual(["plugin", "install", id]);
        expect(fixture.calls.some(isArchiveInstall)).toBe(false);
        expect(fixture.fetched).not.toContain(GMAIL_ZIP);
        expect((yield* store.entry(id)).installed).toBe(true);
        expect((yield* actions.listPlugins({})).plugins[0]).toMatchObject({
          id,
          sourceLabel: "Antigravity Marketplace",
        });
        const receipts = path.join(stateDir, "antigravity-plugins", "receipts.json");
        if (yield* fs.exists(receipts))
          expect(yield* fs.readFileString(receipts)).not.toContain('"gmail"');
      }),
    ),
  );

  it.effect("recognises a copy installed before agy recorded origins by its manifest", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, pluginPath, fs, path } = yield* setup();
        const id = "gmail@antigravity-plugins-official";
        const older = (description: string) =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(pluginPath("gmail"), { recursive: true });
            yield* fs.writeFileString(
              path.join(pluginPath("gmail"), "plugin.json"),
              encode({ name: "gmail", version: "0.0.5", description }),
            );
            fixture.installed.set("gmail", {
              enabled: true,
              version: "0.0.5",
              path: pluginPath("gmail"),
              source: null,
            });
          });
        yield* older(GMAIL_DESCRIPTION);
        expect((yield* store.entry(id)).installed).toBe(true);
        // Shown as added, but it keeps its own identity: Marketplace Remove never acts on it.
        expect((yield* actions.listPlugins({})).plugins[0]).toMatchObject({
          id: "antigravity:gmail",
          displayName: "Gmail",
        });
        expect((yield* actions.uninstall({ pluginId: id }).pipe(Effect.flip)).message).toMatch(
          /no longer installed/,
        );
        expect(fixture.calls.some((call) => call[1] === "uninstall")).toBe(false);
        // Same name, nothing else in common: someone else's plugin, never claimed.
        yield* older("My own mail helper");
        const entry = yield* store.entry(id);
        expect(entry.installed).toBe(false);
        expect(entry.disabledReason).toMatch(/different plugin named gmail/);
      }),
    ),
  );

  it.effect("shows a copy added without a recorded origin by its catalog declaration", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, pluginPath, fs, path } = yield* setup();
        const id = "canva@antigravity-plugins-partners";
        const folder = pluginPath("canva");
        yield* fs.makeDirectory(path.join(folder, "skills", "local-only"), { recursive: true });
        yield* fs.writeFileString(
          path.join(folder, "plugin.json"),
          encode({ name: "canva", version: "0.9.0", author: { name: "Canva" } }),
        );
        yield* fs.writeFileString(
          path.join(folder, "skills", "local-only", "SKILL.md"),
          "---\nname: local-only\ndescription: Not from the catalog.\n---\n",
        );
        fixture.installed.set("canva", { enabled: true, version: "0.9.0", path: folder });

        const entry = yield* store.entry(id);
        expect(entry.installed).toBe(true);
        expect(entry.includes).toEqual(["Skills", "MCP servers"]);
        // Added, so nothing is promised after an install; the declaration, not this folder.
        const contents = yield* store.contents!(id);
        expect(contents.deferred).toBeUndefined();
        expect(contents.skills).toEqual([
          expect.objectContaining({ name: "edit-design", documentAvailable: false }),
        ]);
        expect(contents.skills[0]).not.toHaveProperty("path");
        expect(
          (yield* store.skillDocument!(id, "skills/local-only/SKILL.md").pipe(Effect.flip)).message,
        ).toMatch(/read its files/);
        // Its own row in Installed keeps the folder and its own id.
        expect((yield* actions.listPluginRoots!({ fresh: false }))[0]).toMatchObject({
          id: "antigravity:canva",
          root: folder,
        });
      }),
    ),
  );

  it.effect("reads an identified copy's own files under its catalog entry", () =>
    provide(
      Effect.gen(function* () {
        const { store, fs, path, pluginPath } = yield* setup();
        const id = "gmail@antigravity-plugins-official";
        expect((yield* store.contents!(id)).deferred).toBe(true);
        yield* store.install(id);
        yield* fs.writeFileString(
          path.join(pluginPath("gmail"), "skills", "gmail", "SKILL.md"),
          "---\nname: gmail\ndescription: Mail.\n---\nRead mail.\n",
        );
        const contents = yield* store.contents!(id);
        expect(contents.deferred).toBeUndefined();
        expect(contents.skills).toEqual([
          expect.objectContaining({
            id: "skills/gmail/SKILL.md",
            documentAvailable: true,
            path: path.join(pluginPath("gmail"), "skills", "gmail", "SKILL.md"),
          }),
        ]);
        expect((yield* store.skillDocument!(id, "skills/gmail/SKILL.md")).instructions).toContain(
          "Read mail.",
        );
        expect((yield* store.entry(id)).includes).toEqual([]);
      }),
    ),
  );

  it.effect("trusts agy's list after a named install, whatever the command reported", () =>
    provide(
      Effect.gen(function* () {
        const { store, fixture } = yield* setup((fixture) => {
          fixture.nativeSignedIn = true;
          fixture.namedTimesOut = true;
        });
        const id = "gmail@antigravity-plugins-official";
        // agy installed it before the command failed: that is an Add, not a reason to fall back.
        yield* store.install(id);
        expect(fixture.calls.some(isArchiveInstall)).toBe(false);
        expect((yield* store.entry(id)).installed).toBe(true);
      }),
    ),
  );

  it.effect("records no receipt for a copy swapped in right after the archive install", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, stateDir, pluginPath, fs, path } = yield* setup((fixture) => {
          fixture.afterArchiveInstall = () =>
            fs
              .writeFileString(
                path.join(pluginPath("gmail"), "plugin.json"),
                encode({ name: "gmail", version: "0.0.7", description: "someone else's" }),
              )
              .pipe(Effect.orDie);
        });
        const id = "gmail@antigravity-plugins-official";
        const error = yield* store.install(id).pipe(Effect.flip);
        expect(error.message).toMatch(/changed while Scient added it/);
        const receipts = path.join(stateDir, "antigravity-plugins", "receipts.json");
        if (yield* fs.exists(receipts))
          expect(yield* fs.readFileString(receipts)).not.toContain('"gmail"');
        expect((yield* actions.listPlugins({})).plugins[0]!.id).toBe("antigravity:gmail");
      }),
    ),
  );

  it.effect("treats a malformed installed list as unknown, never as empty", () =>
    provide(
      Effect.gen(function* () {
        for (const output of ["not json", encode([{ name: "gmail", enabled: true }])]) {
          const { store, actions } = yield* setup((fixture) => {
            fixture.listOutput = output;
          });
          expect((yield* actions.listPlugins({}).pipe(Effect.flip)).message).toMatch(
            /installed plugins/,
          );
          const page = yield* store.search({});
          expect(page.message).toMatch(/paused/);
          expect(page.entries[0]).toMatchObject({
            installationStateKnown: false,
            installed: false,
          });
          expect(page.entries[0]!.disabledReason).toMatch(/paused/);
          expect(
            (yield* store.install("gmail@antigravity-plugins-official").pipe(Effect.flip)).message,
          ).toMatch(/paused/);
        }
      }),
    ),
  );

  it.effect("keeps installed plugins and Remove working while both catalogs are down", () =>
    provide(
      Effect.gen(function* () {
        const { store, actions, fixture, pluginPath } = yield* setup((fixture) => {
          fixture.routes.set(OFFICIAL.url, "fail");
          fixture.routes.set(PARTNERS.url, "fail");
        });
        fixture.installed.set("canva", { enabled: true, path: pluginPath("canva") });
        const page = yield* store.search({});
        expect(page.entries).toEqual([]);
        expect(page.sourceFailures).toEqual([OFFICIAL.name, PARTNERS.name]);
        yield* actions.uninstall({ pluginId: "antigravity:canva" });
        expect(fixture.installed.size).toBe(0);
      }),
    ),
  );
});

it.effect("checks for Antigravity once per announced state, without setting itself off", () =>
  provide(
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const installation = yield* makeAntigravityInstallation({ baseDir, releaseAsset: null });
      const checks = yield* Queue.unbounded<void>();
      yield* makeAntigravityInstancePlugins({
        installation: {
          ...installation,
          resolve: (...input) =>
            installation.resolve(...input).pipe(Effect.ensuring(Queue.offer(checks, undefined))),
        },
        binaryPath: "",
        environment: { HOME: baseDir, PATH: baseDir },
        stateDir: baseDir,
      });
      // One to start with and one for the state the subscription begins with.
      yield* Queue.takeN(checks, 2);
      // A provider check elsewhere finds the same state; what it runs may still have changed.
      for (let round = 0; round < 3; round++) {
        yield* installation.resolve("", { PATH: baseDir }).pipe(Effect.ignore);
        yield* Queue.take(checks);
      }
      for (let turn = 0; turn < 20; turn++)
        yield* Effect.callback<void>((resume) => void setImmediate(() => resume(Effect.void)));
      expect(yield* Queue.size(checks)).toBe(0);
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("no request expected")),
      ),
      Effect.provideService(ModelManifest.ModelManifest, {
        current: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
        refresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
        forceRefresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
        refreshOnDemand: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
        refreshInBackground: Effect.void,
      }),
      Effect.provide(EffectNodeCrypto.layerSecureRandom),
    ),
  ),
);

it("passes agy only what it needs to find the user's home", () => {
  expect(
    antigravityPluginCommandEnvironment({
      HOME: "/home/a",
      PATH: "/usr/bin",
      GEMINI_API_KEY: "secret",
      GEMINI_HOME: "/profile",
      T3CODE_HOME: "/live",
    }),
  ).toEqual({ HOME: "/home/a", PATH: "/usr/bin" });
});
