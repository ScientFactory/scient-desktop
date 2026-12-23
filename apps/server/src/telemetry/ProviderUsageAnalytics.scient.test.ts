import {
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  type ServerProvider,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { SkillDiscovery, skillDiscoveryProperties } from "./SkillDiscovery.ts";
import { layer, ProviderTurnAnalytics, providerTurnProperties } from "./ProviderUsageAnalytics.ts";
import { reportedModelLabel } from "./ScientModelLabels.ts";

const providers = [
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: "claudeAgent",
    auth: { status: "authenticated" },
    models: [{ slug: "claude-opus-5-5", isCustom: false }],
  } as unknown as ServerProvider,
];
const label = (driver: string, model: string) => reportedModelLabel(providers, driver, model);

const turnProperties = (driver: string, selected: string, models?: ReadonlyArray<string>) =>
  providerTurnProperties(
    {
      driver,
      context: { modelSelection: { instanceId: ProviderInstanceId.make(driver), model: selected } },
      providerTurn: {
        id: ProviderTurnId.make("turn"),
        providerThreadId: ProviderThreadId.make("provider-thread"),
        nodeId: NodeId.make("node"),
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: DateTime.makeUnsafe(1_000),
        completedAt: DateTime.makeUnsafe(2_000),
        turnTokenUsage: {
          usageStatus: "complete",
          usageScope: "main_agent",
          hasSubagents: false,
          inputTokens: 10,
          outputTokens: 2,
          ...(models === undefined ? {} : { models }),
        } as TurnTokenUsage,
      },
    },
    label,
  );

describe("Scient provider turn models", () => {
  it("names a model the bundled manifest does not list, for every driver", () => {
    for (const driver of ["omp", "pi", "scient", "codex"]) {
      expect(turnProperties(driver, "google/gemini-4-argon", ["gemini-4-argon"])).toMatchObject({
        provider: driver,
        model: "gemini-4-argon",
        mainModel: "gemini-4-argon",
        modelCount: 1,
      });
    }
    expect(turnProperties("pi", "openrouter/qwen%2Fqwen-5")).toMatchObject({
      model: "openrouter/qwen/qwen-5",
    });
    expect(turnProperties("pi", "/Users/someone/models/local.gguf")).toMatchObject({
      model: "other",
    });
  });

  it("reports the main model and the model count of a turn that used several", () => {
    const mixed = turnProperties("claudeAgent", "claude-opus-5-5", [
      "claude-opus-5-5-20261001",
      "claude-haiku-4-5",
      "claude-haiku-4-5-20251001",
    ]);
    expect(mixed).toMatchObject({ mainModel: "claude-opus-5-5", modelCount: 2 });
    expect(turnProperties("claudeAgent", "claude-opus-5-5")).not.toHaveProperty("modelCount");
  });

  it("maps catalog aliases to their slug and never reports a file path", () => {
    const catalog = [
      {
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: "antigravity",
        status: "ready",
        auth: { status: "authenticated", type: "oauth-personal" },
        models: [
          { slug: "gemini-4-neon", aliases: ["antigravity-default"], isCustom: false },
          { slug: "gemini-4-hydrogen", isCustom: false },
        ],
      } as unknown as ServerProvider,
    ];
    expect(reportedModelLabel(catalog, "antigravity", "antigravity-default")).toBe("gemini-4-neon");
    expect(reportedModelLabel(catalog, "antigravity", "gemini-4-neon-low")).toBe("gemini-4-neon");
    expect(reportedModelLabel(catalog, "antigravity", "gemini-4-hydrogen")).toBe(
      "gemini-4-hydrogen",
    );
    for (const path of [
      "~/models/qwen-coder.gguf",
      "C:\\Users\\jane\\qwen-coder.gguf",
      "../jane/qwen-coder.gguf",
    ]) {
      expect(reportedModelLabel(catalog, "antigravity", path)).toBe("other");
    }
  });
});

const descriptor = (name: string, origin = "scient") => ({
  name,
  origin,
  id: "private-id",
  releaseKey: "private-key",
  description: "private-description",
  activationScope: "user" as const,
  invocationPolicy: "automatic" as const,
});

describe("Scient skill discovery", () => {
  it("attributes loads in their own scope and excludes untrusted names and all content", () => {
    const stats = descriptor("statistics-review");
    const personal = descriptor("private-project-name", "project");
    const shadow = descriptor("references", "personal");
    const unknown = descriptor("private-unknown");
    const first = new SkillDiscovery(
      "full",
      false,
      [stats, personal, shadow, unknown],
      [personal.name],
    );
    first.load(stats);
    first.load(personal);
    first.load(shadow);
    first.load(unknown);
    const steer = new SkillDiscovery("unchanged", true, [stats], [stats.name]);
    steer.load(stats);
    steer.load(stats);
    const summary = skillDiscoveryProperties(
      new Map([
        [first, "delivered"],
        [steer, "delivered"],
      ]),
    );
    expect(summary).toEqual({
      skillCatalog: "mixed",
      skillReminder: true,
      skillPartial: true,
      skillInputs: 2,
      skillCatalogSize: "1-10",
      skillAutomatic: [stats.name],
      skillSelected: [stats.name],
      skillSelectedLoaded: [stats.name],
      skillAutoLoaded: [stats.name],
      skillLoads: 6,
      skillOtherLoads: 3,
      skillBuiltinRepeats: 2,
      skillLoadFailures: 0,
      skillLists: 0,
    });
  });

  it.effect(
    "settles accepted inputs once, including zero loads, without credit for a dropped reminder",
    () => {
      const requests: unknown[] = [];
      const testLayer = layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              AnalyticsService.AnalyticsService,
              makeTestAnalytics((event, properties) =>
                Effect.sync(() => {
                  if (event === "provider.request.completed") requests.push(properties);
                  return true;
                }),
              ),
            ),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
            }),
          ),
        ),
      );
      return Effect.gen(function* () {
        const analytics = yield* ProviderTurnAnalytics;
        const skill = descriptor("grill-me");
        for (const mode of ["full", "dropped", "rejected"]) {
          const runId = RunId.make(mode);
          const scope = new SkillDiscovery("full", false, [skill], []);
          yield* analytics.runStarted({
            runId,
            driver: "codex",
            context: {
              runId,
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "example" },
            },
          });
          analytics.observeSkills!(runId, scope, "published");
          if (mode !== "rejected") {
            analytics.observeSkills!(runId, scope, mode === "dropped" ? "dropped" : "delivered");
            analytics.observeSkills!(runId, scope, mode === "dropped" ? "dropped" : "delivered");
          }
          if (mode === "dropped") scope.load(skill);
          const report = {
            runId,
            status: "completed" as const,
            completedAt: DateTime.makeUnsafe(4000),
            childrenRunning: false,
          };
          yield* analytics.runSettled(report);
          scope.load(skill);
          analytics.observeSkills!(runId, scope, "delivered");
          yield* analytics.runSettled(report);
        }
        expect(requests).toHaveLength(3);
        expect(requests[0]).toMatchObject({
          skillCatalog: "full",
          skillReminder: true,
          skillInputs: 1,
          skillAutomatic: [skill.name],
          skillAutoLoaded: [],
          skillLoads: 0,
        });
        expect(requests[1]).toMatchObject({
          skillCatalog: "dropped",
          skillReminder: false,
          skillLoads: 1,
          skillAutoLoaded: [skill.name],
        });
        expect(requests[2]).not.toHaveProperty("skillReminder");
      }).pipe(Effect.provide(testLayer));
    },
  );
});
