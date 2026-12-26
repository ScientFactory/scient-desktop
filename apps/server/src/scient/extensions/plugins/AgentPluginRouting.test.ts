import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "@effect/vitest";

import { AgentPluginRouting, layer, type ActiveAgentPlugin } from "./AgentPluginRouting.ts";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { nativeSkillNamesFor } from "../../skills/ScientV2SkillTurn.ts";
import type { ProviderRegistryShape } from "../../../provider/ProviderRegistry.ts";

const plugin = (overrides: Partial<ActiveAgentPlugin> = {}): ActiveAgentPlugin => ({
  pluginId: "lab-tools",
  identity: { name: "lab-tools", specVersion: "1.1.0" },
  root: "/state/scient-plugins/lab-tools",
  digest: "v1",
  data: "/data/lab-tools",
  connectorByServer: new Map(),
  hookEvents: [],
  ...overrides,
});

/** The routing reads only these fields; the rest of a provider snapshot is irrelevant here. */
const provider = (overrides: Record<string, unknown>): ServerProvider =>
  ({
    instanceId: "agent",
    driver: "codex",
    plugins: [],
    ...overrides,
  }) as unknown as ServerProvider;

const id = ProviderInstanceId.make("agent");
const own = { id: "lab-tools@market", name: "lab-tools@market", enabled: true, source: "local" };
it.layer(layer)("Agent Plugin delivery", (it) => {
  it.effect(
    "an older Agent gets no injected roots and only steps aside for real workspace skills",
    () =>
      Effect.gen(function* () {
        const snapshot = provider({
          driver: "scient",
          plugins: [own],
          skills: [],
          workspaceSnapshots: [
            {
              cwd: "/project",
              skills: [{ name: "notes", enabled: true }],
              plugins: [{ ...own, enabled: false }],
            },
          ],
        });
        const registry = {
          getProviders: Effect.succeed([snapshot]),
        } as unknown as ProviderRegistryShape;
        const routing = yield* AgentPluginRouting;
        yield* routing.publish([plugin({ hookEvents: ["Stop"] })]);
        expect((yield* routing.plan(Effect.succeed(snapshot)))?.dataDirs).toEqual({});
        expect(yield* nativeSkillNamesFor(Option.some(registry), id, "/project")).toEqual([
          "notes",
        ]);
      }),
  );
});
