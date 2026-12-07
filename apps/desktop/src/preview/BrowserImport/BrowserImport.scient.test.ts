import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as BrowserSession from "../BrowserSession.ts";
import * as BrowserImport from "./BrowserImport.ts";
import type { ImportedCookie } from "./CookieDatabase.ts";

const cookie = (name: string, partitioned: boolean): ImportedCookie => ({
  url: "https://chips.example/",
  name,
  value: "synthetic",
  domain: undefined,
  path: "/",
  secure: true,
  httpOnly: true,
  expirationDate: undefined,
  sameSite: "no_restriction",
  ...(partitioned
    ? { partitionKey: { topLevelSite: "https://top.example", hasCrossSiteAncestor: false } }
    : {}),
});

describe("BrowserImport.writeCookies for Scient Accounts", () => {
  it.effect("sends them to the partition writer and counts the ones it refuses", () =>
    Effect.gen(function* () {
      const plain: Array<string> = [];
      const partitioned: Array<string> = [];
      const result = yield* BrowserImport.writeCookies(
        {
          cookies: {
            set: (details: { readonly name?: string }) => {
              plain.push(details.name ?? "");
              return Promise.resolve();
            },
            flushStore: () => Promise.resolve(),
          },
        },
        {
          cookies: [cookie("plain", false), cookie("chip", true), cookie("refused", true)],
          undecryptable: 0,
          undecryptableHosts: [],
        },
        [],
        (written) => {
          partitioned.push(written.name);
          return Effect.succeed(written.name === "chip");
        },
      );
      assert.deepStrictEqual(plain, ["plain"]);
      assert.deepStrictEqual(partitioned, ["chip", "refused"]);
      assert.deepStrictEqual(result, {
        imported: 2,
        skipped: 1,
        skippedDomains: ["chips.example"],
        importedSites: 1,
        skippedByReason: {
          appBoundEncryption: 0,
          decryptFailed: 0,
          partitionUnsupported: 0,
          writeFailed: 1,
        },
        importedGoogle: false,
      });
    }),
  );

  it.effect("leaves the sites it is told to keep alone", () =>
    Effect.gen(function* () {
      const written: Array<string> = [];
      const result = yield* BrowserImport.writeCookies(
        {
          cookies: {
            set: (details: { readonly url: string }) => {
              written.push(details.url);
              return Promise.resolve();
            },
            flushStore: () => Promise.resolve(),
          },
        },
        {
          cookies: [
            "https://accounts.google.com/",
            "https://mail.google.com/",
            "https://notgoogle.com/",
            "https://portal.example.org/",
            "https://example.org/",
          ].map((url) => ({
            url,
            name: "fixture",
            value: "synthetic",
            domain: undefined,
            path: "/",
            secure: true,
            httpOnly: true,
            expirationDate: undefined,
            sameSite: "no_restriction" as const,
          })),
          undecryptable: 0,
          undecryptableHosts: [],
        },
        ["google.com", "https://portal.example.org"],
      );
      assert.deepStrictEqual(written, ["https://notgoogle.com/"]);
      assert.equal(result.imported, 1);
    }),
  );
});

const importerOn = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  remoteDebugging = false,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-import-win-" });
  const environment = { HOME: home, LOCALAPPDATA: `${home}/Local`, APPDATA: `${home}/Roaming` };
  // Installed, by its user-data folder alone: there is no cookie database to read.
  const chrome = `${home}/Local/Google/Chrome/User Data`;
  yield* fileSystem.makeDirectory(chrome, { recursive: true });
  yield* fileSystem.writeFileString(
    `${chrome}/Local State`,
    JSON.stringify({
      profile: { info_cache: { Default: { name: "Work" } } },
      ...(remoteDebugging ? { devtools: { remote_debugging: { "user-enabled": true } } } : {}),
    }),
  );
  return yield* BrowserImport.BrowserImport.pipe(
    Effect.provide(
      BrowserImport.layer.pipe(
        Layer.provide(
          Layer.succeed(
            BrowserSession.BrowserSession,
            BrowserSession.BrowserSession.of({
              getPartition: () => Effect.die("unreachable"),
              isPartition: () => false,
              getSession: () => Effect.die("a blocked source must not reach a session"),
              clearCookies: () => Effect.die("unreachable"),
              cookiesCleared: () => Effect.die("unreachable"),
              clearCache: () => Effect.die("unreachable"),
            }),
          ),
        ),
        Layer.provide(DesktopManagedPolicy.layerTest()),
        Layer.provide(Layer.succeed(HostProcess.Environment, environment)),
        Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
        Layer.provide(Layer.succeed(HostProcess.ExecutablePath, `${home}/Scient.exe`)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );
});

describe("Chromium browsers on Windows", () => {
  it.effect("import through the browser only a listed profile, once remote debugging is on", () =>
    Effect.gen(function* () {
      const reason = (importer: BrowserImport.BrowserImport["Service"], directory: string) =>
        importer
          .importCookies({
            input: {
              sourceId: "chrome",
              sourceProfileDirectory: directory,
              targetProfileId: "work",
            },
            scope: "persist:scient-test",
            persistent: true,
          })
          .pipe(
            Effect.flip,
            Effect.map((error) => {
              assert.instanceOf(error, BrowserImport.BrowserImportFailedError);
              return error.reason;
            }),
          );
      const off = yield* importerOn("win32");
      assert.equal(yield* reason(off, "Profile 9"), "unknownSourceProfile");
      // Nothing opens while the setting is off; the person learns which one to turn on.
      assert.equal(yield* reason(off, "Default"), "connectionOff");
      // On, but with no browser installed to open the profile.
      assert.equal(yield* reason(yield* importerOn("win32", true), "Default"), "connectionFailed");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
