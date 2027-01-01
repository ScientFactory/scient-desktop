import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as AgentMcpServers from "./AgentMcpServers.ts";

it.effect(
  "reads the agy CLI's servers from the home agy resolves, once with the app's, without written secrets",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      // agy follows HOME, which here differs from the home folder Scient started with.
      const agyHome = path.join(home, "agy");
      const notes = {
        command: "notes-mcp",
        args: ["--stdio"],
        env: { NOTES_TOKEN: "sk-live-123", NOTES_TEAM: "${TEAM}" },
      };
      const write = (file: string, servers: object) =>
        fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify({ mcpServers: servers }))));
      yield* write(path.join(agyHome, ".gemini", "config", "mcp_config.json"), {
        notes,
        tracker: { serverUrl: "https://tracker.example/mcp" },
      });
      yield* write(path.join(home, ".gemini", "antigravity", "mcp_config.json"), { notes });
      // The CLI's config under the other home is not where agy looks.
      yield* write(path.join(home, ".gemini", "config", "mcp_config.json"), {
        stray: { command: "stray-mcp" },
      });

      const { servers } = yield* (yield* AgentMcpServers.AgentMcpServers).list.pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, { HOME: agyHome }),
        Effect.provideService(HostProcess.Platform, "linux"),
      );
      const antigravity = ProviderDriverKind.make("antigravity");
      assert.deepStrictEqual(
        servers.map(({ name, transport, valuesToEnter, sources }) => ({
          name,
          transport,
          valuesToEnter,
          sources,
        })),
        [
          {
            name: "notes",
            transport: {
              type: "stdio",
              command: "notes-mcp",
              args: ["--stdio"],
              env: [
                { name: "NOTES_TOKEN", value: "", sensitive: true },
                { name: "NOTES_TEAM", value: "${TEAM}", sensitive: false },
              ],
            },
            valuesToEnter: ["NOTES_TOKEN"],
            sources: [
              {
                agent: "Antigravity",
                driver: antigravity,
                file: path.join("~", ".gemini", "antigravity", "mcp_config.json"),
              },
              {
                agent: "Antigravity",
                driver: antigravity,
                file: path.join("~", "agy", ".gemini", "config", "mcp_config.json"),
              },
            ],
          },
          {
            name: "tracker",
            transport: { type: "http", url: "https://tracker.example/mcp", headers: [] },
            valuesToEnter: [],
            sources: [
              {
                agent: "Antigravity",
                driver: antigravity,
                file: path.join("~", "agy", ".gemini", "config", "mcp_config.json"),
              },
            ],
          },
        ],
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        AgentMcpServers.layer.pipe(
          Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);
