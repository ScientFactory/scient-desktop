import { it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

it.effect("writes a podcast only with the writer the person chose", () =>
  Effect.gen(function* () {
    const chosen = ProviderInstanceId.make("codex");
    const other = ProviderInstanceId.make("claude_work");
    const calls: ModelSelection[] = [];
    const instances: ProviderInstance[] = [chosen, other].map((instanceId) => {
      const driver = ProviderDriverKind.make(instanceId === chosen ? "codex" : "claudeAgent");
      const snapshot: ServerProvider = {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
        // The chosen writer is out of usage; the other one could write.
        ...(instanceId === chosen
          ? {
              usageLimits: {
                checkedAt: "1970-01-01T00:00:00Z",
                windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
              },
            }
          : {}),
      };
      const record =
        <A>(result: A) =>
        (input: { readonly modelSelection: ModelSelection }) =>
          Effect.sync(() => {
            calls.push(input.modelSelection);
            return result;
          });
      return {
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed(snapshot) } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: record({ title: "Title" }),
          generatePodcastText: record({ reply: "Script" }),
        }),
      };
    });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((instance) => instance.instanceId === id)),
          }),
          ServerSettings.layerTest({
            providerInstances: {
              [other]: { driver: ProviderDriverKind.make("claudeAgent"), config: {} },
            },
            defaultModelSelection: { instanceId: other, model: "claude-model" },
          }),
          Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.die("unused"),
          }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const modelSelection = { instanceId: chosen, model: "chat-model" };
    const projectId = ProjectId.make("project-a");

    // Other text, such as a title, still moves to a writer that can run.
    yield* service.generateThreadTitle({
      cwd: "/tmp",
      message: "hello",
      linkedContext: "",
      modelSelection,
      projectId,
    });
    expect(calls.map((call) => call.instanceId)).toEqual([other]);

    // A podcast's excerpts never go to a writer the person didn't choose.
    const failure = yield* Effect.flip(
      service.generatePodcastText!({
        cwd: "/tmp",
        projectId,
        modelSelection,
        prompt: "Write an episode.",
      }),
    );
    expect(failure.detail).toMatch(/^The selected writing model can't be used right now/);
    expect(calls.map((call) => call.instanceId)).toEqual([other]);
  }),
);
