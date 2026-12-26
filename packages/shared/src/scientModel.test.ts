import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { replaceUnavailableDefault } from "./scientModel.ts";

const instanceId = ProviderInstanceId.make("scient");
const model = (slug: string, unavailable = false) => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...(unavailable ? { unavailableReason: "Signed out." } : {}),
});
const provider = (models: ServerProvider["models"]): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("scient"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown", required: false },
  checkedAt: "2026-12-24T00:00:00.000Z",
  models,
  slashCommands: [],
  skills: [],
});
const saved = {
  instanceId,
  model: "ollama/llama",
  options: [{ id: "thinkingLevel", value: "high" }],
};
const resolve = (models: ServerProvider["models"], hiddenModels: ReadonlyArray<string> = []) =>
  replaceUnavailableDefault(saved, [provider(models)], {
    ...DEFAULT_SERVER_SETTINGS,
    providerModelPreferences: { [instanceId]: { hiddenModels, modelOrder: [] } },
  });

describe("replaceUnavailableDefault", () => {
  it("gives new work a shown model of the same provider when the default cannot run", () => {
    const models = [model("ollama/llama", true), model("ollama/phi"), model("ollama/qwen")];
    expect(resolve(models)).toEqual({ instanceId, model: "ollama/phi" });
    expect(resolve(models, ["ollama/phi"])).toEqual({ instanceId, model: "ollama/qwen" });
  });

  it.each([
    ["can run", [model("ollama/llama"), model("ollama/qwen")]],
    ["is not listed", [model("ollama/qwen")]],
    ["has no usable stand-in", [model("ollama/llama", true), model("ollama/qwen", true)]],
  ])("keeps a default that %s, with its options", (_case, models) => {
    expect(resolve(models)).toBe(saved);
  });
});
