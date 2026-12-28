// oxlint-disable effecttsgo/node-builtin-import -- the suite seeds and grows real
// transcript trees on disk, outside the service's Effect FileSystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageDay, type UsageSummaryInput } from "@t3tools/contracts/usage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import * as UsageService from "./UsageService.ts";
import * as MuseSdk from "../../../../packages/provider-muse/src/server/sdk.ts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import { SCAN_CACHE_FILE_NAME } from "./usageScanCache.ts";

vi.mock("node:fs/promises", { spy: true });
vi.mock("../../../../packages/provider-muse/src/server/sdk.ts", async (importOriginal) => {
  const original = await importOriginal<typeof MuseSdk>();
  return {
    ...original,
    createMuseSdkHostEffect: vi.fn(() =>
      Effect.fail(
        new original.MuseSdkError({
          operation: "start",
          cause: new Error("Muse is not installed in this test"),
        }),
      ),
    ),
  };
});

const encodeUnknownJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeUnknownJsonString = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

function claudeLine(
  id: number,
  outputTokens: number,
  model = "claude-fable-5",
  sessionId = "session-1",
): string {
  return `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-08-01T10:00:00Z",
    requestId: `req_${id}`,
    sessionId,
    message: {
      id: `msg_${id}`,
      model,
      usage: { input_tokens: 10, output_tokens: outputTokens },
    },
  })}\n`;
}

const WINDOW: UsageSummaryInput = {
  timeZone: "UTC",
  sinceDay: UsageDay.make("2026-07-31"),
  untilDay: UsageDay.make("2026-08-02"),
};

const setup = Effect.gen(function* () {
  const home = yield* Effect.promise(async () => {
    const created = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-service-test-"));
    return NodeFSP.realpath(created);
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true })),
  );
  const transcriptDir = NodePath.join(home, "claude", "projects", "proj");
  yield* Effect.promise(() => NodeFSP.mkdir(transcriptDir, { recursive: true }));
  return {
    home,
    transcript: NodePath.join(transcriptDir, "session.jsonl"),
    settings: {
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { homePath: NodePath.join(home, "claude") },
        },
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { homePath: NodePath.join(home, "codex") },
        },
      },
    },
  };
});

const layerCursorUsageAccounts = <E, R>(
  reader: Layer.Layer<CursorAccountReader.CursorAccountReader, E, R>,
) => Layer.fresh(CursorUsageAccounts.layer).pipe(Layer.provide(reader));

// Usage reads only enabled instances the user allowed; most cases test reading, so they grant both.
const grantUsageAccess = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
): Parameters<typeof ServerSettings.layerTest>[0] =>
  settings?.providerInstances === undefined
    ? settings
    : {
        ...settings,
        providerInstances: Object.fromEntries(
          Object.entries(settings.providerInstances).map(([id, instance]) => [
            id,
            { enabled: true, usageAccess: "allowed", ...instance },
          ]),
        ),
      };

// SCIENT-FORK:START — Scient turns Antigravity on by default, so its default instance is asked too.
// SCIENT-FORK:END

// Usage never reads an unconfigured default instance, so cases that read one add it explicitly.
const withDefaultInstances = <S extends { readonly providerInstances: object }>(
  settings: S,
  ...drivers: ReadonlyArray<string>
): S => ({
  ...settings,
  providerInstances: {
    ...Object.fromEntries(
      drivers.map((driver) => [
        ProviderInstanceId.make(driver),
        { driver: ProviderDriverKind.make(driver) },
      ]),
    ),
    ...settings.providerInstances,
  },
});

const layerService = (input: {
  readonly prefix: string;
  readonly home: string;
  readonly settings: Parameters<typeof ServerSettings.layerTest>[0];
  readonly onRatesFetch?: (request: HttpClientRequest.HttpClientRequest) => void;
  readonly ratesDocument?: unknown;
  readonly ratesStatus?: () => number;
  readonly ratesResponse?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<Response, HttpClientError.HttpClientError>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly hostname?: string;
  readonly secretStore?: Partial<ServerSecretStore.ServerSecretStore["Service"]>;
}) =>
  layerCursorUsageAccounts(CursorAccountReader.layer).pipe(
    Layer.provideMerge(AntigravityUsage.layer),
    Layer.provideMerge(MuseUsageHome.layer),
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(CodexUsageHistory.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
    Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
    Layer.provideMerge(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: () => Effect.succeedNone,
        ...input.secretStore,
      }),
    ),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), NodePath.join(input.home, input.prefix)),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, input.platform ?? "linux")),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, input.home)),
    Layer.provideMerge(Layer.succeed(HostProcess.Hostname, input.hostname ?? "usage-test-host")),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, input.home)),
    Layer.provideMerge(ServerSettings.layerTest(grantUsageAccess(input.settings))),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.suspend(() => {
            input.onRatesFetch?.(request);
            const response = input.ratesResponse
              ? input.ratesResponse(request)
              : Effect.succeed(
                  Response.json(input.ratesDocument ?? {}, {
                    status: input.ratesStatus?.() ?? 200,
                  }),
                );
            return response.pipe(
              Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
            );
          }),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(HostProcess.Environment, {
        HOME: input.home,
        GROK_HOME: NodePath.join(input.home, "grok"),
        PI_CODING_AGENT_DIR: NodePath.join(input.home, "pi"),
        OPENCODE_DATA_DIR: NodePath.join(input.home, "opencode"),
        ANTIGRAVITY_DATA_DIR: NodePath.join(input.home, "antigravity"),
        XDG_CONFIG_HOME: NodePath.join(input.home, "config"),
        APPDATA: NodePath.join(input.home, "config"),
        ...input.environment,
      }),
    ),
  );

