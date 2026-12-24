import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { resolveUnstartedThreadModelSelection } from "./unstartedThreadModel.ts";

const codex = ProviderInstanceId.make("codex");
const fallback = { instanceId: codex, model: "gpt-6.1-sol" };

const resolve = (
  seed: string,
  status: ServerProvider["status"],
  offered: string,
  picked: Partial<ModelSelection> = {},
) => {
  const provider: Partial<ServerProvider> = {
    instanceId: picked.instanceId ?? codex,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    status,
    auth: { status: "authenticated" },
    models: [{ slug: offered, name: offered, isCustom: false, capabilities: null }],
  };
  return resolveUnstartedThreadModelSelection(
    {
      modelSelection: { instanceId: codex, model: seed, ...picked },
      latestRun: null,
      itemCount: 0,
      runtime: null,
    },
    [provider as ServerProvider],
    () => fallback,
  ).model;
};

it("replaces the startup seed an older Codex doesn't offer, and keeps a model someone chose", () => {
  expect(resolve(DEFAULT_MODEL, "ready", "gpt-6.1-sol")).toBe("gpt-6.1-sol");
  expect(resolve(DEFAULT_MODEL, "ready", DEFAULT_MODEL)).toBe(DEFAULT_MODEL);
  // Its catalog isn't checked yet.
  expect(resolve(DEFAULT_MODEL, "warning", "gpt-6.1-sol")).toBe(DEFAULT_MODEL);
  expect(resolve("gpt-5.4", "ready", "gpt-6.1-sol")).toBe("gpt-5.4");
  // Not the seed: picked on another account, or with a reasoning level.
  const work = { instanceId: ProviderInstanceId.make("codex_work") };
  const high = { options: [{ id: "reasoningEffort", value: "high" }] };
  expect(resolve(DEFAULT_MODEL, "ready", "gpt-6.1-sol", work)).toBe(DEFAULT_MODEL);
  expect(resolve(DEFAULT_MODEL, "ready", "gpt-6.1-sol", high)).toBe(DEFAULT_MODEL);
});
