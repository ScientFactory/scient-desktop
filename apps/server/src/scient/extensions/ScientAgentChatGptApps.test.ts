import { describe, expect, it, vi } from "@effect/vitest";

import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeOmpExecutableGate, OmpExecutableGate } from "../../provider/omp/OmpExecutableGate.ts";
import * as Commands from "./ProviderPluginCommand.ts";
import { SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO } from "../../provider/scient/ScientAgentTarget.ts";

import { chatGptAppRows, scientAgentCapabilities } from "./ScientAgentChatGptApps.ts";

describe("chatGptAppRows", () => {
  it("reports each connected app with its ChatGPT page", () => {
    const output = JSON.stringify({
      apps: [
        {
          id: "connector_2128aebfecb84f64a069897515042a44",
          name: "Gmail",
          description: "Gmail tools",
          tools: 21,
          readOnlyTools: 10,
        },
        { id: "connector_947e0d954944416db111db556030eea6", name: "Google Calendar", tools: 15 },
      ],
    });
    expect(chatGptAppRows(`starting\n${output}\n`)).toEqual([
      {
        name: "Gmail",
        scope: "chatgpt",
        status: "connected",
        toolCount: 21,
        connectUrl: "https://chatgpt.com/apps/gmail/connector_2128aebfecb84f64a069897515042a44",
        signedIn: true,
      },
      {
        name: "Google Calendar",
        scope: "chatgpt",
        status: "connected",
        toolCount: 15,
        connectUrl:
          "https://chatgpt.com/apps/google-calendar/connector_947e0d954944416db111db556030eea6",
        signedIn: true,
      },
    ]);
  });

  it("distinguishes signed out and empty apps from unreadable output", () => {
    expect(chatGptAppRows(JSON.stringify({ error: { kind: "signed-out" } }))).toEqual([]);
    expect(
      chatGptAppRows(JSON.stringify({ apps: [{ id: "bad id", name: "X", tools: 1 }] })),
    ).toBeUndefined();
    expect(chatGptAppRows("")).toBeUndefined();
    expect(chatGptAppRows(JSON.stringify({ apps: [] }))).toEqual([]);
    expect(chatGptAppRows(JSON.stringify({ error: { kind: "unavailable" } }))).toBeUndefined();
  });
});

const runtimeInfo = JSON.stringify({
  product: "scient-agent",
  version: "0.1.10",
  upstream: { name: "oh-my-pi", version: "18.3.1" },
  rpcProtocolVersions: [2],
  hostCommands: ["apps"],
});

describe("scientAgentCapabilities", () => {
  it.effect("reads ChatGPT apps and Codex plugin loading from one runtime-info read", () =>
    Effect.gen(function* () {
      const gate = yield* makeOmpExecutableGate();
      const read = function* (info: Record<string, unknown>, disabled: unknown = { value: [] }) {
        const calls: Array<ReadonlyArray<string>> = [];
        using _command = vi
          .spyOn(Commands, "runProviderPluginCommand")
          .mockImplementation((_exe, _env, _cwd, args) => {
            calls.push(args);
            return Effect.succeed(
              args[0] === "config"
                ? // As the agent prints it: indented, after a line it logged first.
                  `warming up\n${JSON.stringify(disabled, null, 2)}\n`
                : JSON.stringify({ ...JSON.parse(runtimeInfo), ...info }),
            );
          });
        const capabilities = yield* scientAgentCapabilities(process.execPath, {}, "/tmp").pipe(
          Effect.provideService(OmpExecutableGate, gate),
        );
        return { capabilities, calls };
      };
      const sources = { enableSources: ["claude-plugins", "codex-plugins"] };
      const lists = {
        ...sources,
        hostEnvironment: ["SCIENT_AGENT_CODEX_REMOTE_PLUGINS", "SCIENT_AGENT_PLUGIN_DATA_DIRS"],
      };
      const both = yield* read(lists);
      expect(both.capabilities).toEqual({
        runsApps: true,
        codexPlugins: true,
        codexRemotePlugins: true,
        agentPlugins: SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO,
      });
      expect(both.calls).toEqual([
        ["--runtime-info"],
        ["config", "get", "disabledProviders", "--json"],
      ]);
      // A build that does not read Scient's list loads only what Codex's config.toml lists.
      expect((yield* read(sources)).capabilities).toEqual({
        runsApps: true,
        codexPlugins: true,
        codexRemotePlugins: false,
        agentPlugins: SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO,
      });
      // The person's disabledProviders outranks Scient's enable list.
      expect((yield* read(lists, { value: ["codex-plugins"] })).capabilities).toEqual({
        runsApps: true,
        codexPlugins: false,
        codexRemotePlugins: false,
        agentPlugins: SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO,
      });
      // A build that declares Agent Plugins support reports what it loads.
      const agentPlugins = { versions: ["1.0.0", "1.1.0"], components: ["skills", "mcp", "hooks"] };
      expect((yield* read({ ...lists, agentPlugins })).capabilities?.agentPlugins).toEqual(
        agentPlugins,
      );
      // An unreadable setting is unknown, so the caller keeps what it last knew.
      expect(
        (yield* read({ enableSources: ["codex-plugins"] }, "not json")).capabilities,
      ).toBeUndefined();
      // With Agent Plugins turned off there it runs no package's hooks, Scient's included.
      expect(
        (yield* read({ ...lists, agentPlugins }, { value: ["agent-plugins"] })).capabilities,
      ).toEqual({ runsApps: true, codexPlugins: true, codexRemotePlugins: true });
      // Without Codex's plugins an unreadable setting keeps what the build says it loads.
      const hooksOnly = { agentPlugins, hostEnvironment: ["SCIENT_AGENT_PLUGIN_DATA_DIRS"] };
      expect((yield* read(hooksOnly, "not json")).capabilities).toEqual({
        runsApps: true,
        codexPlugins: false,
        codexRemotePlugins: false,
        agentPlugins,
      });
      // An older build names no sources; one too old for Claude's plugins gets none enabled.
      expect((yield* read({})).capabilities).toEqual({
        runsApps: true,
        codexPlugins: false,
        codexRemotePlugins: false,
        agentPlugins: SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO,
      });
      expect((yield* read({ ...lists, version: "0.1.2", hostCommands: [] })).capabilities).toEqual({
        runsApps: false,
        codexPlugins: false,
        codexRemotePlugins: false,
        agentPlugins: SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
