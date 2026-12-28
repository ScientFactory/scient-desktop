import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { buildModelSourceSectionRows, modelSourceSectionKey } from "./modelSourceSections";

const instanceId = ProviderInstanceId.make("omp");
const model = (slug: string, subProvider?: string) => ({
  slug,
  ...(subProvider ? { subProvider } : {}),
});

describe("model source section rows", () => {
  const groups = {
    accounts: [model("anthropic/opus", "anthropic"), model("anthropic/sonnet", "anthropic")],
    custom: [model("scient_local/qwen", "Local")],
  };
  const accountsKey = modelSourceSectionKey(instanceId, "accounts");
  const customKey = modelSourceSectionKey(instanceId, "custom");
  const build = (collapsed: ReadonlyArray<string>, revealed: ReadonlyArray<string> = []) =>
    buildModelSourceSectionRows({
      instanceId,
      groups,
      collapsed: new Set(collapsed),
      revealed: new Set(revealed),
      modelKey: (row) => `model:${row.slug}`,
    });

  it("hides a collapsed section's models but keeps its header and count", () => {
    const rows = build([accountsKey]);
    expect(rows.itemKeys).toEqual([accountsKey, customKey, "model:scient_local/qwen"]);
    expect(rows.visibleModels.map((row) => row.slug)).toEqual(["scient_local/qwen"]);
    expect(rows.sections.get(accountsKey)).toEqual({
      section: "accounts",
      count: 2,
      expanded: false,
    });
  });

  it("ignores collapsed keys that belong to another instance", () => {
    const rows = build([modelSourceSectionKey(ProviderInstanceId.make("pi"), "accounts")]);
    expect(rows.visibleModels).toHaveLength(3);
  });
});