function totalOutputTokens(summary: { buckets: readonly { totals: { outputTokens: number } }[] }) {
  return summary.buckets.reduce((sum, bucket) => sum + bucket.totals.outputTokens, 0);
}

const CURSOR_NOW = Date.parse("2026-08-02T12:00:00Z");

describe("UsageService (Scient)", () => {
  it.effect(
    "imports retained v5 usage into the current cache and protects Pi pricing from older cache rewrites",
    () =>
      Effect.gen(function* () {
        const { transcript, home, settings } = yield* setup;
        yield* TestClock.setTime(CURSOR_NOW);
        const piDir = NodePath.join(home, "pi", "sessions");
        const piPath = NodePath.join(piDir, "session.jsonl");
        const copyPath = NodePath.join(piDir, "copy.jsonl");
        const piLine = (id: string, output: number, timestamp: string) =>
          encodeUnknownJsonString({
            type: "message",
            id,
            timestamp,
            message: {
              role: "assistant",
              provider: "custom-provider",
              model: "requested-model",
              responseModel: "actual-model",
              usage: { output },
            },
          });
        const base =
          encodeUnknownJsonString({ type: "session", id: "pi-session" }) +
          "\n" +
          piLine("shared", 3, "2026-08-01T10:00:00Z") +
          "\n";
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(transcript, claudeLine(1, 5));
          await NodeFSP.mkdir(piDir, { recursive: true });
          await NodeFSP.writeFile(piPath, base + piLine("tail", 5, "2026-08-01T10:30:00Z"));
          await NodeFSP.writeFile(copyPath, base);
        });

        yield* Effect.gen(function* () {
          const { stateDir } = yield* ServerConfig.ServerConfig;
          const cachePath = NodePath.join(stateDir, SCAN_CACHE_FILE_NAME);
          const priorPath = NodePath.join(stateDir, "usage-scan-cache-v5.json");
          const v4Path = NodePath.join(stateDir, "usage-scan-cache.json");
          const first = yield* UsageService.make;
          const original = yield* first.readSummary(WINDOW);
          assert.strictEqual(totalOutputTokens(original), 13);
          assert.strictEqual(
            original.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0),
            42,
          );
          yield* first.awaitPersisted;

          const { priorText, v4Text } = yield* Effect.promise(async () => {
            const document = decodeUnknownJsonString(
              await NodeFSP.readFile(cachePath, "utf8"),
            ) as Record<string, unknown>;
            const priorText = encodeUnknownJsonString({ ...document, version: 5 });
            // A different older snapshot must not be merged into the v5 import.
            const v4Text = encodeUnknownJsonString({ ...document, version: 4, files: {} });
            await NodeFSP.writeFile(priorPath, priorText);
            await NodeFSP.writeFile(v4Path, v4Text);
            await NodeFSP.rm(cachePath);
            await NodeFSP.rm(transcript);
            await NodeFSP.rm(copyPath);
            return { priorText, v4Text };
          });

          const migrated = yield* UsageService.make;
          assert.deepStrictEqual((yield* migrated.readSummary(WINDOW)).buckets, original.buckets);
          yield* migrated.awaitPersisted;
          yield* Effect.promise(async () => {
            const document = decodeUnknownJsonString(await NodeFSP.readFile(cachePath, "utf8")) as {
              version: number;
            };
            assert.strictEqual(document.version, 23);
            assert.strictEqual(await NodeFSP.readFile(priorPath, "utf8"), priorText);
            assert.strictEqual(await NodeFSP.readFile(v4Path, "utf8"), v4Text);
          });

          // Resume after a persisted, unterminated tail; count it only once.
          yield* Effect.promise(() =>
            NodeFSP.appendFile(piPath, "\n" + piLine("new", 7, "2026-08-01T22:00:00Z") + "\n"),
          );
          const grown = yield* migrated.readSummary(WINDOW);
          assert.strictEqual(totalOutputTokens(grown), 20);
          assert.strictEqual(
            grown.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0),
            70,
          );
          yield* Effect.promise(() => NodeFSP.copyFile(piPath, copyPath));
          assert.deepStrictEqual((yield* migrated.readSummary(WINDOW)).buckets, grown.buckets);
          yield* migrated.awaitPersisted;

          const olderRewrite = yield* Effect.promise(async () => {
            // An older v5 server drops Pi and the optional pricing-model column.
            const prior = decodeUnknownJsonString(priorText) as {
              files: Record<string, { p: string; r: unknown[][]; t: unknown[][] }>;
            };
            const files = Object.fromEntries(
              Object.entries(prior.files)
                .filter(([, file]) => file.p !== "pi")
                .map(([path, file]) => [
                  path,
                  {
                    ...file,
                    r: file.r.map((row) => row.slice(0, 11)),
                    t: file.t.map((row) => row.slice(0, 11)),
                  },
                ]),
            );
            const text = encodeUnknownJsonString({ ...prior, version: 5, files });
            await NodeFSP.writeFile(priorPath, text);
            await NodeFSP.rm(piPath);
            await NodeFSP.rm(copyPath);
            return text;
          });

          const restarted = yield* UsageService.make;
          assert.deepStrictEqual((yield* restarted.readSummary(WINDOW)).buckets, grown.buckets);
          const localDay = yield* restarted.readSummary({
            ...WINDOW,
            timeZone: "Asia/Tokyo",
            sinceDay: UsageDay.make("2026-08-02"),
          });
          assert.strictEqual(totalOutputTokens(localDay), 7);
          assert.strictEqual(
            localDay.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0),
            28,
          );
          const hourly = yield* restarted.readSummary({
            ...WINDOW,
            resolution: "hour",
            sinceTime: "2026-08-01T10:00:00Z",
            untilTime: "2026-08-01T11:00:00Z",
          });
          assert.strictEqual(totalOutputTokens(hourly), 13);
          assert.strictEqual(
            hourly.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0),
            42,
          );
          yield* restarted.awaitPersisted;
          assert.strictEqual(
            yield* Effect.promise(() => NodeFSP.readFile(priorPath, "utf8")),
            olderRewrite,
          );
          assert.strictEqual(yield* Effect.promise(() => NodeFSP.readFile(v4Path, "utf8")), v4Text);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            layerService({
              prefix: "usage-service-v5-upgrade-test",
              home,
              settings: withDefaultInstances(settings, "pi"),
              ratesDocument: {
                "claude-fable-5": { input_cost_per_token: 0, output_cost_per_token: 2 },
                "actual-model": { input_cost_per_token: 0, output_cost_per_token: 4 },
                "custom-provider/actual-model": {
                  input_cost_per_token: 0,
                  output_cost_per_token: 40,
                },
              },
            }),
          ),
        );
      }),
  );

  it.effect("does not roll back to older usage when the current cache version is unsupported", () =>
    Effect.gen(function* () {
      const { transcript, home, settings } = yield* setup;
      yield* TestClock.setTime(CURSOR_NOW);
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));
      yield* Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const cachePath = NodePath.join(stateDir, SCAN_CACHE_FILE_NAME);
        const priorPath = NodePath.join(stateDir, "usage-scan-cache-v5.json");
        const v4Path = NodePath.join(stateDir, "usage-scan-cache.json");
        const first = yield* UsageService.make;
        assert.strictEqual(totalOutputTokens(yield* first.readSummary(WINDOW)), 5);
        yield* first.awaitPersisted;
        const document = yield* Effect.promise(
          async () =>
            decodeUnknownJsonString(await NodeFSP.readFile(cachePath, "utf8")) as Record<
              string,
              unknown
            >,
        );
        const priorText = encodeUnknownJsonString({ ...document, version: 5 });
        const v4Text = encodeUnknownJsonString({ ...document, version: 4 });
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(priorPath, priorText);
          await NodeFSP.writeFile(v4Path, v4Text);
          await NodeFSP.rm(transcript);
        });
        for (const version of [24, "unknown", undefined]) {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(cachePath, encodeUnknownJsonString({ ...document, version })),
          );
          const service = yield* UsageService.make;
          assert.strictEqual(totalOutputTokens(yield* service.readSummary(WINDOW)), 0);
          yield* service.awaitPersisted;
          assert.strictEqual(
            yield* Effect.promise(() => NodeFSP.readFile(priorPath, "utf8")),
            priorText,
          );
          assert.strictEqual(yield* Effect.promise(() => NodeFSP.readFile(v4Path, "utf8")), v4Text);
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerService({ prefix: "usage-service-unsupported-cache-test", home, settings }),
        ),
      );
    }),
  );
});
