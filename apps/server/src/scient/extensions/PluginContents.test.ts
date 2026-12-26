import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makePluginContents } from "./PluginContents.ts";

it.effect(
  "offers and copies a Codex package from its folder in the same workspace, whatever the store lists",
  () =>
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
        const workspace = "/projects/lab";
        const row = { id: "lab-tools@store", name: "lab-tools", enabled: true };
        const inWorkspace = <A>(cwd: string | undefined, rows: ReadonlyArray<A>) =>
          Effect.succeed(cwd === workspace ? rows : []);
        // As Codex answers: listing rows without a folder, and the folders in their own listing.
        let storeLists = true;
        const contents = makePluginContents(
          {
            getProviders: Effect.succeed([
              { instanceId, driver: "codex", enabled: true, installed: true },
            ]),
            getProviderPluginActionsForInstance: () =>
              Effect.succeed({
                store: {
                  contents: () =>
                    storeLists
                      ? Effect.succeed({
                          apps: [],
                          mcpServers: [],
                          skills: [],
                          commands: [],
                          agents: [],
                        })
                      : Effect.fail({ message: "This plugin is no longer available." }),
                },
                listPlugins: ({ cwd }: { cwd?: string }) =>
                  inWorkspace(cwd, [row]).pipe(Effect.map((plugins) => ({ plugins, sequence: 1 }))),
                listPluginRoots: ({ cwd }: { cwd?: string }) =>
                  inWorkspace(cwd, [{ ...row, root }]),
                isRetired: Effect.succeed(false),
                whenRetired: Effect.never,
              }),
          } as never,
          {} as never,
        );
        const input = { instanceId, pluginId: row.id, cwd: workspace };
        const agentPlugin = { name: "lab-tools", specVersion: "1.1.0", version: "2.0.0" };
        // A package Codex unpacked that has no skills: its store names no folder for it.
        expect((yield* contents.read(input)).agentPlugin).toEqual(agentPlugin);
        // Installed for this workspace only, so the machine's store does not list it.
        storeLists = false;
        expect((yield* contents.read(input)).agentPlugin).toEqual(agentPlugin);
        expect(yield* contents.agentPluginRoot(input)).toBe(root);
        // The same id elsewhere is another installation, or none.
        const elsewhere = { instanceId, pluginId: row.id };
        expect((yield* contents.read(elsewhere).pipe(Effect.result))._tag).toBe("Failure");
        expect((yield* contents.agentPluginRoot(elsewhere).pipe(Effect.result))._tag).toBe(
          "Failure",
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
