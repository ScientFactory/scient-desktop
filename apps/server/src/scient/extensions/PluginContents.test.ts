import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makePluginContents } from "./PluginContents.ts";

it.effect("finds a Codex plugin's folder for Add to Scient, though its listing names none", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
          name: "lab-tools",
          version: "2.0.0",
        }),
      );
      const instanceId = ProviderInstanceId.make("codex");
      const row = { id: "lab-tools@local", name: "lab-tools", enabled: true };
      const contents = makePluginContents(
        {
          getProviders: Effect.succeed([{ instanceId, enabled: true, installed: true }]),
          getProviderPluginActionsForInstance: () =>
            Effect.succeed({
              // As Codex answers: rows without a `path`, and the folders in their own listing.
              listPlugins: () => Effect.succeed({ plugins: [row], sequence: 1 }),
              listPluginRoots: () => Effect.succeed([{ ...row, root }]),
              isRetired: Effect.succeed(false),
            }),
        } as never,
        {} as never,
      );
      expect(yield* contents.agentPluginRoot({ instanceId, pluginId: row.id })).toBe(root);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
