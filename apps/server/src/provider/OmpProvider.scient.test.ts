import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { makeOmpRpcClient } from "effect-omp-rpc/client";
import { makeOmpScriptedWire } from "./omp/OmpCaptureReplay.testFixtures.ts";
import { makeOmpRedaction } from "./omp/OmpRpcProcess.ts";
import { checkOmpProviderStatus, ForceNativeModelRefresh } from "./OmpProvider.ts";
import { scientAgentTarget } from "./scient/ScientAgentTarget.ts";
import { ompTarget } from "./omp/OmpTarget.ts";

const at = "2026-12-22T12:00:00.000Z";

describe("Scient native model freshness", () => {
  it.effect.each(["fresh", "failed", "legacy", "omp", "transport", "cold"] as const)(
    "projects %s discovery honestly",
    (scenario) =>
      Effect.gen(function* () {
        const commands: Array<Record<string, unknown>> = [];
        const result = yield* checkOmpProviderStatus(
          scenario === "omp" ? ompTarget : scientAgentTarget,
          { enabled: true, binaryPath: "synthetic-agent" },
          { SCIENT_AGENT_PROFILE: "assigned-account" },
          (options) =>
            Effect.gen(function* () {
              expect(options.env?.SCIENT_AGENT_PROFILE).toBe("assigned-account");
              const wire = yield* makeOmpScriptedWire((command) => {
                commands.push(command);
                const fresh = command.type === "refresh_models";
                if (command.type === "get_available_commands" && scenario === "transport")
                  return {
                    type: "response",
                    id: command.id,
                    command: command.type,
                    success: false,
                    error: "Process closed during auxiliary listing",
                  };
                if (fresh && (scenario === "transport" || scenario === "cold"))
                  return {
                    type: "response",
                    id: command.id,
                    command: command.type,
                    success: false,
                    error: "Synthetic transport failure",
                  };
                return {
                  type: "response",
                  id: command.id,
                  command: command.type,
                  success: true,
                  data:
                    command.type === "get_available_commands"
                      ? { commands: [] }
                      : {
                          models:
                            scenario === "cold"
                              ? []
                              : [
                                  {
                                    provider: "native",
                                    id:
                                      fresh && scenario === "fresh" ? "new-model" : "cached-model",
                                  },
                                ],
                          ...(!fresh && scenario === "transport"
                            ? { freshness: { lastSuccessAt: at, pending: false, error: null } }
                            : {}),
                          ...(fresh
                            ? {
                                freshness: {
                                  lastSuccessAt: at,
                                  pending: false,
                                  error: scenario === "failed" ? "Remote discovery failed" : null,
                                },
                              }
                            : {}),
                        },
                };
              });
              const client = yield* makeOmpRpcClient(wire.io);
              return {
                ...client,
                version: "1.0.0",
                runtimeVersion: "19.6.0",
                modelDiscoveryRefresh: scenario !== "legacy",
                shutdown: Effect.succeed({ code: 0, forced: false, stderrTail: "" }),
                redaction: makeOmpRedaction(undefined, []),
              };
            }),
        ).pipe(Effect.provideService(ForceNativeModelRefresh, true));
        expect(result.models[0]?.slug).toBe(
          scenario === "cold"
            ? undefined
            : `native/${scenario === "fresh" ? "new-model" : "cached-model"}`,
        );
        if (scenario === "cold") {
          expect(result.modelFreshness?.error).toBe("Could not refresh models.");
          expect(result.modelFreshness?.lastSuccessAt).toBeNull();
        }
        const refreshes = commands.filter((command) => command.type === "refresh_models");
        expect(refreshes).toHaveLength(scenario === "legacy" || scenario === "omp" ? 0 : 1);
        if (refreshes[0]) expect(refreshes[0].force).toBe(true);
        if (scenario === "fresh")
          expect(result.modelFreshness).toEqual({
            supported: true,
            lastSuccessAt: at,
            pending: false,
            error: null,
          });
        if (scenario === "failed")
          expect(result.modelFreshness?.error).toBe("Remote discovery failed");
        if (scenario === "legacy") expect(result.modelFreshness?.lastSuccessAt).toBeNull();
        if (scenario === "omp") expect(result.modelFreshness).toBeUndefined();
        if (scenario === "transport") {
          expect(
            commands.filter((command) => command.type === "get_available_models"),
          ).toHaveLength(1);
          expect(result.modelFreshness?.lastSuccessAt).toBe(at);
          expect(result.modelFreshness?.error).toContain("Could not refresh");
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
